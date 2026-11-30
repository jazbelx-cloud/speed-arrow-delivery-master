create or replace function public.admin_rider_settlement_preview()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_org uuid; v_rows jsonb; v_summary jsonb;
begin
 if (select auth.uid()) is null or not app_private.is_staff(array['platform_owner','platform_admin']) then raise exception 'not_allowed' using errcode='42501'; end if;
 v_org:=app_private.operator_org_id();
 with rider_totals as (
  select r.id rider_id,r.legal_name,coalesce(a.delivery_count,0) delivery_count,
   coalesce(a.approved_base_cents,0) approved_base_cents,coalesce(a.pending_delivery_cents,0) pending_delivery_cents,
   coalesce(a.market_bonus_cents,0) market_bonus_cents,coalesce(f.referrals_approved,0) referrals_approved,
   coalesce(f.referrals_approved_cents,0) referrals_approved_cents,coalesce(f.referrals_paid,0) referrals_paid,
   coalesce(f.referrals_paid_cents,0) referrals_paid_cents,coalesce(f.referrals_review,0) referrals_review,
   coalesce(f.referrals_review_cents,0) referrals_review_cents
  from public.riders r
  left join (select rider_id,count(*) filter(where status in ('approved','pending_review')) delivery_count,
   coalesce(sum(base_pay_cents) filter(where status='approved'),0) approved_base_cents,
   coalesce(sum(total_pay_cents) filter(where status='pending_review'),0) pending_delivery_cents,
   coalesce(sum(market_bonus_cents) filter(where status='approved'),0) market_bonus_cents
   from public.rider_compensation_accruals where organization_id=v_org group by rider_id) a on a.rider_id=r.id
  left join (select referrer_rider_id,count(*) filter(where status='approved') referrals_approved,
   coalesce(sum(reward_cents) filter(where status='approved'),0) referrals_approved_cents,
   count(*) filter(where status='paid') referrals_paid,coalesce(sum(reward_cents) filter(where status='paid'),0) referrals_paid_cents,
   count(*) filter(where status='qualified') referrals_review,coalesce(sum(reward_cents) filter(where status='qualified'),0) referrals_review_cents
   from public.rider_referrals where organization_id=v_org group by referrer_rider_id) f on f.referrer_rider_id=r.id
  where r.organization_id=v_org
 )
 select coalesce(jsonb_agg(jsonb_build_object('rider_id',rider_id,'rider_name',legal_name,'delivery_count',delivery_count,
  'approved_delivery_mxn',approved_base_cents/100.0,'pending_delivery_review_mxn',pending_delivery_cents/100.0,
  'approved_market_bonus_mxn',market_bonus_cents/100.0,'referrals_approved_count',referrals_approved,
  'referrals_approved_mxn',referrals_approved_cents/100.0,'referrals_paid_count',referrals_paid,
  'referrals_paid_mxn',referrals_paid_cents/100.0,'referrals_review_count',referrals_review,
  'referrals_review_mxn',referrals_review_cents/100.0,
  'approved_to_settle_mxn',(approved_base_cents+market_bonus_cents+referrals_approved_cents)/100.0)
  order by legal_name),'[]'::jsonb) into v_rows from rider_totals;
 select jsonb_build_object('accrual_records',count(*),
  'delivery_approved_mxn',coalesce(sum(base_pay_cents) filter(where status='approved'),0)/100.0,
  'delivery_pending_review_mxn',coalesce(sum(total_pay_cents) filter(where status='pending_review'),0)/100.0,
  'market_bonus_approved_mxn',coalesce(sum(market_bonus_cents) filter(where status='approved'),0)/100.0)
 into v_summary from public.rider_compensation_accruals where organization_id=v_org;
 v_summary:=v_summary || (select jsonb_build_object(
  'referrals_approved_mxn',coalesce(sum(reward_cents) filter(where status='approved'),0)/100.0,
  'referrals_paid_mxn',coalesce(sum(reward_cents) filter(where status='paid'),0)/100.0,
  'referrals_pending_review_mxn',coalesce(sum(reward_cents) filter(where status='qualified'),0)/100.0)
  from public.rider_referrals where organization_id=v_org);
 v_summary:=v_summary || jsonb_build_object('approved_to_settle_mxn',
  (coalesce((v_summary->>'delivery_approved_mxn')::numeric,0)+coalesce((v_summary->>'market_bonus_approved_mxn')::numeric,0)+coalesce((v_summary->>'referrals_approved_mxn')::numeric,0)));
 return jsonb_build_object('success',true,'summary',v_summary,'riders',v_rows,
  'note','El pago base y el bono Market se muestran por separado. Solo registros aprobados integran el total por liquidar; pendientes de revisión quedan separados.');
end;
$$;
revoke all on function public.admin_rider_settlement_preview() from public, anon;
grant execute on function public.admin_rider_settlement_preview() to authenticated;
