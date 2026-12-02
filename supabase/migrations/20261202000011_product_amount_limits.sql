-- =====================================================================
-- 011 · 상품별 1건 신청 제한 금액 (기간별)
--  예) 국민은행 담보대출: 2026-12-05부터 1건 최대 3억원
--  · 신청하는 날짜(한국 시간) 기준으로 그날 적용 중인 제한을 씀
--  · 새 제한을 등록하면 이전 제한은 그 전날로 자동 종료
--  · 제한 금액을 비우고 등록하면 그날부터 '제한 없음'
--  · 제한 금액과 같은 금액까지는 신청 가능, 넘으면 거부
-- =====================================================================
create table if not exists public.product_amount_limits (
  id              bigint generated always as identity primary key,
  product_id      bigint not null references public.products(id) on delete cascade,
  max_amount      bigint check (max_amount is null or max_amount > 0),   -- null = 제한 없음
  effective_from  date not null,
  effective_to    date,
  memo            text,
  created_by      uuid references public.members(id),
  created_at      timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);
create index if not exists product_amount_limits_idx on public.product_amount_limits (product_id, effective_from desc);

alter table public.product_amount_limits enable row level security;
drop policy if exists read_all on public.product_amount_limits;
create policy read_all on public.product_amount_limits for select to authenticated using (public.my_role() is not null);
grant select on public.product_amount_limits to authenticated;

-- 변경 기록 대상에 포함
drop trigger if exists trg_audit on public.product_amount_limits;
create trigger trg_audit after insert or update or delete on public.product_amount_limits
  for each row execute function public.audit_trigger();

-- 특정 날짜에 적용되는 제한 금액 (없으면 null)
create or replace function public.product_amount_cap(p_product bigint, p_on date) returns bigint
language sql stable security definer set search_path = public as $$
  select l.max_amount from public.product_amount_limits l
   where l.product_id = p_product and l.effective_from <= p_on
     and (l.effective_to is null or l.effective_to >= p_on)
   order by l.effective_from desc, l.id desc
   limit 1
$$;

-- 제한 등록 (센터장): 같은 상품의 이전 제한은 시작일 전날로 종료
create or replace function public.set_product_limit(
  p_product bigint, p_amount bigint, p_from date, p_memo text default null
) returns public.product_amount_limits
language plpgsql security definer set search_path = public as $$
declare me public.members; v public.product_amount_limits;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 등록할 수 있습니다.'; end if;
  if p_from is null then raise exception '적용 시작일을 입력해 주세요.'; end if;
  if not exists (select 1 from public.products where id = p_product) then raise exception '상품이 없습니다.'; end if;

  -- 같은 시작일 기록이 있으면 대체
  delete from public.product_amount_limits where product_id = p_product and effective_from = p_from;
  -- 이전 제한 닫기
  update public.product_amount_limits
     set effective_to = p_from - 1
   where product_id = p_product and effective_from < p_from
     and (effective_to is null or effective_to >= p_from);
  -- 이후에 이미 잡혀 있는 제한이 있으면 그 전날까지만
  insert into public.product_amount_limits (product_id, max_amount, effective_from, effective_to, memo, created_by)
  values (p_product, p_amount, p_from,
          (select min(effective_from) - 1 from public.product_amount_limits
            where product_id = p_product and effective_from > p_from),
          nullif(btrim(coalesce(p_memo, '')), ''), me.id)
  returning * into v;
  return v;
end $$;

-- 제한 삭제 (센터장, 아직 시작 전인 것만)
create or replace function public.delete_product_limit(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare me public.members; v public.product_amount_limits;
begin
  select * into me from public.current_member();
  if me.role is distinct from 'admin' then raise exception '센터장만 삭제할 수 있습니다.'; end if;
  select * into v from public.product_amount_limits where id = p_id;
  if v.effective_from <= (now() at time zone 'Asia/Seoul')::date then
    raise exception '이미 적용이 시작된 제한은 삭제할 수 없습니다. 새 제한을 등록해 바꿔 주세요.';
  end if;
  delete from public.product_amount_limits where id = p_id;
  -- 바로 앞 제한을 다시 이어 붙임
  update public.product_amount_limits
     set effective_to = (select min(effective_from) - 1 from public.product_amount_limits
                          where product_id = v.product_id and effective_from > v.effective_from)
   where product_id = v.product_id and effective_to = v.effective_from - 1;
end $$;

grant execute on function public.product_amount_cap(bigint,date), public.set_product_limit(bigint,bigint,date,text),
                         public.delete_product_limit(bigint) to authenticated;
revoke all on function public.set_product_limit(bigint,bigint,date,text), public.delete_product_limit(bigint) from anon;

-- 신청 함수: 제한 금액 검사 추가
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
  v_cap  bigint;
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

  -- 상품별 1건 신청 제한 금액 (신청일 기준)
  v_cap := public.product_amount_cap(p_product_id, (now() at time zone 'Asia/Seoul')::date);
  if v_cap is not null and p_amount > v_cap then
    raise exception '[%] 1건 신청 금액은 최대 %원입니다. (%부터 적용)',
      (select name from public.products where id = p_product_id),
      to_char(v_cap, 'FM999,999,999,999,999'),
      (select to_char(l.effective_from, 'YYYY-MM-DD') from public.product_amount_limits l
        where l.product_id = p_product_id and l.effective_from <= (now() at time zone 'Asia/Seoul')::date
        order by l.effective_from desc, l.id desc limit 1);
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

