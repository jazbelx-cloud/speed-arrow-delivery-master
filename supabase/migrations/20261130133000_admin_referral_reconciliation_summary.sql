-- Add authorized financial reconciliation totals to the admin referral list.
create or replace function public.admin_list_rider_referrals()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_org uuid; v_rows jsonb; v_summary jsonb;
begin
 if (select auth.uid()) is null or not app_private.is_staff(array['platform_owner','platform_admin']) then
  raise exception 'not_allowed' using errcode='42501';
 end if;
 v_org:=app_private.operator_org_id();
 select coalesce(jsonb_agg(jsonb_build_object(
  'referral_id',rr.id,'status',rr.status,'completed_deliveries',rr.completed_deliveries,
  'target',rr.qualification_target,'reward_mxn',rr.reward_cents/100.0,'created_at',rr.created_at,
  'qualified_at',rr.qualified_at,'approved_at',rr.approved_at,'paid_at',rr.paid_at,
  'referrer_rider_id',rr.referrer_rider_id,'referrer_name',referrer.legal_name,
  'referred_rider_id',rr.referred_rider_id,'referred_name',referred.legal_name,
  'payment_reference',rr.payment_reference,'review_notes',rr.review_notes
 ) order by rr.created_at desc),'[]'::jsonb) into v_rows
 from public.rider_referrals rr join public.riders referrer on referrer.id=rr.referrer_rider_id
 join public.riders referred on referred.id=rr.referred_rider_id where rr.organization_id=v_org;
 select jsonb_build_object(
  'total',count(*),'registered',count(*) filter(where status='registered'),
  'in_progress',count(*) filter(where status='active'),'qualified',count(*) filter(where status='qualified'),
  'approved',count(*) filter(where status='approved'),'paid',count(*) filter(where status='paid'),
  'rejected',count(*) filter(where status='rejected'),
  'pending_review_mxn',coalesce(sum(reward_cents) filter(where status='qualified'),0)/100.0,
  'approved_to_pay_mxn',coalesce(sum(reward_cents) filter(where status='approved'),0)/100.0,
  'paid_mxn',coalesce(sum(reward_cents) filter(where status='paid'),0)/100.0,
  'potential_liability_mxn',coalesce(sum(reward_cents) filter(where status in ('qualified','approved')),0)/100.0
 ) into v_summary from public.rider_referrals where organization_id=v_org;
 return jsonb_build_object('success',true,'referrals',v_rows,'summary',v_summary);
end;
$$;
revoke all on function public.admin_list_rider_referrals() from public, anon;
grant execute on function public.admin_list_rider_referrals() to authenticated;
