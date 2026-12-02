-- A Snap token is not a successful subscription payment.
alter table subscriptions drop constraint if exists subscriptions_status_check;
alter table subscriptions add constraint subscriptions_status_check
  check(status in ('pending','active','paused','cancelled','expired'));
alter table subscriptions add column if not exists expected_amount numeric(12,2);
alter table subscriptions add column if not exists payment_applied_at timestamptz;
alter table subscriptions add column if not exists midtrans_transaction_id text;
alter table subscriptions add column if not exists updated_at timestamptz not null default now();

create or replace function apply_saas_payment(p_order_id text,p_transaction jsonb,p_plan jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare s subscriptions%rowtype; t tenants%rowtype; tx text:=p_transaction->>'transaction_status';
begin
  select * into s from subscriptions where midtrans_subscription_id=p_order_id;
  if not found then raise exception 'Subscription not found'; end if;
  select * into t from tenants where id=s.tenant_id for update;
  select * into s from subscriptions where midtrans_subscription_id=p_order_id for update;
  if s.expected_amount is null or s.expected_amount<=0
    or (p_transaction->>'gross_amount')::numeric is distinct from s.expected_amount
    or p_transaction->>'order_id' is distinct from p_order_id
    or (p_transaction ? 'currency' and p_transaction->>'currency'<>'IDR')
    or coalesce(p_transaction->>'transaction_id','')=''
    or (s.midtrans_transaction_id is not null and s.midtrans_transaction_id<>p_transaction->>'transaction_id')
    or p_plan->>'id' is distinct from s.plan then
    raise exception 'Subscription payment identity or amount mismatch';
  end if;
  if tx in ('settlement','capture') then
    if coalesce(p_transaction->>'fraud_status','accept')<>'accept'
      or (tx='capture' and p_transaction->>'payment_type' is distinct from 'credit_card') then
      raise exception 'Subscription payment not accepted';
    end if;
    if s.payment_applied_at is not null then return to_jsonb(s); end if;
    -- A delayed older payment must not replace a more recent verified plan.
    if not exists(select 1 from subscriptions where tenant_id=s.tenant_id
      and payment_applied_at is not null and created_at>s.created_at) then
      update tenants set plan=s.plan,message_quota=(p_plan->>'messageQuota')::integer,
        agent_action_quota=(p_plan->>'agentActionQuota')::integer,midtrans_subscription_id=p_order_id,
        updated_at=now() where id=s.tenant_id;
    end if;
    update subscriptions set status='active',payment_applied_at=now(),
      midtrans_transaction_id=p_transaction->>'transaction_id',
      current_period_start=now(),current_period_end=now()+interval '30 days',updated_at=now()
      where id=s.id returning * into s;
    insert into usage_logs(tenant_id,resource_type,quantity,cost_idr,metadata)
      values(s.tenant_id,'subscription_payment',1,s.expected_amount,
        jsonb_build_object('order_id',p_order_id,'plan',s.plan));
  elsif tx in ('expire','deny','cancel') and s.payment_applied_at is null then
    update subscriptions set status='cancelled',updated_at=now() where id=s.id returning * into s;
  elsif tx<>'pending' and tx not in ('expire','deny','cancel') then
    raise exception 'Unsupported subscription payment status; manual reconciliation required';
  end if;
  return to_jsonb(s);
end $$;
revoke all on function apply_saas_payment(text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function apply_saas_payment(text,jsonb,jsonb) to service_role;

