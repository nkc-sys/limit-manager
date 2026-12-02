-- =====================================================================
-- 005 · 자동 확정 + 자서·실행 보고 + 일정 변경 + 자동/자진 반납 + 물건지 주소
--
-- 상태 흐름
--   확정 ─(자서완료)→ 자서완료 ─(실행)→ 실행
--    │  └ 자서 예정일 당일 24시까지 보고 없음 → 확인필요
--    │       └ 다음 날 12시까지도 없음 → 자동반납 (+위반 기록)
--    └ 상담사가 반납 → 반납
--   · 일정 변경: 확정 상태는 당일 24시까지, 확인필요 상태는 다음 날 12시까지(지연 기록)
--     상담사는 한 건당 2회까지, 3회째부터는 센터장만
--   · 실행은 자동 반납하지 않음 (화면에서 '실행 미보고'로 표시)
--   · 센터장 승인 단계 없음
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 상태 재정의 (테스트 데이터 정리 포함)
-- ---------------------------------------------------------------------
alter table public.applications drop constraint if exists applications_status_check;
update public.applications set status = '확정'   where status in ('신청','승인');
update public.applications set status = '반납'   where status in ('반려','취소');
update public.applications set status = '자동반납' where status = '기한만료';
alter table public.applications alter column status set default '확정';
alter table public.applications add constraint applications_status_check
  check (status in ('확정','확인필요','자서완료','실행','반납','자동반납'));

create or replace function public.is_holding(s text) returns boolean
language sql immutable as $$ select s in ('확정','확인필요','자서완료','실행') $$;

alter table public.applications
  add column if not exists reschedule_count int not null default 0,
  add column if not exists signed_at   timestamptz,
  add column if not exists executed_at timestamptz,
  add column if not exists returned_at timestamptz;

-- ---------------------------------------------------------------------
-- 2. 물건지 주소 (카카오 우편번호 검색 결과를 정규화해 저장)
--    실적 가중치는 법정동 코드(bcode)로 국토부 실거래 자료와 연결
-- ---------------------------------------------------------------------
alter table public.applications
  add column if not exists addr_road      text,     -- 도로명주소
  add column if not exists addr_jibun     text,     -- 지번주소
  add column if not exists addr_sido      text,     -- 시·도
  add column if not exists addr_sigungu   text,     -- 시·군·구
  add column if not exists addr_sigungu_code text,  -- 시군구 코드 5자리 (실거래 LAWD_CD)
  add column if not exists addr_bname     text,     -- 법정동·리
  add column if not exists addr_bcode     text,     -- 법정동 코드 10자리
  add column if not exists addr_building  text,     -- 건물명(단지명)
  add column if not exists addr_apartment boolean,  -- 공동주택 여부
  add column if not exists addr_zonecode  text,     -- 우편번호
  add column if not exists addr_building_code text; -- 건물관리번호 (같은 단지 묶기)

alter table public.applications drop constraint if exists applications_bcode_chk;
alter table public.applications add constraint applications_bcode_chk
  check (addr_bcode is null or addr_bcode ~ '^\d{10}$');
create index if not exists applications_bcode_idx on public.applications (addr_bcode);

-- ---------------------------------------------------------------------
-- 3. 위반 기록 (제재 단계는 추후 결정 — 지금은 기록만)
-- ---------------------------------------------------------------------
create table if not exists public.violations (
  id              bigint generated always as identity primary key,
  member_id       uuid not null references public.members(id),
  application_id  bigint references public.applications(id) on delete set null,
  kind            text not null,            -- 자동반납 / 지연보고
  memo            text,
  excused         boolean not null default false,  -- 센터장이 위반에서 제외
  excused_by      uuid references public.members(id),
  excuse_reason   text,
  created_at      timestamptz not null default now()
);
create index if not exists violations_member_idx on public.violations (member_id, created_at);
alter table public.violations enable row level security;
create policy read_scope on public.violations for select to authenticated using (
  public.my_role() in ('admin','viewer') or member_id = public.my_member_id()
  or (public.my_role() = 'leader' and exists (
        select 1 from public.members m where m.id = member_id and m.team_id = public.my_team_id()))
);
grant select on public.violations to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ---------------------------------------------------------------------
-- 4. 마감 시각 (한국 시간)
-- ---------------------------------------------------------------------
create or replace function public.sign_deadline(p_sign date) returns timestamptz
language sql immutable as $$ select ((p_sign + 1)::timestamp at time zone 'Asia/Seoul') $$;

create or replace function public.sign_grace_end(p_sign date) returns timestamptz
language sql immutable as $$ select ((p_sign + 1)::timestamp + interval '12 hours') at time zone 'Asia/Seoul' $$;

-- ---------------------------------------------------------------------
-- 5. 배치 검사 (신청·일정변경 공용)
--    한도풀 자격 · 상품 · 자서 기간 · 풀 기간 · 잔여 · 개인 상한
--    p_exclude_app: 일정 변경 때 자기 자신의 점유액은 빼고 계산
-- ---------------------------------------------------------------------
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
begin
  if p_exec < p_sign then raise exception '실행 예정일이 자서 예정일보다 빠릅니다.'; end if;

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

-- 이력 기록
create or replace function public.log_history(
  p_app bigint, p_action text, p_from text, p_to text, p_actor public.members, p_reason text default null
) returns void language sql security definer set search_path = public as $$
  insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, reason)
  values (p_app, p_action, p_from, p_to, p_actor.id, coalesce(p_actor.name, '시스템'), p_reason)
$$;
revoke all on function public.log_history(bigint,text,text,text,public.members,text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. 신청 = 즉시 확정 (물건지 주소 필수)
-- ---------------------------------------------------------------------
drop function if exists public.apply_limit(text,bigint,text,bigint,date,date);
drop function if exists public.change_application_status(bigint,text,text);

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
  if not exists (select 1 from public.products where id = p_product_id and active) then
    raise exception '상품을 확인해 주세요.';
  end if;

  v_loan := public.check_placement(me, p_pool, p_product_id, p_amount, p_sign_date, p_exec_date);
  select name into v_team from public.teams where id = me.team_id;

  insert into public.applications (
    app_no, member_id, member_code, member_name, team_id, team_name,
    pool_id, product_id, loan_type, customer_name, amount, sign_date, exec_date, status,
    addr_road, addr_jibun, addr_sido, addr_sigungu, addr_sigungu_code, addr_bname, addr_bcode,
    addr_building, addr_apartment, addr_zonecode, addr_building_code)
  values (
    public.next_app_no(extract(year from p_exec_date)::int),
    me.id, me.member_code, me.name, me.team_id, v_team,
    p_pool, p_product_id, v_loan, btrim(p_customer_name), p_amount, p_sign_date, p_exec_date, '확정',
    nullif(a->>'roadAddress',''), nullif(a->>'jibunAddress',''), nullif(a->>'sido',''),
    nullif(a->>'sigungu',''), left(a->>'bcode', 5), nullif(a->>'bname',''), a->>'bcode',
    nullif(a->>'buildingName',''), (a->>'apartment') = 'Y', nullif(a->>'zonecode',''),
    nullif(a->>'buildingCode',''))
  returning * into v_app;

  perform public.log_history(v_app.id, '신청(확정)', null, '확정', me);
  return v_app;
end $$;

-- ---------------------------------------------------------------------
-- 7. 보고·반납
-- ---------------------------------------------------------------------
create or replace function public.report_application(p_app_id bigint, p_action text, p_reason text default null)
returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me    public.members;
  v     public.applications;
  v_to  text;
  v_act text := p_action;
begin
  select * into me from public.current_member();
  if me.id is null then raise exception '등록된 상담사 계정이 아닙니다.'; end if;
  select * into v from public.applications where id = p_app_id for update;
  if not found then raise exception '신청 건이 없습니다.'; end if;
  if me.role <> 'admin' and v.member_id <> me.id then raise exception '본인 신청만 처리할 수 있습니다.'; end if;

  if p_action = '자서완료' then
    if v.status not in ('확정','확인필요') then raise exception '현재 상태(%)에서는 자서 완료를 보고할 수 없습니다.', v.status; end if;
    if v.status = '확인필요' then
      v_act := '자서완료(지연 보고)';
      insert into public.violations (member_id, application_id, kind, memo)
      values (v.member_id, v.id, '지연보고', '자서 예정일 당일 24시 이후 보고');
    end if;
    v_to := '자서완료';
    update public.applications set status = v_to, signed_at = now(), updated_at = now() where id = v.id returning * into v;
  elsif p_action = '실행' then
    if v.status <> '자서완료' then raise exception '자서 완료 후에 실행을 보고할 수 있습니다.'; end if;
    v_to := '실행';
    update public.applications set status = v_to, executed_at = now(), updated_at = now() where id = v.id returning * into v;
  elsif p_action = '반납' then
    if v.status not in ('확정','확인필요','자서완료') then raise exception '현재 상태(%)에서는 반납할 수 없습니다.', v.status; end if;
    v_to := '반납';
    update public.applications set status = v_to, returned_at = now(), updated_at = now() where id = v.id returning * into v;
  else
    raise exception '알 수 없는 처리입니다: %', p_action;
  end if;

  perform public.log_history(v.id, v_act, null, v_to, me, p_reason);
  return v;
end $$;

-- 센터장: 실행 건 되돌리기 등 예외 처리용 (반납 상태를 확정으로 복구)
create or replace function public.admin_restore(p_app_id bigint, p_reason text)
returns public.applications
language plpgsql security definer set search_path = public as $$
declare me public.members; v public.applications; m public.members;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 할 수 있습니다.'; end if;
  if p_reason is null or btrim(p_reason) = '' then raise exception '사유를 입력해 주세요.'; end if;
  select * into v from public.applications where id = p_app_id for update;
  if v.status not in ('반납','자동반납') then raise exception '반납된 건만 복구할 수 있습니다.'; end if;
  select * into m from public.members where id = v.member_id;
  perform public.check_placement(m, v.pool_id, v.product_id, v.amount, v.sign_date, v.exec_date, v.id);
  update public.applications set status = '확정', returned_at = null, updated_at = now() where id = v.id returning * into v;
  perform public.log_history(v.id, '복구(센터장)', null, '확정', me, p_reason);
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 8. 일정 변경 — 한도는 놓지 않고 날짜(필요하면 한도풀)만 바꿈
-- ---------------------------------------------------------------------
create or replace function public.reschedule_application(
  p_app_id bigint, p_sign date, p_exec date, p_reason text, p_new_pool text default null
) returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me     public.members;
  owner  public.members;
  v      public.applications;
  v_pool text;
  v_late boolean;
  v_msg  text;
begin
  select * into me from public.current_member();
  if me.id is null then raise exception '등록된 상담사 계정이 아닙니다.'; end if;
  if p_reason is null or btrim(p_reason) = '' then raise exception '변경 사유를 선택해 주세요.'; end if;

  select * into v from public.applications where id = p_app_id for update;
  if not found then raise exception '신청 건이 없습니다.'; end if;
  if me.role <> 'admin' and v.member_id <> me.id then raise exception '본인 신청만 변경할 수 있습니다.'; end if;
  if v.status not in ('확정','확인필요') then
    raise exception '자서 전(확정·확인필요) 상태에서만 일정을 바꿀 수 있습니다.';
  end if;
  if me.role <> 'admin' and v.reschedule_count >= 2 then
    raise exception '일정 변경은 2회까지 직접 할 수 있습니다. 센터장에게 요청해 주세요.';
  end if;
  if me.role <> 'admin' and p_sign < (now() at time zone 'Asia/Seoul')::date then
    raise exception '자서 예정일을 오늘 이전으로 바꿀 수 없습니다.';
  end if;

  v_late := v.status = '확인필요';
  v_pool := coalesce(p_new_pool, v.pool_id);
  select * into owner from public.members where id = v.member_id;
  perform public.check_placement(owner, v_pool, v.product_id, v.amount, p_sign, p_exec, v.id);

  v_msg := format('자서 %s → %s, 실행 %s → %s', v.sign_date, p_sign, v.exec_date, p_exec)
        || case when v_pool <> v.pool_id then format(', 한도 %s → %s', v.pool_id, v_pool) else '' end;

  update public.applications
     set sign_date = p_sign, exec_date = p_exec, pool_id = v_pool, status = '확정',
         reschedule_count = reschedule_count + 1, updated_at = now()
   where id = v.id returning * into v;

  if v_late then
    insert into public.violations (member_id, application_id, kind, memo)
    values (v.member_id, v.id, '지연보고', '자서 예정일 당일 24시 이후 일정 변경');
  end if;
  perform public.log_history(v.id, case when v_late then '일정변경(지연)' else '일정변경' end,
                             null, '확정', me, btrim(p_reason) || ' · ' || v_msg);
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 9. 마감 처리 (예약 작업이 10분마다 실행)
-- ---------------------------------------------------------------------
create or replace function public.process_deadlines() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sys  public.members;   -- 비어 있는 행 = '시스템'
  r    record;
  n1   int := 0;
  n2   int := 0;
begin
  -- 자서 예정일 24시 경과 → 확인필요
  for r in select id from public.applications
            where status = '확정' and now() >= public.sign_deadline(sign_date) for update skip locked loop
    update public.applications set status = '확인필요', updated_at = now() where id = r.id;
    perform public.log_history(r.id, '확인필요(자서 미보고)', '확정', '확인필요', sys);
    n1 := n1 + 1;
  end loop;

  -- 다음 날 12시 경과 → 자동반납 + 위반
  for r in select id, member_id from public.applications
            where status = '확인필요' and now() >= public.sign_grace_end(sign_date) for update skip locked loop
    update public.applications set status = '자동반납', returned_at = now(), updated_at = now() where id = r.id;
    insert into public.violations (member_id, application_id, kind, memo)
    values (r.member_id, r.id, '자동반납', '자서 미보고로 다음 날 12시 자동 반납');
    perform public.log_history(r.id, '자동반납', '확인필요', '자동반납', sys);
    n2 := n2 + 1;
  end loop;

  return jsonb_build_object('확인필요', n1, '자동반납', n2);
end $$;
revoke all on function public.process_deadlines() from public, anon, authenticated;

-- 위반 제외 (센터장)
create or replace function public.excuse_violation(p_id bigint, p_reason text) returns public.violations
language plpgsql security definer set search_path = public as $$
declare me public.members; v public.violations;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 할 수 있습니다.'; end if;
  update public.violations set excused = true, excused_by = me.id, excuse_reason = p_reason
   where id = p_id returning * into v;
  return v;
end $$;

-- 실행 보고 기한: 실행 예정일 다음 영업일까지 (화면 표시용)
create or replace function public.next_business_day(d date) returns date
language plpgsql stable as $$
declare x date := d + 1;
begin
  while not public.is_business_day(x) loop x := x + 1; end loop;
  return x;
end $$;

-- ---------------------------------------------------------------------
-- 10. 실행 권한
-- ---------------------------------------------------------------------
grant execute on function public.apply_limit(text,bigint,text,bigint,date,date,jsonb) to authenticated;
grant execute on function public.report_application(bigint,text,text) to authenticated;
grant execute on function public.admin_restore(bigint,text) to authenticated;
grant execute on function public.reschedule_application(bigint,date,date,text,text) to authenticated;
grant execute on function public.excuse_violation(bigint,text) to authenticated;
grant execute on function public.sign_deadline(date), public.sign_grace_end(date),
                         public.next_business_day(date) to authenticated;
revoke all on function public.apply_limit(text,bigint,text,bigint,date,date,jsonb) from anon;
