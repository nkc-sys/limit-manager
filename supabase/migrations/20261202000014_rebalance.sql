-- =====================================================================
-- 014 · 한도 축소 재조정 (이월)
--  예) 주간 한도 200억원 → 100억원
--  1. 이미 자서한 건(자서완료·실행)은 움직이지 않음
--  2. 나머지(확정·확인필요)는 실행일이 빠른 건부터 남기고, 넘치는 건은 이월 대상
--  3. 이월 = 같은 범위(법인/같은 팀/같은 개인/그룹 대상자)의 다음 기간 한도로,
--     자서 예정일은 다음 기간의 첫 영업일
--  4. 이월하면 자서 가능 기간(최장 일수·최소 영업일)이나 1건 제한 금액을 못 맞추는 건은
--     이번 주에 남기고, 대신 남기기로 했던 건 중 실행일 여유가 가장 큰 건을
--     금액이 비슷한 1건 또는 여러 건 합산으로 골라 이월 (교체)
--  5. 다음 기간 한도가 넘치면 같은 방식으로 그다음 기간으로 연쇄 이월
--  6. 먼저 시뮬레이션(미리보기) → 센터장 확인 → 실행
-- =====================================================================

alter table public.applications add column if not exists carried_at timestamptz;

-- 날짜가 영업일이 아니면 다음 영업일
create or replace function public.first_business_day_from(d date) returns date
language plpgsql stable as $$
declare x date := d;
begin
  while not public.is_business_day(x) loop x := x + 1; end loop;
  return x;
end $$;

-- 같은 범위의 다음 기간 한도
create or replace function public.next_pool_for(p_app public.applications, p_after date)
returns public.limit_pools
language sql stable security definer set search_path = public as $$
  select n.*
    from public.limit_pools cur
    join public.limit_pools n on n.level = cur.level
   where cur.id = p_app.pool_id
     and n.id <> cur.id
     and n.start_date > p_after
     and n.closed_at is null
     and (n.loan_type = '통합' or n.loan_type = p_app.loan_type)
     and (cur.level <> '팀'   or n.team_id = cur.team_id)
     and (cur.level <> '개인' or n.member_id = cur.member_id)
     and (cur.level <> '그룹' or exists (select 1 from public.limit_group_members g
                                          where g.pool_id = n.id and g.member_id = p_app.member_id))
   order by n.start_date, n.id
   limit 1
$$;

-- 이 날짜로 자서를 옮겨도 상품 규칙을 지키는지
create or replace function public.can_carry(p_app public.applications, p_new_sign date) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare v_prod public.products; v_cap bigint;
begin
  if p_new_sign is null or p_new_sign > p_app.exec_date then return false; end if;
  select * into v_prod from public.products where id = p_app.product_id;
  if v_prod.max_days is not null and (p_app.exec_date - p_new_sign + 1) > v_prod.max_days then return false; end if;
  if coalesce(v_prod.min_business_days, 0) > 0
     and public.business_days_after(p_new_sign, p_app.exec_date) < v_prod.min_business_days then return false; end if;
  v_cap := public.product_amount_cap(p_app.product_id, p_new_sign);
  if v_cap is not null and p_app.amount > v_cap then return false; end if;
  return true;
end $$;

-- 이월 목적지(다음 한도·새 자서일) 계산
create or replace function public.carry_target(p_app public.applications, p_from_pool public.limit_pools)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  np     public.limit_pools;
  v_last date := least(p_from_pool.end_date, coalesce(p_from_pool.closed_at - 1, p_from_pool.end_date));
  v_sign date;
begin
  np := public.next_pool_for(p_app, v_last);
  if np.id is null then
    return jsonb_build_object('ok', false, 'why', '다음 기간 한도 없음');
  end if;
  v_sign := public.first_business_day_from(greatest(np.start_date, (now() at time zone 'Asia/Seoul')::date));
  if v_sign > least(np.end_date, coalesce(np.closed_at - 1, np.end_date)) then
    return jsonb_build_object('ok', false, 'why', '다음 기간에 영업일 없음', 'pool', np.id);
  end if;
  if not public.can_carry(p_app, v_sign) then
    return jsonb_build_object('ok', false, 'why', '자서 가능 기간·1건 제한 불충족', 'pool', np.id, 'sign', v_sign);
  end if;
  return jsonb_build_object('ok', true, 'pool', np.id, 'pool_name', np.name, 'sign', v_sign);
end $$;

create or replace function public.app_brief(a public.applications) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', a.id, 'app_no', a.app_no, 'member', a.member_name, 'team', a.team_name,
                            'amount', a.amount, 'sign', a.sign_date, 'exec', a.exec_date, 'status', a.status)
$$;

-- ---------------------------------------------------------------------
-- 재조정 본체
--   p_dry_run = true 이면 계산만 하고 아무것도 바꾸지 않음(미리보기)
-- ---------------------------------------------------------------------
create or replace function public.rebalance_pool(
  p_pool text, p_new_amount bigint, p_dry_run boolean default true,
  p_reason text default null, p_depth int default 0
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me          public.members;
  v_pool      public.limit_pools;
  v_fixed     bigint;
  v_cap       bigint;
  v_keep_sum  bigint := 0;
  keep        bigint[] := '{}';
  carry       bigint[] := '{}';
  a           public.applications;
  k           public.applications;
  r           record;
  t           jsonb;
  cid         bigint;
  v_need      bigint;
  v_best      bigint;
  sel         bigint[];
  sel_sum     bigint;
  res         jsonb;
  kept_j      jsonb := '[]';
  carried_j   jsonb := '[]';
  swaps_j     jsonb := '[]';
  unres_j     jsonb := '[]';
  casc_j      jsonb := '[]';
  targets     text[] := '{}';
  v_children  bigint;
  v_reason    text := coalesce(nullif(btrim(p_reason), ''), '한도 축소');
begin
  select * into me from public.current_member();
  if p_depth = 0 and me.role is distinct from 'admin' then
    raise exception '센터장만 한도를 조정할 수 있습니다.';
  end if;
  if p_depth > 8 then
    return jsonb_build_object('pool', p_pool, 'error', '연쇄 이월이 너무 깁니다. 이후 기간 한도를 확인해 주세요.');
  end if;
  if p_new_amount is null or p_new_amount < 0 then raise exception '새 한도 금액을 확인해 주세요.'; end if;

  -- 미리보기: 실제로 바꿔 본 뒤 전부 되돌림 (계산 결과만 남김)
  if p_dry_run then
    begin
      res := public.rebalance_pool(p_pool, p_new_amount, false, p_reason, p_depth);
      raise exception using errcode = 'P0001', message = '__dry_run__';
    exception when sqlstate 'P0001' then
      if sqlerrm <> '__dry_run__' then raise; end if;
    end;
    return res || jsonb_build_object('dry_run', true);
  end if;

  select * into v_pool from public.limit_pools where id = p_pool for update;
  if not found then raise exception '한도풀(%)이 없습니다.', p_pool; end if;

  -- 하위 한도 합계보다 작게 줄일 수는 없음
  select coalesce(sum(amount), 0) into v_children from public.limit_pools
   where parent_id = p_pool and closed_at is null;
  if v_children > p_new_amount then
    raise exception '하위 한도 합계(%원)보다 작게 줄일 수 없습니다. 하위 한도를 먼저 조정해 주세요.',
      to_char(v_children, 'FM999,999,999,999,999');
  end if;

  if v_pool.amount <> p_new_amount then
    update public.limit_pools set amount = p_new_amount where id = p_pool;
  end if;

  -- 1. 움직일 수 없는 건(이미 자서)
  select coalesce(sum(x.amount), 0) into v_fixed from public.applications x
   where x.pool_id in (select public.pool_subtree(p_pool)) and x.status in ('자서완료','실행');
  v_cap := p_new_amount - v_fixed;

  -- 2. 실행일 빠른 순으로 남기고, 넘치는 건은 이월 대상 (빈자리는 뒤의 작은 건으로 채움)
  for a in select x.* from public.applications x
            where x.pool_id in (select public.pool_subtree(p_pool)) and x.status in ('확정','확인필요')
            order by x.exec_date, x.created_at, x.id for update loop
    if v_keep_sum + a.amount <= v_cap then
      keep := keep || a.id; v_keep_sum := v_keep_sum + a.amount;
    else
      carry := carry || a.id;
    end if;
  end loop;

  -- 3. 이월 못 하는 건은 남기고, 여유 큰 건과 교체
  foreach cid in array carry loop
    select * into a from public.applications where id = cid;
    t := public.carry_target(a, v_pool);
    continue when (t->>'ok')::boolean;

    v_need := a.amount - (v_cap - v_keep_sum);   -- 이 건을 남기려면 비워야 하는 금액
    sel := null; sel_sum := 0;

    if v_need <= 0 then
      sel := '{}';
    else
      -- 3-1. 금액이 비슷한 1건 (필요 금액 이상 중 가장 작은 것, 같으면 실행일 늦은 것)
      select x.id into v_best
        from public.applications x
       where x.id = any(keep)
         and (public.carry_target(x, v_pool)->>'ok')::boolean
         and x.amount >= v_need
       order by x.amount - v_need, x.exec_date desc
       limit 1;
      if v_best is not null then
        sel := array[v_best];
      else
        -- 3-2. 여러 건 합산: 실행일 여유 큰 순으로 모은 뒤, 남는 금액이 줄도록 큰 건부터 빼 봄
        sel := '{}';
        for k in select x.* from public.applications x
                  where x.id = any(keep) and (public.carry_target(x, v_pool)->>'ok')::boolean
                  order by x.exec_date desc, x.created_at desc loop
          exit when sel_sum >= v_need;
          sel := sel || k.id; sel_sum := sel_sum + k.amount;
        end loop;
        if sel_sum < v_need then
          sel := null;
        else
          for k in select x.* from public.applications x where x.id = any(sel) order by x.amount desc loop
            if sel_sum - k.amount >= v_need then
              sel := array_remove(sel, k.id); sel_sum := sel_sum - k.amount;
            end if;
          end loop;
        end if;
      end if;
    end if;

    if sel is null then
      -- 교체할 건이 없음 → 남겨 두고 해소 불가로 보고
      keep := keep || a.id; v_keep_sum := v_keep_sum + a.amount;
      carry := array_remove(carry, a.id);
      unres_j := unres_j || jsonb_build_array(public.app_brief(a) || jsonb_build_object('why', t->>'why'));
    else
      keep := array_remove(keep, a.id) || a.id;
      carry := array_remove(carry, a.id);
      foreach v_best in array sel loop
        keep := array_remove(keep, v_best);
        carry := carry || v_best;
        select x.amount into sel_sum from public.applications x where x.id = v_best;
        v_keep_sum := v_keep_sum - sel_sum;
      end loop;
      v_keep_sum := v_keep_sum + a.amount;
      swaps_j := swaps_j || jsonb_build_array(jsonb_build_object(
        'stay', public.app_brief(a), 'why', t->>'why',
        'instead', (select jsonb_agg(public.app_brief(x) order by x.exec_date desc) from public.applications x where x.id = any(sel))));
    end if;
  end loop;

  -- 4. 이월 실행
  foreach cid in array carry loop
    select * into a from public.applications where id = cid for update;
    t := public.carry_target(a, v_pool);
    if not (t->>'ok')::boolean then
      unres_j := unres_j || jsonb_build_array(public.app_brief(a) || jsonb_build_object('why', t->>'why'));
      continue;
    end if;
    update public.applications
       set pool_id = t->>'pool', sign_date = (t->>'sign')::date, status = '확정',
           carried_at = now(), updated_at = now()
     where id = a.id;
    perform public.log_history(a.id, '이월(한도 조정)', a.status, '확정', me,
      format('%s · [%s] → [%s] · 자서 %s → %s', v_reason, v_pool.name, t->>'pool_name', a.sign_date, t->>'sign'));
    carried_j := carried_j || jsonb_build_array(public.app_brief(a) ||
      jsonb_build_object('to_pool', t->>'pool', 'to_pool_name', t->>'pool_name', 'to_sign', t->>'sign'));
    if not (t->>'pool') = any(targets) then targets := targets || (t->>'pool'); end if;
  end loop;

  select coalesce(jsonb_agg(public.app_brief(x) order by x.exec_date), '[]') into kept_j
    from public.applications x where x.id = any(keep);

  -- 5. 다음 기간이 넘치면 연쇄 이월
  for r in select p.id, p.amount from public.limit_pools p where p.id = any(targets) order by p.start_date loop
    if public.pool_used(r.id) > r.amount then
      casc_j := casc_j || jsonb_build_array(public.rebalance_pool(r.id, r.amount, false, v_reason || ' (연쇄 이월)', p_depth + 1));
    end if;
  end loop;

  return jsonb_build_object(
    'pool', p_pool, 'pool_name', v_pool.name, 'old_amount', v_pool.amount, 'new_amount', p_new_amount,
    'fixed', v_fixed, 'kept_sum', v_keep_sum,
    'over', greatest(v_fixed + v_keep_sum - p_new_amount, 0),
    'kept', kept_j, 'carried', carried_j, 'swaps', swaps_j, 'unresolved', unres_j, 'cascades', casc_j);
end $$;

revoke all on function public.rebalance_pool(text,bigint,boolean,text,int) from public, anon;
grant execute on function public.rebalance_pool(text,bigint,boolean,text,int) to authenticated;
revoke all on function public.can_carry(public.applications,date), public.carry_target(public.applications,public.limit_pools),
                       public.next_pool_for(public.applications,date) from public, anon, authenticated;
