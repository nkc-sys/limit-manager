-- =====================================================================
-- 012 · 1건 제한 금액은 '자서 예정일' 기준
--  은행의 건당 제한은 은행 접수(자서) 시점부터 적용되므로
--  앱 등록일이 아니라 자서 예정일로 판단합니다.
--  · 신청, 일정 변경(자서일이 규제 시행일 이후로 밀릴 때), 반납 건 복구 모두 같은 검사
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
    if p_exec < r.start_date or p_exec > least(r.end_date, coalesce(r.closed_at - 1, r.end_date)) then
      raise exception '실행 예정일이 [%] 기간을 벗어납니다.', r.name;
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

-- 신청 함수: 등록일 기준 검사 제거 (check_placement에서 자서일 기준으로 검사)
create or replace function public.apply_limit(
  p_pool text, p_product_id bigint, p_customer_name text, p_amount bigint,
  p_sign_date date, p_exec_date date, p_address jsonb
) returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me     public.members;
  v_loan text;
  v_team text;
  v_app  public.applications;
  a      jsonb := coalesce(p_address, '{}'::jsonb);
begin
  select * into me from public.current_member();
  if me.id is null then raise exception '등록된 상담사 계정이 아닙니다.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception '신청 금액을 확인해 주세요.'; end if;
  if p_customer_name is null or btrim(p_customer_name) = '' then raise exception '고객명을 입력해 주세요.'; end if;
  if coalesce(a->>'bcode', '') !~ '^\d{10}$' then
    raise exception '물건지 주소를 주소 검색으로 선택해 주세요.';
  end if;
  if coalesce(btrim(a->>'detail'), '') = '' then
    raise exception '물건지 상세주소(동·호수)를 입력해 주세요.';
  end if;
  if not exists (select 1 from public.products where id = p_product_id and active) then
    raise exception '상품을 확인해 주세요.';
  end if;

  v_loan := public.check_placement(me, p_pool, p_product_id, p_amount, p_sign_date, p_exec_date);
  select name into v_team from public.teams where id = me.team_id;

  insert into public.applications (
    app_no, member_id, member_code, member_name, team_id, team_name,
    pool_id, product_id, loan_type, customer_name, amount, sign_date, exec_date, status,
    addr_road, addr_jibun, addr_sido, addr_sigungu, addr_sigungu_code, addr_bname, addr_bcode,
    addr_building, addr_apartment, addr_zonecode, addr_building_code, addr_detail)
  values (
    public.next_app_no(extract(year from p_exec_date)::int),
    me.id, me.member_code, me.name, me.team_id, v_team,
    p_pool, p_product_id, v_loan, btrim(p_customer_name), p_amount, p_sign_date, p_exec_date, '확정',
    nullif(a->>'roadAddress',''), nullif(a->>'jibunAddress',''), nullif(a->>'sido',''),
    nullif(a->>'sigungu',''), left(a->>'bcode', 5), nullif(a->>'bname',''), a->>'bcode',
    nullif(a->>'buildingName',''), (a->>'apartment') = 'Y', nullif(a->>'zonecode',''),
    nullif(a->>'buildingCode',''), btrim(a->>'detail'))
  returning * into v_app;

  perform public.log_history(v_app.id, '신청(확정)', null, '확정', me);
  return v_app;
end $$;

