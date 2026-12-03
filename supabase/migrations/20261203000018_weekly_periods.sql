-- 018: 기간유형 규칙 정정
--  · 1개월 = 1일 ~ 말일
--  · 1주~4주 = 달과 상관없이 월요일~일요일 단위로 반복 (달이 바뀌어도 자르지 않음)
--    첫 기간은 기준 월 1일이 든 주의 월요일부터 시작할 수 있음
--  · 다른 회차와 기간이 겹치는 배정은 막음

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

grant execute on function public.create_allocation_round(jsonb) to authenticated;
