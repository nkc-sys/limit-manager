-- =====================================================================
-- 004 · 상품별 자서 가능 기간 + 공휴일
--  · 최장 기간: 자서일은 실행일 포함 최장 N일 전부터 (예: 주담대 50일)
--  · 최소 영업일: 자서일 다음날부터 실행일까지 영업일 N일 이상 (예: 주담대 6일)
--    예) 실행일 2027-01-29(금), 50일·6영업일 → 자서 가능 2026-12-11 ~ 2027-01-21
--  · 영업일 = 토·일·공휴일(holidays 표)을 뺀 날
-- =====================================================================

-- 1. 상품 기준
alter table public.products rename column sign_window_days to max_days;
alter table public.products add column if not exists min_business_days int
  check (min_business_days is null or min_business_days >= 0);
alter table public.products add constraint products_max_days_chk
  check (max_days is null or max_days > 0);

-- 2. 공휴일
create table if not exists public.holidays (
  day   date primary key,
  name  text not null
);
alter table public.holidays enable row level security;
create policy read_all on public.holidays for select to authenticated using (public.my_role() is not null);
create policy admin_write on public.holidays for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
grant select, insert, update, delete on public.holidays to authenticated;

insert into public.holidays (day, name) values
  ('2026-12-25','성탄절'),
  ('2027-01-01','신정'),
  ('2027-02-06','설날 연휴'),('2027-02-07','설날'),('2027-02-08','설날 연휴'),('2027-02-09','대체공휴일(설날)'),
  ('2027-03-01','삼일절'),
  ('2027-05-01','노동절'),('2027-05-03','대체공휴일(노동절)'),
  ('2027-05-05','어린이날'),
  ('2027-05-13','부처님오신날'),
  ('2027-06-06','현충일'),
  ('2027-07-17','제헌절'),('2027-07-19','대체공휴일(제헌절)'),
  ('2027-08-15','광복절'),('2027-08-16','대체공휴일(광복절)'),
  ('2027-09-14','추석 연휴'),('2027-09-15','추석'),('2027-09-16','추석 연휴'),
  ('2027-10-03','개천절'),('2027-10-04','대체공휴일(개천절)'),
  ('2027-10-09','한글날'),('2027-10-11','대체공휴일(한글날)'),
  ('2027-12-25','성탄절'),('2027-12-27','대체공휴일(성탄절)')
on conflict (day) do nothing;

-- 3. 영업일 계산
create or replace function public.is_business_day(d date) returns boolean
language sql stable as $$
  select extract(isodow from d) < 6 and not exists (select 1 from public.holidays h where h.day = d)
$$;

-- 자서일 다음날부터 실행일까지(실행일 포함) 영업일 수
create or replace function public.business_days_after(p_from date, p_to date) returns int
language sql stable as $$
  select count(*)::int
    from generate_series(p_from + 1, p_to, interval '1 day') g(d)
   where public.is_business_day(g.d::date)
$$;

-- 영업일 N일을 남기는 가장 늦은 자서일
create or replace function public.latest_sign_date(p_exec date, p_min int) returns date
language plpgsql stable as $$
declare d date := p_exec; n int := 0;
begin
  while n < p_min loop
    if public.is_business_day(d) then n := n + 1; end if;
    d := d - 1;
  end loop;
  return d;
end $$;

grant execute on function public.is_business_day(date), public.business_days_after(date, date),
                         public.latest_sign_date(date, int) to authenticated;

-- 4. 신청 함수 교체 (기간 검사 추가)
-- 5-3. 신청 (상담사) — 신청 즉시 한도 점유
create or replace function public.apply_limit(
  p_pool text, p_product_id bigint, p_customer_name text, p_amount bigint,
  p_sign_date date, p_exec_date date
) returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me        public.members;
  v_pool    public.limit_pools;
  v_loan    text;
  v_team    text;
  r         record;
  v_rem     bigint;
  v_mine    bigint;
  v_app     public.applications;
  v_prod    public.products;
  v_bd      int;
begin
  select * into me from public.current_member();
  if me.id is null then raise exception '등록된 상담사 계정이 아닙니다.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception '신청 금액을 확인해 주세요.'; end if;
  if p_customer_name is null or btrim(p_customer_name) = '' then
    raise exception '고객명을 입력해 주세요.';
  end if;
  if p_exec_date < p_sign_date then raise exception '실행 예정일이 자서 예정일보다 빠릅니다.'; end if;

  -- 상위 풀까지 법인 → 하위 순서로 잠금 (동시 신청 시 한도 초과 방지)
  for r in select a.id from public.pool_ancestors(p_pool) a order by a.depth desc loop
    perform 1 from public.limit_pools where id = r.id for update;
  end loop;

  select * into v_pool from public.limit_pools where id = p_pool;
  if not found then raise exception '한도풀(%)이 없습니다.', p_pool; end if;

  -- 신청 자격
  if v_pool.level = '팀' and v_pool.team_id is distinct from me.team_id then
    raise exception '다른 팀의 한도입니다.';
  elsif v_pool.level = '개인' and v_pool.member_id <> me.id then
    raise exception '본인에게 배정된 한도가 아닙니다.';
  elsif v_pool.level = '그룹' and not exists (
      select 1 from public.limit_group_members g where g.pool_id = p_pool and g.member_id = me.id) then
    raise exception '이 그룹 한도의 대상자가 아닙니다.';
  end if;

  -- 상품 · 대출종류
  select * into v_prod from public.products where id = p_product_id and active;
  if v_prod.id is null then raise exception '상품을 확인해 주세요.'; end if;
  v_loan := v_prod.loan_type;

  -- 자서 가능 기간: 실행일 포함 최장 N일 전부터
  if v_prod.max_days is not null and (p_exec_date - p_sign_date + 1) > v_prod.max_days then
    raise exception '[%] 자서는 실행일 포함 최장 %일 전(%)부터 가능합니다.',
      v_prod.name, v_prod.max_days, to_char(p_exec_date - (v_prod.max_days - 1), 'YYYY-MM-DD');
  end if;
  -- 심사 기준: 자서일 다음날부터 실행일까지 영업일이 최소 N일
  if coalesce(v_prod.min_business_days, 0) > 0 then
    v_bd := public.business_days_after(p_sign_date, p_exec_date);
    if v_bd < v_prod.min_business_days then
      raise exception '[%] 실행일까지 영업일이 최소 %일 남아야 합니다(현재 %일). 가장 늦은 자서일은 %입니다.',
        v_prod.name, v_prod.min_business_days, v_bd,
        to_char(public.latest_sign_date(p_exec_date, v_prod.min_business_days), 'YYYY-MM-DD');
    end if;
  end if;
  if v_pool.loan_type <> '통합' and v_pool.loan_type <> v_loan then
    raise exception '이 한도는 %대출 전용입니다.', v_pool.loan_type;
  end if;

  -- 기간: 실행 예정일이 풀 기간 안 (조기 종료일 전까지)
  for r in select p.* from public.pool_ancestors(p_pool) a join public.limit_pools p on p.id = a.id loop
    if p_exec_date < r.start_date
       or p_exec_date > least(r.end_date, coalesce(r.closed_at - 1, r.end_date)) then
      raise exception '실행 예정일이 [%] 기간을 벗어납니다.', r.name;
    end if;
  end loop;

  -- 잔여 한도: 자신과 모든 상위 풀에서 확인
  for r in select p.* from public.pool_ancestors(p_pool) a join public.limit_pools p on p.id = a.id loop
    v_rem := r.amount - public.pool_used(r.id);
    if p_amount > v_rem then
      raise exception '[%] 잔여 한도(%원)를 넘습니다.', r.name,
        to_char(greatest(v_rem, 0), 'FM999,999,999,999,999');
    end if;
    -- 개인 상한
    if r.per_person_cap is not null then
      select coalesce(sum(a.amount), 0) into v_mine
        from public.applications a
       where a.member_id = me.id and public.is_holding(a.status)
         and a.pool_id in (select public.pool_subtree(r.id));
      if v_mine + p_amount > r.per_person_cap then
        raise exception '[%] 개인 상한(%원)을 넘습니다. 남은 개인 한도는 %원입니다.', r.name,
          to_char(r.per_person_cap, 'FM999,999,999,999,999'),
          to_char(greatest(r.per_person_cap - v_mine, 0), 'FM999,999,999,999,999');
      end if;
    end if;
  end loop;

  select name into v_team from public.teams where id = me.team_id;

  insert into public.applications (app_no, member_id, member_code, member_name, team_id, team_name,
                                   pool_id, product_id, loan_type, customer_name, amount,
                                   sign_date, exec_date, status)
  values (public.next_app_no(extract(year from p_exec_date)::int),
          me.id, me.member_code, me.name, me.team_id, v_team,
          p_pool, p_product_id, v_loan, btrim(p_customer_name), p_amount,
          p_sign_date, p_exec_date, '신청')
  returning * into v_app;

  insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name)
  values (v_app.id, '신청', null, '신청', me.id, me.name);

  return v_app;
end $$;


-- 5. 담보 상품 기본값 (비어 있을 때만): 최장 50일 · 최소 6영업일
update public.products set max_days = 50 where loan_type = '담보' and max_days is null;
update public.products set min_business_days = 6 where loan_type = '담보' and min_business_days is null;
