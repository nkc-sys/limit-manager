-- =====================================================================
-- 021 · 한도 등록을 시작일~종료일로 + 제목 자동(월·주차) + 조정 표시
--  · 1개월: 달마다 1일~말일 (여러 달 한 번에 가능)
--  · N주: 월~일 N주씩, 마지막 기간만 남은 주만큼 짧을 수 있음
--  · 풀 이름 = 기간 제목(그 주 목요일이 속한 달의 주차, 예: 2026년 12월 1주차~2주차) + 대출종류
--  · 한도 금액을 바꾸면 처음 금액과 조정 시각을 남겨 목록에 「처음 → 지금」으로 표시
-- =====================================================================

alter table public.limit_pools
  add column if not exists initial_amount bigint,
  add column if not exists adjusted_at    timestamptz;
update public.limit_pools set initial_amount = amount where initial_amount is null;

create or replace function public.pool_amount_track() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.initial_amount := coalesce(new.initial_amount, new.amount);
  elsif new.amount is distinct from old.amount then
    new.initial_amount := coalesce(old.initial_amount, old.amount);
    new.adjusted_at := now();
  end if;
  return new;
end $$;
drop trigger if exists pool_amount_track on public.limit_pools;
create trigger pool_amount_track before insert or update on public.limit_pools
  for each row execute function public.pool_amount_track();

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
  v_base    text;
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
      -- 1개월: 달마다 1일 ~ 말일
      if extract(day from v_start) <> 1 or v_end <> (date_trunc('month', v_start) + interval '1 month' - interval '1 day')::date then
        raise exception '%번째 기간(% ~ %)은 1일부터 말일까지여야 합니다.', i, v_start, v_end;
      end if;
    else
      -- 주 단위: 월요일 ~ 일요일, N주씩 (마지막 기간만 남은 주만큼 짧을 수 있음)
      if extract(isodow from v_start) <> 1 or extract(isodow from v_end) <> 7
         or (v_end - v_start + 1) > 7 * left(v_round.period_type, 1)::int
         or (i < jsonb_array_length(p->'periods') and (v_end - v_start + 1) <> 7 * left(v_round.period_type, 1)::int) then
        raise exception '%번째 기간(% ~ %)은 월요일부터 일요일까지 %여야 합니다.', i, v_start, v_end, v_round.period_type;
      end if;
      if i = 1 and (v_start < v_month - 6 or v_start > (v_month + interval '1 month' - interval '1 day')::date) then
        raise exception '첫 기간 시작일(%)을 확인해 주세요.', v_start;
      end if;
    end if;
    if i > 1 and v_start <> v_prev + 1 then
      raise exception '%번째 기간(%)이 앞 기간과 이어지지 않습니다.', i, v_start;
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
    -- 풀 이름 = 그 기간의 제목(예: 2026년 12월 1주차~2주차) + 대출종류
    v_base := coalesce(nullif(btrim(per->>'label'), ''), v_round.name ||
               case when v_round.period_type = '1개월' then '' else format(' %s기간(%s~%s)', i, to_char(v_start, 'FMMM/FMDD'), to_char(v_end, 'FMMM/FMDD')) end);

    for lt, amt in select key, (value #>> '{}')::bigint from jsonb_each(per->'amounts') loop
      continue when amt is null or amt <= 0;
      if lt not in ('담보','전세','통합') then raise exception '대출종류(%)를 확인해 주세요.', lt; end if;

      -- 법인풀
      v_corp := public.next_pool_id('법인', v_year);
      insert into public.limit_pools (id, level, loan_type, name, amount, start_date, end_date, allocation,
                                      memo, created_by, round_id, period_no)
      values (v_corp, '법인', lt, v_base || ' ' || lt, amt, v_start, v_end, '선착순',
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
        values (public.next_pool_id('그룹', v_year), v_corp, '그룹', lt, v_base || ' ' || lt || ' 신입',
                v_new, v_start, v_end, '선착순', format('신입 %s%% · %s명', v_pct, v_nnew), me.id, v_round.id, i, true,
                public.release_time(v_end));
        n_pools := n_pools + 1;
      end if;

      -- 경력 그룹 (나머지 전부)
      v_rest := amt - v_new;
      v_car := public.next_pool_id('그룹', v_year);
      insert into public.limit_pools (id, parent_id, level, loan_type, name, amount, start_date, end_date,
                                      allocation, memo, created_by, round_id, period_no, career_only, release_at)
      values (v_car, v_corp, '그룹', lt, v_base || ' ' || lt || ' 경력',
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
          values (public.next_pool_id('팀', v_year), v_car, '팀', lt, v_base || ' ' || lt || ' ' || t.name,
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
            values (public.next_pool_id('개인', v_year), v_car, '개인', lt, v_base || ' ' || lt || ' ' || m.name,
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
