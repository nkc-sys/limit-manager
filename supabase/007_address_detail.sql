-- =====================================================================
-- 007 · 물건지 상세주소(동·호수) 입력
--  팀장 의견을 들은 뒤 유지 여부 결정 예정 — 빼려면 화면에서 칸을 숨기고
--  apply_limit의 상세주소 필수 검사만 지우면 됩니다.
-- =====================================================================
alter table public.applications add column if not exists addr_detail text;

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

