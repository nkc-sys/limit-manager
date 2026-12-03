-- =====================================================================
-- 017 · 월 한도 배정 (풀유형 · 기간유형 · 신입풀 · 1인 최대한도)
--  풀유형  : 법인풀 / 팀풀(인원 비례) / 개인풀(인원 비례)
--  신입풀  : 각 기간 법인 한도의 N%(기본 10%)를 신입(자서일 기준 입사 1년 미만) 공용으로
--  기간유형: 1개월 / 1주 / 2주 / 3주 / 4주 — 달력 주(월~일)로 나누고 달 경계에서 자름
--            기간마다 금액은 센터장이 직접 입력
--  1인당 기간별 최대한도: 경력·신입 따로, 담보·전세·통합(두 종류 합계)
--  · 하위로 나눠 준 한도에 직접 신청하면 나눠 주지 않은 몫까지만 (기존 빈틈 보완)
-- =====================================================================
create table if not exists public.allocation_rounds (
  id           bigint generated always as identity primary key,
  name         text not null,
  month        date not null,                       -- 그 달 1일
  period_type  text not null check (period_type in ('1개월','1주','2주','3주','4주')),
  pool_type    text not null check (pool_type in ('법인풀','팀풀','개인풀')),
  loan_mode    text not null check (loan_mode in ('구분','통합')),
  newbie_pct   numeric not null default 10 check (newbie_pct >= 0 and newbie_pct < 100),
  caps         jsonb not null default '{}'::jsonb,  -- {"경력":{"담보":..,"전세":..,"통합":..},"신입":{...}}
  memo         text,
  created_by   uuid references public.members(id),
  created_at   timestamptz not null default now()
);
alter table public.allocation_rounds enable row level security;
drop policy if exists read_all on public.allocation_rounds;
create policy read_all on public.allocation_rounds for select to authenticated using (public.my_role() is not null);
grant select on public.allocation_rounds to authenticated;
drop trigger if exists trg_audit on public.allocation_rounds;
create trigger trg_audit after insert or update or delete on public.allocation_rounds
  for each row execute function public.audit_trigger();

alter table public.limit_pools
  add column if not exists round_id bigint references public.allocation_rounds(id) on delete cascade,
  add column if not exists period_no int,
  add column if not exists newbie_only boolean not null default false;

-- 신입: 자서일 기준 입사 1년 미만
create or replace function public.is_newbie(p_member public.members, p_on date) returns boolean
language sql stable as $$
  select p_member.join_date is not null and p_member.join_date > (p_on - interval '1 year')::date
$$;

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
  v_round public.allocation_rounds;
  v_kind  text;
  v_unal  bigint;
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
  elsif v_pool.level = '그룹' and v_pool.newbie_only then
    -- 신입풀: 자서일 기준 입사 1년 미만만
    if not public.is_newbie(p_member, p_sign) then
      raise exception '신입 한도는 자서일 기준 입사 1년 미만만 쓸 수 있습니다.';
    end if;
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

  -- 하위로 나눠 준 한도에 직접 신청하면 '나눠 주지 않은 몫'까지만
  if exists (select 1 from public.limit_pools c where c.parent_id = p_pool and c.closed_at is null) then
    select v_pool.amount
           - (select coalesce(sum(c.amount), 0) from public.limit_pools c where c.parent_id = p_pool and c.closed_at is null)
           - (select coalesce(sum(a.amount), 0) from public.applications a
               where a.pool_id = p_pool and public.is_holding(a.status) and a.id is distinct from p_exclude_app)
      into v_unal;
    if p_amount > v_unal then
      raise exception '[%] 하위(팀·개인·신입)로 나눠 주고 남은 공용 몫은 %원입니다. 본인에게 배정된 한도로 신청해 주세요.',
        v_pool.name, to_char(greatest(v_unal, 0), 'FM999,999,999,999,999');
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

  -- 월 배정의 1인당 기간별 최대한도 (경력·신입 따로, 담보·전세·통합)
  select r2.* into v_round
    from public.limit_pools p join public.allocation_rounds r2 on r2.id = p.round_id
   where p.id in (select a.id from public.pool_ancestors(p_pool) a)
   limit 1;
  if v_round.id is not null and v_round.caps is not null and v_round.caps <> '{}'::jsonb then
    v_kind := case when public.is_newbie(p_member, p_sign) then '신입' else '경력' end;
    -- 대출종류별 (같은 기간 안의 같은 종류 신청 합계)
    v_cap := nullif(v_round.caps -> v_kind ->> v_prod.loan_type, '')::bigint;
    if v_cap is not null then
      select coalesce(sum(a.amount), 0) into v_mine
        from public.applications a join public.limit_pools p on p.id = a.pool_id
       where a.member_id = p_member.id and public.is_holding(a.status) and a.id is distinct from p_exclude_app
         and p.round_id = v_round.id and p.period_no = (select period_no from public.limit_pools where id = p_pool)
         and a.loan_type = v_prod.loan_type;
      if v_mine + p_amount > v_cap then
        raise exception '1인 %대출 한도(%, 이 기간 %원)를 넘습니다. 남은 금액은 %원입니다.',
          v_prod.loan_type, v_kind, to_char(v_cap, 'FM999,999,999,999,999'),
          to_char(greatest(v_cap - v_mine, 0), 'FM999,999,999,999,999');
      end if;
    end if;
    -- 상품 통합 (같은 기간 안의 모든 신청 합계)
    v_cap := nullif(v_round.caps -> v_kind ->> '통합', '')::bigint;
    if v_cap is not null then
      select coalesce(sum(a.amount), 0) into v_mine
        from public.applications a join public.limit_pools p on p.id = a.pool_id
       where a.member_id = p_member.id and public.is_holding(a.status) and a.id is distinct from p_exclude_app
         and p.round_id = v_round.id and p.period_no = (select period_no from public.limit_pools where id = p_pool);
      if v_mine + p_amount > v_cap then
        raise exception '1인 통합 한도(%, 이 기간 %원)를 넘습니다. 남은 금액은 %원입니다.',
          v_kind, to_char(v_cap, 'FM999,999,999,999,999'), to_char(greatest(v_cap - v_mine, 0), 'FM999,999,999,999,999');
      end if;
    end if;
  end if;

  return v_prod.loan_type;
end $$;
revoke all on function public.check_placement(public.members,text,bigint,bigint,date,date,bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 월 한도 배정 만들기
--  p = {
--   "name":"2027년 1월", "month":"2027-01-01", "period_type":"1주", "pool_type":"개인풀",
--   "loan_mode":"구분", "newbie_pct":10, "caps":{...},
--   "periods":[{"start":"2027-01-01","end":"2027-01-03","amounts":{"담보":..,"전세":..}}, ...]
--  }
-- ---------------------------------------------------------------------
create or replace function public.create_allocation_round(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me        public.members;
  v_round   public.allocation_rounds;
  v_month   date := (p->>'month')::date;
  v_pct     numeric := coalesce((p->>'newbie_pct')::numeric, 0);
  per       jsonb;
  i         int := 0;
  lt        text;
  amt       bigint;
  v_corp    text;
  v_rest    bigint;
  v_new     bigint;
  v_total   int;
  v_alloc   bigint;
  v_year    int := extract(year from (p->>'month')::date)::int;
  t         record;
  m         record;
  n_pools   int := 0;
  v_start   date;
  v_end     date;
  v_prev    date;
  v_label   text;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 배정할 수 있습니다.'; end if;
  if v_month is null or extract(day from v_month) <> 1 then raise exception '기준 월을 확인해 주세요.'; end if;
  if jsonb_array_length(coalesce(p->'periods', '[]')) = 0 then raise exception '기간이 없습니다.'; end if;

  insert into public.allocation_rounds (name, month, period_type, pool_type, loan_mode, newbie_pct, caps, memo, created_by)
  values (coalesce(nullif(btrim(p->>'name'), ''), to_char(v_month, 'YYYY"년" FMMM"월"')), v_month,
          p->>'period_type', p->>'pool_type', p->>'loan_mode', v_pct,
          coalesce(p->'caps', '{}'::jsonb), nullif(btrim(coalesce(p->>'memo', '')), ''), me.id)
  returning * into v_round;

  v_prev := v_month - 1;
  for per in select * from jsonb_array_elements(p->'periods') loop
    i := i + 1;
    v_start := (per->>'start')::date;
    v_end   := (per->>'end')::date;
    if v_start <> v_prev + 1 or v_end < v_start or v_end > (v_month + interval '1 month' - interval '1 day')::date then
      raise exception '%번째 기간(% ~ %)이 이어지지 않거나 달을 벗어납니다.', i, v_start, v_end;
    end if;
    v_prev := v_end;
    v_label := case when v_round.period_type = '1개월' then '' else format(' %s기간(%s~%s)', i, to_char(v_start, 'FMMM/FMDD'), to_char(v_end, 'FMMM/FMDD')) end;

    for lt, amt in select key, (value #>> '{}')::bigint from jsonb_each(per->'amounts') loop
      continue when amt is null or amt <= 0;
      if lt not in ('담보','전세','통합') then raise exception '대출종류(%)를 확인해 주세요.', lt; end if;

      -- 법인풀
      v_corp := public.next_pool_id('법인', v_year);
      insert into public.limit_pools (id, level, loan_type, name, amount, start_date, end_date, allocation,
                                      memo, created_by, round_id, period_no)
      values (v_corp, '법인', lt, v_round.name || v_label || ' ' || lt, amt, v_start, v_end, '선착순',
              '월 한도 배정', me.id, v_round.id, i);
      n_pools := n_pools + 1;

      -- 신입풀 (법인 한도의 N%)
      v_new := floor(amt * v_pct / 100 / 10000) * 10000;
      if v_new > 0 then
        insert into public.limit_pools (id, parent_id, level, loan_type, name, amount, start_date, end_date,
                                        allocation, memo, created_by, round_id, period_no, newbie_only)
        values (public.next_pool_id('그룹', v_year), v_corp, '그룹', lt, v_round.name || v_label || ' ' || lt || ' 신입',
                v_new, v_start, v_end, '선착순', format('신입 %s%%', v_pct), me.id, v_round.id, i, true);
        n_pools := n_pools + 1;
      end if;
      v_rest := amt - v_new;

      -- 팀풀: 팀 인원 비례 (재직 상담사 기준, 만원 단위 내림 — 남는 금액은 법인 공용 몫)
      if v_round.pool_type = '팀풀' then
        select count(*) into v_total from public.members x
         where x.status = '재직' and x.team_id is not null and x.role <> 'viewer';
        for t in select tm.id, tm.name, count(x.*) n from public.teams tm
                   join public.members x on x.team_id = tm.id and x.status = '재직' and x.role <> 'viewer'
                  group by tm.id, tm.name order by tm.name loop
          v_alloc := floor(v_rest::numeric * t.n / v_total / 10000) * 10000;
          continue when v_alloc <= 0;
          insert into public.limit_pools (id, parent_id, level, loan_type, name, team_id, amount, start_date, end_date,
                                          allocation, memo, created_by, round_id, period_no)
          values (public.next_pool_id('팀', v_year), v_corp, '팀', lt, v_round.name || v_label || ' ' || lt || ' ' || t.name,
                  t.id, v_alloc, v_start, v_end, '선착순', format('인원 %s명 비례', t.n), me.id, v_round.id, i);
          n_pools := n_pools + 1;
        end loop;
      end if;

      -- 개인풀: 1인 균등 (= 인원 비례)
      if v_round.pool_type = '개인풀' then
        select count(*) into v_total from public.members x where x.status = '재직' and x.role <> 'viewer';
        v_alloc := floor(v_rest::numeric / greatest(v_total, 1) / 10000) * 10000;
        if v_alloc > 0 then
          for m in select x.id, x.name from public.members x where x.status = '재직' and x.role <> 'viewer' order by x.name loop
            insert into public.limit_pools (id, parent_id, level, loan_type, name, member_id, amount, start_date, end_date,
                                            allocation, memo, created_by, round_id, period_no)
            values (public.next_pool_id('개인', v_year), v_corp, '개인', lt, v_round.name || v_label || ' ' || lt || ' ' || m.name,
                    m.id, v_alloc, v_start, v_end, '선착순', format('%s명 균등', v_total), me.id, v_round.id, i);
            n_pools := n_pools + 1;
          end loop;
        end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('round_id', v_round.id, 'name', v_round.name, 'pools', n_pools, 'periods', i);
end $$;

-- 배정 취소 (아직 신청이 하나도 없을 때만)
create or replace function public.delete_allocation_round(p_round bigint) returns void
language plpgsql security definer set search_path = public as $$
declare me public.members;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 취소할 수 있습니다.'; end if;
  if exists (select 1 from public.applications a join public.limit_pools p on p.id = a.pool_id where p.round_id = p_round) then
    raise exception '이 배정으로 들어온 신청이 있어 취소할 수 없습니다. 금액 조정은 한도 조정을 쓰세요.';
  end if;
  delete from public.limit_group_members where pool_id in (select id from public.limit_pools where round_id = p_round);
  delete from public.limit_pools where round_id = p_round and parent_id is not null;
  delete from public.limit_pools where round_id = p_round;
  delete from public.allocation_rounds where id = p_round;
end $$;

grant execute on function public.create_allocation_round(jsonb), public.delete_allocation_round(bigint) to authenticated;
revoke all on function public.create_allocation_round(jsonb), public.delete_allocation_round(bigint) from anon;
grant execute on function public.is_newbie(public.members, date) to authenticated;

-- 한도풀 조회용 뷰에 새 칸(round_id·period_no·newbie_only) 반영
drop view if exists public.pool_status;
create view public.pool_status
with (security_invoker = true) as
select p.*,
       public.pool_used(p.id)                as used_amount,
       p.amount - public.pool_used(p.id)     as remaining_amount
  from public.limit_pools p;
grant select on public.pool_status to authenticated;
