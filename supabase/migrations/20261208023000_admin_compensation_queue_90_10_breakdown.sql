create or replace function public.admin_rider_compensation_queue()
returns jsonb
language plpgsql
security definer
set search_path=''
as $function$
declare
 v_org uuid:=app_private.operator_org_id();
 v_rows jsonb;
begin
 if auth.uid() is null or not app_private.is_staff(array['platform_owner','platform_admin']) then
  raise exception 'not_allowed' using errcode='42501';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object(
  'accrual_id',a.id,'rider_id',a.rider_id,'rider_name',r.legal_name,
  'order_id',a.order_id,'order_code',o.order_code,'vertical',a.vertical,
  'distance_km',a.distance_km,'base_pay_cents',a.base_pay_cents,
  'platform_share_cents',a.platform_share_cents,
  'market_bonus_cents',a.market_bonus_cents,'total_pay_cents',a.total_pay_cents,
  'status',a.status,'created_at',a.created_at,
  'settlement_id',s.id,'settlement_status',s.status,
  'payment_reference',s.payment_reference,
  'payment_method',s.payment_method,'paid_at',s.paid_at
 ) order by a.created_at desc),'[]'::jsonb)
 into v_rows
 from public.rider_compensation_accruals a
 join public.riders r on r.id=a.rider_id and r.organization_id=a.organization_id
 join public.delivery_orders o on o.id=a.order_id and o.organization_id=a.organization_id
 left join public.rider_compensation_settlement_items si
  on si.organization_id=a.organization_id and si.accrual_id=a.id
 left join public.rider_compensation_settlements s
  on s.organization_id=si.organization_id and s.id=si.settlement_id
 where a.organization_id=v_org;
 return jsonb_build_object('success',true,'accruals',v_rows);
end;
$function$;
revoke all on function public.admin_rider_compensation_queue() from public,anon;
grant execute on function public.admin_rider_compensation_queue() to authenticated;