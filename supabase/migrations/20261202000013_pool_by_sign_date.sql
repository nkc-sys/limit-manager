-- =====================================================================
-- 013 · 한도 차감은 자서일 기준
--  은행이 신청(접수=자서) 금액으로 한도를 차감하므로,
--  자서 예정일이 속한 기간의 한도에서 차감합니다.
--  예) 주간 한도 12/7~12/13: 이 주에 자서하는 금액 합계가 한도를 넘을 수 없음
--  · 일정 변경으로 자서일이 다른 기간으로 넘어가면 그 기간 한도로 옮겨 잡음
-- =====================================================================
create or replace function public.check_placement(
  p_member public.members, p_pool text, p_product_id bigint, p_amount bigint,
  p_sign date, p_exec date, p_exclude_app bigint default null
) returns text   -- 상품의 대출종류
language plpgsql security definer set search_path = public as $$
declare
  v_pool  public.limit_pools;
  v_prod  public.products;
  r       record;
  v_rem   bigint;
  v_mine  bigint;
  v_bd    int;
  v_cap   bigint;
begin
  if p_exec < p_sign then raise exception '실행 예정일이 자서 예정일보다 빠릅니다.'; end if;
  if not public.is_business_day(p_exec) then
    raise exception '실행 예정일(%)은 영업일이어야 합니다. 토·일·공휴일은 실행할 수 없습니다.',
      to_char(p_exec, 'YYYY-MM-DD') || ' ' || (array['일','월','화','수','목','금','토'])[extract(dow from p_exec)::int + 1] || '요일';
  end if;

  -- 잠금: 법인 → 하위 순서 (동시 처리 시 한도 초과 방지)
  for r in select a.id from public.pool_ancestors(p_pool) a order by a.depth desc loop
    perform 1 from public.limit_pools where id = r.id for update;
  end loop;

  select * into v_pool from public.limit_pools where id = p_pool;
  if not found then raise exception '한도풀(%)이 없습니다.', p_pool; end if;

  if v_pool.level = '팀' and v_pool.team_id is distinct from p_member.team_id then
    raise exception '다른 팀의 한도입니다.';
  elsif v_pool.level = '개인' and v_pool.member_id <> p_member.id then
    raise exception '본인에게 배정된 한도가 아닙니다.';
  elsif v_pool.level = '그룹' and not exists (
      select 1 from public.limit_group_members g where g.pool_id = p_pool and g.member_id = p_member.id) then
    raise exception '이 그룹 한도의 대상자가 아닙니다.';
  end if;

  select * into v_prod from public.products where id = p_product_id;
  if v_prod.id is null then raise exception '상품을 확인해 주세요.'; end if;
  if v_pool.loan_type <> '통합' and v_pool.loan_type <> v_prod.loan_type then
    raise exception '이 한도는 %대출 전용입니다.', v_pool.loan_type;
  end if;

  -- 상품별 1건 제한 금액: 은행 접수(자서) 기준이므로 자서 예정일로 판단
  v_cap := public.product_amount_cap(p_product_id, p_sign);
  if v_cap is not null and p_amount > v_cap then
    raise exception '[%] 자서일(%) 기준 1건 최대 %원까지 신청할 수 있습니다.',
      v_prod.name, to_char(p_sign, 'YYYY-MM-DD'), to_char(v_cap, 'FM999,999,999,999,999');
  end if;

  if v_prod.max_days is not null and (p_exec - p_sign + 1) > v_prod.max_days then
    raise exception '[%] 자서는 실행일 포함 최장 %일 전(%)부터 가능합니다.',
      v_prod.name, v_prod.max_days, to_char(p_exec - (v_prod.max_days - 1), 'YYYY-MM-DD');
  end if;
  if coalesce(v_prod.min_business_days, 0) > 0 then
    v_bd := public.business_days_after(p_sign, p_exec);
    if v_bd < v_prod.min_business_days then
      raise exception '[%] 실행일까지 영업일이 최소 %일 남아야 합니다(현재 %일). 가장 늦은 자서일은 %입니다.',
        v_prod.name, v_prod.min_business_days, v_bd,
        to_char(public.latest_sign_date(p_exec, v_prod.min_business_days), 'YYYY-MM-DD');
    end if;
  end if;

  for r in select p.* from public.pool_ancestors(p_pool) a join public.limit_pools p on p.id = a.id loop
    -- 한도 차감은 자서일 기준: 자서 예정일이 한도 기간 안에 있어야 함
    if p_sign < r.start_date or p_sign > least(r.end_date, coalesce(r.closed_at - 1, r.end_date)) then
      raise exception '자서 예정일(%)이 [%] 기간(% ~ %)을 벗어납니다.', to_char(p_sign, 'YYYY-MM-DD'), r.name,
        to_char(r.start_date, 'YYYY-MM-DD'), to_char(least(r.end_date, coalesce(r.closed_at - 1, r.end_date)), 'YYYY-MM-DD');
    end if;

    select r.amount - coalesce(sum(a.amount), 0) into v_rem
      from public.applications a
     where a.pool_id in (select public.pool_subtree(r.id))
       and public.is_holding(a.status)
       and a.id is distinct from p_exclude_app;
    if p_amount > v_rem then
      raise exception '[%] 잔여 한도(%원)를 넘습니다.', r.name,
        to_char(greatest(v_rem, 0), 'FM999,999,999,999,999');
    end if;

    if r.per_person_cap is not null then
      select coalesce(sum(a.amount), 0) into v_mine
        from public.applications a
       where a.member_id = p_member.id and public.is_holding(a.status)
         and a.pool_id in (select public.pool_subtree(r.id))
         and a.id is distinct from p_exclude_app;
      if v_mine + p_amount > r.per_person_cap then
        raise exception '[%] 개인 상한(%원)을 넘습니다. 남은 개인 한도는 %원입니다.', r.name,
          to_char(r.per_person_cap, 'FM999,999,999,999,999'),
          to_char(greatest(r.per_person_cap - v_mine, 0), 'FM999,999,999,999,999');
      end if;
    end if;
  end loop;

  return v_prod.loan_type;
end $$;
revoke all on function public.check_placement(public.members,text,bigint,bigint,date,date,bigint) from public, anon, authenticated;
