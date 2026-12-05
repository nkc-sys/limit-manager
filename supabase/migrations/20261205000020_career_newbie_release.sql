-- =====================================================================
-- 020 · 경력·신입 두 그룹 + 남은 한도 법인 자동 반납
--  1) 한도 등록: 법인 → 경력 그룹(100-N%) / 신입 그룹(N%)
--       팀풀·개인풀은 경력 그룹 아래에서 '경력 인원'으로 나눔 (신입 제외)
--       신입은 신입 그룹만, 경력은 경력 그룹(과 그 아래 팀·개인)만 — 자서일 기준 입사 1년
--       기간 시작일 기준 신입이 없으면 신입 그룹을 만들지 않음
--  2) 남은 한도 자동 반납: 기간 마감 전날 15시(전날이 휴일이면 그 전 영업일 15시)
--       등록으로 만든 하위 풀(경력·신입 그룹, 팀, 개인)의 남은 금액을 법인 공용으로 돌림
--       반납 뒤 그 풀에 새 신청 불가, 반납 뒤 생긴 잔여(반납·자서금액 감소)도 곧바로 법인 몫
-- =====================================================================

alter table public.limit_pools
  add column if not exists career_only     boolean not null default false,
  add column if not exists release_at      timestamptz,   -- 자동 반납 예정 시각
  add column if not exists released_at     timestamptz,   -- 실제 반납 시각
  add column if not exists released_amount bigint;        -- 반납 당시 남은 금액

-- 마감 전날 15시 (전날이 영업일이 아니면 그 전 영업일)
create or replace function public.release_time(p_end date) returns timestamptz
language plpgsql stable as $$
declare d date := p_end - 1;
begin
  while not public.is_business_day(d) loop d := d - 1; end loop;
  return (d::timestamp + interval '15 hours') at time zone 'Asia/Seoul';
end $$;

-- 상위 풀에서 이 하위 풀이 차지하는 몫: 반납 전 = 배정 금액, 반납 후 = 실제 쓰는 금액
create or replace function public.pool_reserved(p_pool text) returns bigint
language sql stable as $$
  select case when p.released_at is not null then least(p.amount, public.pool_used(p.id)) else p.amount end
    from public.limit_pools p where p.id = p_pool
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
  elsif v_pool.level = '그룹' and (v_pool.newbie_only or v_pool.career_only) then
    null;  -- 경력·신입 그룹은 아래에서 자서일 기준으로 판단
  elsif v_pool.level = '그룹' and not exists (
      select 1 from public.limit_group_members g where g.pool_id = p_pool and g.member_id = p_member.id) then
    raise exception '이 그룹 한도의 대상자가 아닙니다.';
  end if;

  -- 경력·신입 구분 (자기 자신과 상위 풀 모두): 자서일 기준 입사 1년
  for r in select p.* from public.pool_ancestors(p_pool) a join public.limit_pools p on p.id = a.id loop
    if r.newbie_only and not public.is_newbie(p_member, p_sign) then
      raise exception '신입 한도는 자서일 기준 입사 1년 미만만 쓸 수 있습니다. 자서 예정일(%)에는 경력 한도를 써 주세요.', to_char(p_sign, 'YYYY-MM-DD');
    end if;
    if r.career_only and public.is_newbie(p_member, p_sign) then
      raise exception '경력 한도는 자서일 기준 입사 1년 이상만 쓸 수 있습니다. 신입 한도로 신청해 주세요.';
    end if;
    -- 법인으로 반납된 한도: 새 신청 불가 (이미 이 한도에 있던 건의 일정 변경·복구는 허용)
    if r.released_at is not null and r.level <> '법인' and not exists (
         select 1 from public.applications x where x.id = p_exclude_app and x.pool_id = p_pool) then
      raise exception '이 한도의 남은 금액은 [%] 반납 시각(%)에 법인으로 돌아갔습니다. 법인 한도로 신청해 주세요.',
        r.name, to_char(r.released_at at time zone 'Asia/Seoul', 'MM/DD HH24:MI');
    end if;
  end loop;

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
           - (select coalesce(sum(public.pool_reserved(c.id)), 0) from public.limit_pools c where c.parent_id = p_pool and c.closed_at is null)
           - (select coalesce(sum(a.amount), 0) from public.applications a
               where a.pool_id = p_pool and public.is_holding(a.status) and a.id is distinct from p_exclude_app)
      into v_unal;
    if p_amount > v_unal then
      raise exception '[%] 하위(경력·신입·팀·개인)로 나눠 주고 남은 공용 몫은 %원입니다. 본인에게 배정된 한도로 신청해 주세요.',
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
  v_car     text;
  v_nnew    int;
  v_ncar    int;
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
    if v_round.period_type = '1개월' then
      -- 1개월: 1일 ~ 말일
      if v_start <> v_month or v_end <> (v_month + interval '1 month' - interval '1 day')::date then
        raise exception '1개월 기간은 %부터 말일까지여야 합니다.', v_month;
      end if;
    else
      -- 주 단위: 월요일 ~ 일요일 × N주, 달과 상관없이 이어짐 (첫 기간 시작 월요일은 기준 월 1일이 든 주 ~ 말일)
      if extract(isodow from v_start) <> 1 or extract(isodow from v_end) <> 7
         or (v_end - v_start + 1) <> 7 * left(v_round.period_type, 1)::int then
        raise exception '%번째 기간(% ~ %)은 월요일부터 일요일까지 %여야 합니다.', i, v_start, v_end, v_round.period_type;
      end if;
      if i = 1 and (v_start < v_month - 6 or v_start > (v_month + interval '1 month' - interval '1 day')::date) then
        raise exception '첫 기간 시작 월요일(%)이 기준 월의 첫 주 안에 있어야 합니다.', v_start;
      end if;
      if i > 1 and v_start <> v_prev + 1 then
        raise exception '%번째 기간(%)이 앞 기간과 이어지지 않습니다.', i, v_start;
      end if;
    end if;
    -- 다른 배정 회차의 법인풀과 기간이 겹치면 안 됨
    if exists (select 1 from public.limit_pools x
                where x.round_id is not null and x.round_id <> v_round.id and x.level = '법인'
                  and x.closed_at is null and x.start_date <= v_end and x.end_date >= v_start
                  and (x.loan_type = '통합' or v_round.loan_mode = '통합'
                       or x.loan_type in (select key from jsonb_each(per->'amounts')))) then
      raise exception '%번째 기간(% ~ %)이 이미 배정된 다른 회차와 겹칩니다.', i, v_start, v_end;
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

      -- 경력·신입 인원 (기간 시작일 기준, 재직 상담사·조회 계정 제외)
      select count(*) filter (where public.is_newbie(x, v_start)), count(*) filter (where not public.is_newbie(x, v_start))
        into v_nnew, v_ncar
        from public.members x where x.status = '재직' and x.role <> 'viewer';

      -- 신입 그룹 (법인 한도의 N%) — 신입이 없으면 만들지 않음
      v_new := case when v_nnew > 0 then floor(amt * v_pct / 100 / 10000) * 10000 else 0 end;
      if v_new > 0 then
        insert into public.limit_pools (id, parent_id, level, loan_type, name, amount, start_date, end_date,
                                        allocation, memo, created_by, round_id, period_no, newbie_only, release_at)
        values (public.next_pool_id('그룹', v_year), v_corp, '그룹', lt, v_round.name || v_label || ' ' || lt || ' 신입',
                v_new, v_start, v_end, '선착순', format('신입 %s%% · %s명', v_pct, v_nnew), me.id, v_round.id, i, true,
                public.release_time(v_end));
        n_pools := n_pools + 1;
      end if;

      -- 경력 그룹 (나머지 전부)
      v_rest := amt - v_new;
      v_car := public.next_pool_id('그룹', v_year);
      insert into public.limit_pools (id, parent_id, level, loan_type, name, amount, start_date, end_date,
                                      allocation, memo, created_by, round_id, period_no, career_only, release_at)
      values (v_car, v_corp, '그룹', lt, v_round.name || v_label || ' ' || lt || ' 경력',
              v_rest, v_start, v_end, '선착순', format('경력 %s%% · %s명', 100 - case when v_new > 0 then v_pct else 0 end, v_ncar),
              me.id, v_round.id, i, true, public.release_time(v_end));
      n_pools := n_pools + 1;

      -- 팀풀: 팀의 경력 인원 비례 (만원 단위 내림 — 자투리는 경력 그룹 공용 몫)
      if v_round.pool_type = '팀풀' and v_ncar > 0 then
        for t in select tm.id, tm.name, count(x.*) n from public.teams tm
                   join public.members x on x.team_id = tm.id and x.status = '재직' and x.role <> 'viewer'
                                         and not public.is_newbie(x, v_start)
                  group by tm.id, tm.name order by tm.name loop
          v_alloc := floor(v_rest::numeric * t.n / v_ncar / 10000) * 10000;
          continue when v_alloc <= 0;
          insert into public.limit_pools (id, parent_id, level, loan_type, name, team_id, amount, start_date, end_date,
                                          allocation, memo, created_by, round_id, period_no, release_at)
          values (public.next_pool_id('팀', v_year), v_car, '팀', lt, v_round.name || v_label || ' ' || lt || ' ' || t.name,
                  t.id, v_alloc, v_start, v_end, '선착순', format('경력 %s명 비례', t.n), me.id, v_round.id, i,
                  public.release_time(v_end));
          n_pools := n_pools + 1;
        end loop;
      end if;

      -- 개인풀: 경력 1인 균등
      if v_round.pool_type = '개인풀' and v_ncar > 0 then
        v_alloc := floor(v_rest::numeric / v_ncar / 10000) * 10000;
        if v_alloc > 0 then
          for m in select x.id, x.name from public.members x
                    where x.status = '재직' and x.role <> 'viewer' and not public.is_newbie(x, v_start) order by x.name loop
            insert into public.limit_pools (id, parent_id, level, loan_type, name, member_id, amount, start_date, end_date,
                                            allocation, memo, created_by, round_id, period_no, release_at)
            values (public.next_pool_id('개인', v_year), v_car, '개인', lt, v_round.name || v_label || ' ' || lt || ' ' || m.name,
                    m.id, v_alloc, v_start, v_end, '선착순', format('경력 %s명 균등', v_ncar), me.id, v_round.id, i,
                    public.release_time(v_end));
            n_pools := n_pools + 1;
          end loop;
        end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('round_id', v_round.id, 'name', v_round.name, 'pools', n_pools, 'periods', i);
end $$;
grant execute on function public.create_allocation_round(jsonb) to authenticated;

-- 자동 반납 실행 (예약 작업이 10분마다 부름)
create or replace function public.release_unused_pools() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  perform set_config('app.actor', '시스템(남은 한도 자동 반납)', true);
  for r in select p.id, p.amount from public.limit_pools p
            where p.round_id is not null and p.level <> '법인' and p.released_at is null and p.closed_at is null
              and p.release_at is not null and p.release_at <= now()
            for update skip locked loop
    update public.limit_pools
       set released_at = now(), released_amount = greatest(r.amount - public.pool_used(r.id), 0)
     where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.release_unused_pools() from public, anon, authenticated;

-- 이미 등록된 회차의 하위 풀에도 반납 예정 시각을 채움
update public.limit_pools set release_at = public.release_time(end_date)
 where round_id is not null and level <> '법인' and release_at is null;

-- 화면용: 반납된 풀은 잔여 0, 하위가 있는 풀은 '공용 몫'(하위에 나눠 주고 남은 금액)도 함께
drop view if exists public.pool_status;
create view public.pool_status
with (security_invoker = true) as
select p.*,
       public.pool_used(p.id) as used_amount,
       case when p.released_at is not null and p.level <> '법인' then 0
            else p.amount - public.pool_used(p.id) end as remaining_amount,
       case when exists (select 1 from public.limit_pools c where c.parent_id = p.id and c.closed_at is null)
            then p.amount
                 - (select coalesce(sum(public.pool_reserved(c.id)), 0) from public.limit_pools c
                     where c.parent_id = p.id and c.closed_at is null)
                 - (select coalesce(sum(a.amount), 0) from public.applications a
                     where a.pool_id = p.id and public.is_holding(a.status))
       end as common_amount
  from public.limit_pools p;
grant select on public.pool_status to authenticated;

-- 예약 작업 (pg_cron 이 있을 때)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'limit-release';
    perform cron.schedule('limit-release', '*/10 * * * *', 'select public.release_unused_pools()');
  end if;
end $$;
