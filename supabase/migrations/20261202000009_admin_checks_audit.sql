-- =====================================================================
-- 009 · 센터장 권한 견제
--  1) 모든 변경 자동 기록 (누가·언제·무엇을·전→후)
--     · 앱 화면이 아니라 데이터베이스가 직접 기록 → SQL로 고쳐도 남음
--     · 기록은 수정·삭제 불가, 앞 기록과 이어지는 해시로 위변조 감지
--  2) 센터장 본인 신청에는 예외 처리 금지 (복구·위반 제외·일정 변경 2회 초과)
--  4) 한도 변경·그룹 대상자 변경·센터장 예외 처리를 모든 상담사에게 공개
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 변경 기록
-- ---------------------------------------------------------------------
create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  table_name  text not null,
  row_key     text,
  action      text not null,           -- INSERT / UPDATE / DELETE
  actor_id    uuid,                    -- 앱 로그인 사용자
  actor_name  text,                    -- 사용자 이름 또는 '시스템(…)', '직접 SQL(…)'
  old_data    jsonb,
  new_data    jsonb,
  changed_at  timestamptz not null,
  prev_hash   text,
  hash        text not null
);
create index if not exists audit_log_table_idx on public.audit_log (table_name, changed_at desc);

create or replace function public.audit_hash(
  p_prev text, p_table text, p_key text, p_action text, p_old jsonb, p_new jsonb, p_at timestamptz, p_actor text
) returns text language sql immutable as $$
  select encode(sha256(convert_to(
    coalesce(p_prev, '') || '|' || p_table || '|' || coalesce(p_key, '') || '|' || p_action || '|' ||
    coalesce(p_old::text, '') || '|' || coalesce(p_new::text, '') || '|' ||
    extract(epoch from p_at)::text || '|' || coalesce(p_actor, ''), 'UTF8')), 'hex')
$$;

create or replace function public.audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_old   jsonb;
  v_new   jsonb;
  v_key   text;
  v_id    uuid;
  v_name  text;
  v_prev  text;
  v_at    timestamptz := clock_timestamp();
  v_row   jsonb;
begin
  if tg_op in ('UPDATE','DELETE') then v_old := to_jsonb(old); end if;
  if tg_op in ('INSERT','UPDATE') then v_new := to_jsonb(new); end if;
  if tg_op = 'UPDATE' and v_old = v_new then return null; end if;

  v_row := coalesce(v_new, v_old);
  v_key := coalesce(v_row->>'id', v_row->>'day', v_row->>'key',
                    concat_ws('/', v_row->>'pool_id', v_row->>'member_id'));

  -- 누가 바꿨는지
  select m.id, m.name into v_id, v_name from public.members m where m.auth_user_id = auth.uid();
  if v_name is null then
    v_name := coalesce(nullif(current_setting('app.actor', true), ''),
                       '직접 SQL(' || session_user || ')');
  end if;

  perform pg_advisory_xact_lock(hashtext('audit_chain'));
  select hash into v_prev from public.audit_log order by id desc limit 1;

  insert into public.audit_log (table_name, row_key, action, actor_id, actor_name,
                                old_data, new_data, changed_at, prev_hash, hash)
  values (tg_table_name, v_key, tg_op, v_id, v_name, v_old, v_new, v_at, v_prev,
          public.audit_hash(v_prev, tg_table_name, v_key, tg_op, v_old, v_new, v_at, v_name));
  return null;
end $$;

-- 기록은 고치거나 지울 수 없음
create or replace function public.audit_log_block() returns trigger
language plpgsql as $$
begin
  raise exception '변경 기록은 수정하거나 삭제할 수 없습니다.';
end $$;
drop trigger if exists trg_audit_log_block on public.audit_log;
create trigger trg_audit_log_block before update or delete on public.audit_log
  for each row execute function public.audit_log_block();
drop trigger if exists trg_audit_log_block_truncate on public.audit_log;
create trigger trg_audit_log_block_truncate before truncate on public.audit_log
  for each statement execute function public.audit_log_block();

-- 기록 대상 테이블
do $$
declare t text;
begin
  foreach t in array array['teams','members','products','policy_settings','limit_pools',
                           'limit_group_members','applications','holidays','violations'] loop
    execute format('drop trigger if exists trg_audit on public.%I', t);
    execute format('create trigger trg_audit after insert or update or delete on public.%I
                    for each row execute function public.audit_trigger()', t);
  end loop;
end $$;

-- 조회: 센터장·조회(감사) 권한만
alter table public.audit_log enable row level security;
drop policy if exists read_audit on public.audit_log;
create policy read_audit on public.audit_log for select to authenticated
  using (public.my_role() in ('admin','viewer'));
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;

-- 위변조 검사: 해시를 처음부터 다시 계산해 이어지는지 확인
create or replace function public.verify_audit_chain() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r record; v_prev text; n int := 0;
begin
  if public.my_role() not in ('admin','viewer') and auth.uid() is not null then
    raise exception '조회 권한이 없습니다.';
  end if;
  for r in select * from public.audit_log order by id loop
    if r.prev_hash is distinct from v_prev
       or r.hash <> public.audit_hash(r.prev_hash, r.table_name, r.row_key, r.action,
                                      r.old_data, r.new_data, r.changed_at, r.actor_name) then
      return jsonb_build_object('ok', false, 'count', n, 'broken_id', r.id);
    end if;
    v_prev := r.hash; n := n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'count', n);
end $$;

-- ---------------------------------------------------------------------
-- 2. 센터장 본인 신청 예외 처리 금지
-- ---------------------------------------------------------------------
create or replace function public.admin_restore(p_app_id bigint, p_reason text)
returns public.applications
language plpgsql security definer set search_path = public as $$
declare me public.members; v public.applications; m public.members;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 할 수 있습니다.'; end if;
  if p_reason is null or btrim(p_reason) = '' then raise exception '사유를 입력해 주세요.'; end if;
  select * into v from public.applications where id = p_app_id for update;
  if v.member_id = me.id then raise exception '본인 신청은 직접 복구할 수 없습니다. 대표(또는 지정된 관리자)에게 요청해 주세요.'; end if;
  if v.status not in ('반납','자동반납') then raise exception '반납된 건만 복구할 수 있습니다.'; end if;
  select * into m from public.members where id = v.member_id;
  perform public.check_placement(m, v.pool_id, v.product_id, v.amount, v.sign_date, v.exec_date, v.id);
  update public.applications set status = '확정', returned_at = null, updated_at = now() where id = v.id returning * into v;
  perform public.log_history(v.id, '복구(센터장)', null, '확정', me, p_reason);
  return v;
end $$;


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
  -- 센터장도 본인 신청은 상담사와 같은 규칙
  if (me.role <> 'admin' or v.member_id = me.id) and v.reschedule_count >= 2 then
    raise exception '일정 변경은 2회까지 직접 할 수 있습니다. 센터장에게 요청해 주세요.';
  end if;
  if (me.role <> 'admin' or v.member_id = me.id) and p_sign < (now() at time zone 'Asia/Seoul')::date then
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


create or replace function public.excuse_violation(p_id bigint, p_reason text) returns public.violations
language plpgsql security definer set search_path = public as $$
declare me public.members; v public.violations;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 할 수 있습니다.'; end if;
  if exists (select 1 from public.violations where id = p_id and member_id = me.id) then
    raise exception '본인 위반은 직접 제외할 수 없습니다.';
  end if;
  update public.violations set excused = true, excused_by = me.id, excuse_reason = p_reason
   where id = p_id returning * into v;
  return v;
end $$;


create or replace function public.process_deadlines() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sys  public.members;   -- 비어 있는 행 = '시스템'
  r    record;
  n1   int := 0;
  n2   int := 0;
begin
  perform set_config('app.actor', '시스템(마감 처리)', true);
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

-- ---------------------------------------------------------------------
-- 4. 상담사 공개용 변경 기록 (고객 정보 없이)
-- ---------------------------------------------------------------------
create or replace function public.public_change_log(p_limit int default 200)
returns table (changed_at timestamptz, category text, title text, detail text, actor_name text)
language sql stable security definer set search_path = public as $$
  select * from (
    -- 한도풀 등록·종료·금액 변경
    select a.changed_at, '한도'::text,
           coalesce(a.new_data->>'name', a.old_data->>'name'),
           case
             when a.action = 'INSERT' then format('[%s] 등록 %s원 · %s ~ %s', a.new_data->>'level',
                    to_char((a.new_data->>'amount')::bigint, 'FM999,999,999,999,999'),
                    a.new_data->>'start_date', a.new_data->>'end_date')
             when a.action = 'DELETE' then '삭제'
             when (a.old_data->>'amount') is distinct from (a.new_data->>'amount') then format('금액 %s원 → %s원',
                    to_char((a.old_data->>'amount')::bigint, 'FM999,999,999,999,999'),
                    to_char((a.new_data->>'amount')::bigint, 'FM999,999,999,999,999'))
             when (a.old_data->>'closed_at') is distinct from (a.new_data->>'closed_at') then
                    '조기 종료 ' || coalesce(a.new_data->>'closed_at', '해제')
             else '정보 수정'
           end,
           coalesce(a.actor_name, '시스템')
      from public.audit_log a
     where a.table_name = 'limit_pools'
    union all
    -- 그룹 대상자 추가·제외
    select a.changed_at, '그룹 대상자'::text,
           (select p.name from public.limit_pools p where p.id = coalesce(a.new_data, a.old_data)->>'pool_id'),
           case when a.action = 'INSERT' then '추가: ' else '제외: ' end ||
           coalesce((select m.name from public.members m where m.id::text = coalesce(a.new_data, a.old_data)->>'member_id'), '-'),
           coalesce(a.actor_name, '시스템')
      from public.audit_log a
     where a.table_name = 'limit_group_members' and a.action in ('INSERT','DELETE')
    union all
    -- 센터장이 다른 상담사 신청에 한 처리 (복구·반납·일정 변경 등)
    select h.created_at, '센터장 처리'::text,
           a.app_no || ' · ' || a.member_name,
           h.action || coalesce(' · ' || h.reason, ''),
           h.actor_name
      from public.application_history h
      join public.applications a on a.id = h.application_id
      join public.members m on m.id = h.actor_id
     where m.role = 'admin' and h.actor_id <> a.member_id
    union all
    -- 위반 제외
    select a.changed_at, '위반 제외'::text,
           coalesce((select m.name from public.members m where m.id::text = a.new_data->>'member_id'), '-'),
           coalesce(a.new_data->>'kind', '') || coalesce(' · ' || (a.new_data->>'excuse_reason'), ''),
           coalesce(a.actor_name, '시스템')
      from public.audit_log a
     where a.table_name = 'violations' and a.action = 'UPDATE'
       and (a.old_data->>'excused') = 'false' and (a.new_data->>'excused') = 'true'
  ) x
  where public.my_role() is not null
  order by changed_at desc
  limit p_limit
$$;

grant execute on function public.public_change_log(int) to authenticated;
grant execute on function public.verify_audit_chain() to authenticated;
revoke all on function public.public_change_log(int), public.verify_audit_chain() from anon;
revoke all on function public.audit_trigger(), public.audit_log_block() from public, anon, authenticated;
revoke all on function public.process_deadlines() from public, anon, authenticated;
