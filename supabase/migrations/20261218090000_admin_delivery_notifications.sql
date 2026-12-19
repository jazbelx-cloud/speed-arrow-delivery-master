-- SPEED ARROW administrative notifications.
-- New rider and order events are queued for every active platform operator
-- in the owning organization. The existing delivery-dispatch-worker sends push.
alter table public.delivery_notifications
  drop constraint if exists delivery_notifications_category_check;
alter table public.delivery_notifications
  add constraint delivery_notifications_category_check
  check (category = any (array['new_offer','offer_expired','offer_rejected','offer_accepted','dispatch_attention','admin_new_rider','admin_new_order']));

create or replace function public.enqueue_admin_delivery_notification()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_category text; v_key text; v_title text; v_body text; v_data jsonb;
begin
 if tg_table_name='riders' then
  v_category:='admin_new_rider';v_key:='admin:rider:'||new.id::text;
  v_title:='Nuevo repartidor registrado';
  v_body:=coalesce(nullif(btrim(new.legal_name),''),'Un nuevo repartidor')||' completó su registro.';
  v_data:=jsonb_build_object('kind','rider_registration','riderId',new.id,'route','riders');
 elsif tg_table_name='delivery_orders' then
  v_category:='admin_new_order';v_key:='admin:order:'||new.id::text;
  v_title:='Nuevo pedido recibido';
  v_body:='Pedido '||coalesce(nullif(new.order_code,''),left(new.id::text,8))||' recibido.';
  v_data:=jsonb_build_object('kind','new_order','orderId',new.id,'orderCode',new.order_code,'route','orders');
 else return new; end if;
 insert into public.delivery_notifications(notification_key,user_id,category,title,body,data,status)
 select v_key||':'||om.user_id::text,om.user_id,v_category,v_title,v_body,
  v_data||jsonb_build_object('organizationId',om.organization_id),'pending'
 from public.organization_memberships om where om.organization_id=new.organization_id
  and om.role in ('platform_owner','platform_admin','dispatcher') and om.status='active'
 on conflict(notification_key) do nothing;
 return new;
end; $$;
drop trigger if exists trg_admin_notify_new_rider on public.riders;
create trigger trg_admin_notify_new_rider after insert on public.riders
for each row execute function public.enqueue_admin_delivery_notification();
drop trigger if exists trg_admin_notify_new_order on public.delivery_orders;
create trigger trg_admin_notify_new_order after insert on public.delivery_orders
for each row execute function public.enqueue_admin_delivery_notification();

alter table public.delivery_notifications add column if not exists read_at timestamptz;
drop function if exists public.admin_list_delivery_notifications(integer);
create function public.admin_list_delivery_notifications(p_limit integer default 50)
returns table(id uuid,notification_key text,category text,title text,body text,data jsonb,status text,created_at timestamptz,sent_at timestamptz,read_at timestamptz)
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not exists(select 1 from public.organization_memberships om where om.user_id=auth.uid()
  and om.status='active' and om.role in ('platform_owner','platform_admin','dispatcher')) then
  raise exception 'ADMIN_ACCESS_REQUIRED' using errcode='42501';
 end if;
 return query select dn.id,dn.notification_key,dn.category,dn.title,dn.body,dn.data,dn.status,dn.created_at,dn.sent_at,dn.read_at
 from public.delivery_notifications dn where dn.user_id=auth.uid()
  and dn.category in ('admin_new_rider','admin_new_order')
 order by dn.created_at desc limit greatest(1,least(coalesce(p_limit,50),100));
end; $$;
create or replace function public.admin_mark_delivery_notification_read(p_notification_id uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not exists(select 1 from public.organization_memberships om where om.user_id=auth.uid()
  and om.status='active' and om.role in ('platform_owner','platform_admin','dispatcher')) then
  raise exception 'ADMIN_ACCESS_REQUIRED' using errcode='42501';
 end if;
 update public.delivery_notifications set read_at=coalesce(read_at,now()),updated_at=now()
 where id=p_notification_id and user_id=auth.uid() and category in ('admin_new_rider','admin_new_order');
 return found;
end; $$;
create or replace function public.admin_get_delivery_vapid_public_key()
returns text language plpgsql security definer set search_path='' as $$
declare v_key text;
begin
 if not exists(select 1 from public.organization_memberships om where om.user_id=auth.uid()
  and om.status='active' and om.role in ('platform_owner','platform_admin','dispatcher')) then
  raise exception 'ADMIN_ACCESS_REQUIRED' using errcode='42501';
 end if;
 select decrypted_secret into v_key from vault.decrypted_secrets where name='speed_arrow_vapid_public' limit 1;
 return v_key;
end; $$;
grant execute on function public.admin_list_delivery_notifications(integer),public.admin_mark_delivery_notification_read(uuid),public.admin_get_delivery_vapid_public_key() to authenticated;
