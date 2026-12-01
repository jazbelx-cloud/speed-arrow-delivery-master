create or replace function app_private.enqueue_integration_delivery_webhooks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payload jsonb;
  v_delivery_event_type text;
begin
  if new.event_type is null then return new; end if;
  v_delivery_event_type := case
    when new.event_type = 'order.created' then 'delivery.created'
    when new.event_type = 'order.assignment_changed' then 'delivery.assigned'
    when new.event_type = 'order.pickup_payment_confirmed' then 'delivery.pickup_payment_confirmed'
    when new.event_type = 'order.cash_collected' then 'delivery.cash_collected'
    when new.event_type = 'order.status_changed' and new.to_status = 'delivered' then 'delivery.completed'
    when new.event_type = 'order.status_changed' and new.to_status = 'cancelled' then 'delivery.cancelled'
    when new.event_type = 'order.status_changed' then 'delivery.status_changed'
    else new.event_type
  end;
  select jsonb_build_object(
    'id',new.id,'type',v_delivery_event_type,'occurred_at',new.occurred_at,'source','speed_arrow',
    'data',jsonb_build_object(
      'delivery_id',new.order_id,'external_order_id',l.source_order_id,
      'source_system',l.source_system,'source_vertical',l.source_vertical,
      'from_status',new.from_status,'to_status',new.to_status,'notes',new.notes,
      'metadata',coalesce(new.metadata,'{}'::jsonb)
    )
  ) into v_payload
  from public.external_order_links l
  where l.delivery_order_id=new.order_id order by l.created_at desc limit 1;
  if v_payload is null then return new; end if;
  insert into public.integration_webhook_outbox(endpoint_id,event_id,event_type,payload,status,attempts,next_attempt_at)
  select e.id,new.id,v_delivery_event_type,v_payload,'pending',0,clock_timestamp()
  from public.external_order_links l
  join public.integration_credentials c on c.id=l.credential_id and c.status='active'
  join public.integration_apps a on a.id=c.integration_app_id and a.status='active'
  join public.integration_webhook_endpoints e on e.credential_id=c.id and e.integration_app_id=a.id and e.status='active'
  where l.delivery_order_id=new.order_id
    and v_delivery_event_type=any(e.subscribed_events)
    and e.signing_secret_vault_id is not null
  on conflict do nothing;
  return new;
end;
$function$;

update public.integration_webhook_endpoints
set subscribed_events = array(
  select distinct event_name
  from unnest(subscribed_events || array['delivery.cash_collected']::text[]) as event_name
)
where status='active';
