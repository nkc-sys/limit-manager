-- =====================================================================
-- 법인 한도관리 (limit-manager) · 1차 스키마
-- Supabase SQL Editor에 전체를 붙여넣고 Run 하세요. (한 번만 실행)
--
-- 원칙
--  · 모든 금액은 원 단위 정수(bigint)로 저장
--  · 신청하는 순간 한도를 점유(가점유), 반려·취소·기한만료 시 반환
--  · 승인·반려는 센터장(admin)만 가능
--  · 잔여 한도 = 풀 금액 − 점유 중인 신청 합계 (직접 빼지 않는 장부 방식)
--  · 하위 풀에 신청하면 상위 풀(팀·법인)의 잔여도 함께 확인
--  · 한도풀은 수정하지 않고 종료일로 닫은 뒤 새 풀을 추가
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 기준 정보
-- ---------------------------------------------------------------------
create table public.teams (
  id          bigint generated always as identity primary key,
  name        text not null unique,
  leader_id   uuid,                       -- members.id (아래에서 FK 추가)
  created_at  timestamptz not null default now()
);

create table public.members (
  id            uuid primary key default gen_random_uuid(),
  member_code   text not null unique,     -- 상담사 아이디
  name          text not null,
  team_id       bigint references public.teams(id),
  join_date     date,
  status        text not null default '재직' check (status in ('재직','휴직','퇴사')),
  role          text not null default 'counselor'
                check (role in ('admin','leader','counselor','viewer')),
                -- admin=센터장(법인관리자) · leader=팀장 · counselor=상담사 · viewer=조회
  auth_user_id  uuid unique,              -- 로그인 계정 연결 (auth.users.id)
  created_at    timestamptz not null default now()
);

alter table public.teams
  add constraint teams_leader_fk foreign key (leader_id) references public.members(id);

create table public.products (
  id                bigint generated always as identity primary key,
  loan_type         text not null check (loan_type in ('담보','전세')),
  name              text not null,
  sign_window_days  int,                  -- 자서 가능 기간(일)
  active            boolean not null default true,
  unique (loan_type, name)
);

create table public.policy_settings (
  key         text primary key,
  value       jsonb not null,
  memo        text,
  updated_at  timestamptz not null default now()
);

insert into public.policy_settings (key, value, memo) values
  ('sign_deadline_time', '"18:00"', '자서 예정일 당일 마감 시각'),
  ('grace_hours',        '18',      '마감 후 자동 기한만료까지 유예 시간');

-- ---------------------------------------------------------------------
-- 2. 한도
-- ---------------------------------------------------------------------
create table public.limit_pools (
  id                  text primary key,   -- LM_2027_0001 / LM_T_ / LM_G_ / LM_P_
  parent_id           text references public.limit_pools(id),
  level               text not null check (level in ('법인','팀','그룹','개인')),
  loan_type           text not null check (loan_type in ('담보','전세','통합')),
  name                text not null,      -- 예: 2027년 1월 국민은행 법인한도
  team_id             bigint references public.teams(id),   -- 팀 풀일 때
  member_id           uuid references public.members(id),   -- 개인 풀일 때
  amount              bigint not null check (amount >= 0),  -- 원
  start_date          date not null,
  end_date            date not null,
  closed_at           date,               -- 은행 통보 등으로 조기 종료한 날
  allocation          text not null default '선착순'
                      check (allocation in ('선착순','균등','실적차등','혼합')),
  per_person_cap      bigint check (per_person_cap is null or per_person_cap > 0), -- 개인 상한(원)
  memo                text,
  created_by          uuid references public.members(id),
  created_at          timestamptz not null default now(),
  check (end_date >= start_date),
  check (level <> '법인' or parent_id is null),
  check (level =  '법인' or parent_id is not null),
  check (level <> '팀'   or team_id   is not null),
  check (level <> '개인' or member_id is not null)
);

create index on public.limit_pools (parent_id);

-- 그룹풀 명단 (배정 기간 동안 고정)
create table public.limit_group_members (
  pool_id    text not null references public.limit_pools(id) on delete cascade,
  member_id  uuid not null references public.members(id),
  primary key (pool_id, member_id)
);

-- ---------------------------------------------------------------------
-- 3. 신청 · 처리이력
-- ---------------------------------------------------------------------
create table public.applications (
  id             bigint generated always as identity primary key,
  app_no         text not null unique,    -- AP_2027_00001
  member_id      uuid not null references public.members(id),
  member_code    text not null,           -- 분석 편의를 위한 스냅샷
  member_name    text not null,
  team_id        bigint references public.teams(id),
  team_name      text,
  pool_id        text not null references public.limit_pools(id),
  product_id     bigint references public.products(id),
  loan_type      text not null check (loan_type in ('담보','전세')),
  customer_name  text not null,
  amount         bigint not null check (amount > 0),        -- 원
  sign_date      date not null,           -- 자서 예정일
  exec_date      date not null,           -- 실행 예정일
  status         text not null default '신청'
                 check (status in ('신청','승인','반려','취소','자서완료','실행','기한만료')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index on public.applications (pool_id, status);
create index on public.applications (member_id);

create table public.application_history (
  id              bigint generated always as identity primary key,
  application_id  bigint not null references public.applications(id) on delete cascade,
  action          text not null,          -- 신청/승인/반려/취소/자서완료/실행/기한만료/일정변경
  from_status     text,
  to_status       text,
  actor_id        uuid references public.members(id),
  actor_name      text,
  reason          text,
  created_at      timestamptz not null default now()
);

create index on public.application_history (application_id);

-- ---------------------------------------------------------------------
-- 4. 도우미 함수
-- ---------------------------------------------------------------------

-- 한도를 점유하는 상태
create or replace function public.is_holding(s text) returns boolean
language sql immutable as $$ select s in ('신청','승인','자서완료','실행') $$;

-- 로그인한 사람의 상담사 정보
create or replace function public.current_member() returns public.members
language sql stable security definer set search_path = public as $$
  select * from public.members where auth_user_id = auth.uid() and status <> '퇴사'
$$;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.members where auth_user_id = auth.uid() and status <> '퇴사'
$$;

create or replace function public.my_member_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.members where auth_user_id = auth.uid() and status <> '퇴사'
$$;

create or replace function public.my_team_id() returns bigint
language sql stable security definer set search_path = public as $$
  select team_id from public.members where auth_user_id = auth.uid() and status <> '퇴사'
$$;

-- 풀과 그 하위 풀 전체 id
create or replace function public.pool_subtree(p_pool text) returns setof text
language sql stable as $$
  with recursive t as (
    select id from public.limit_pools where id = p_pool
    union all
    select c.id from public.limit_pools c join t on c.parent_id = t.id
  ) select id from t
$$;

-- 풀과 그 상위 풀 전체 (자신 → 법인 순)
create or replace function public.pool_ancestors(p_pool text)
returns table (id text, depth int)
language sql stable as $$
  with recursive t as (
    select p.id, p.parent_id, 0 as depth from public.limit_pools p where p.id = p_pool
    union all
    select p.id, p.parent_id, t.depth + 1
      from public.limit_pools p join t on p.id = t.parent_id
  ) select id, depth from t
$$;

-- 풀 사용액(하위 풀 신청 포함)
create or replace function public.pool_used(p_pool text) returns bigint
language sql stable as $$
  select coalesce(sum(a.amount), 0)::bigint
    from public.applications a
   where a.pool_id in (select public.pool_subtree(p_pool))
     and public.is_holding(a.status)
$$;

-- 풀 잔여
create or replace function public.pool_remaining(p_pool text) returns bigint
language sql stable as $$
  select p.amount - public.pool_used(p.id) from public.limit_pools p where p.id = p_pool
$$;

-- 한도풀 번호 채번
create or replace function public.next_pool_id(p_level text, p_year int) returns text
language plpgsql as $$
declare
  v_prefix text := case p_level
    when '법인' then 'LM_' when '팀' then 'LM_T_'
    when '그룹' then 'LM_G_' when '개인' then 'LM_P_' end || p_year || '_';
  v_next int;
begin
  perform pg_advisory_xact_lock(hashtext('pool_id:' || v_prefix));
  select coalesce(max(substring(id from length(v_prefix) + 1)::int), 0) + 1
    into v_next
    from public.limit_pools
   where id like v_prefix || '%'
     and substring(id from length(v_prefix) + 1) ~ '^\d{4}$';
  return v_prefix || lpad(v_next::text, 4, '0');
end $$;

-- 신청 번호 채번
create or replace function public.next_app_no(p_year int) returns text
language plpgsql as $$
declare
  v_prefix text := 'AP_' || p_year || '_';
  v_next int;
begin
  perform pg_advisory_xact_lock(hashtext('app_no:' || v_prefix));
  select coalesce(max(substring(app_no from length(v_prefix) + 1)::int), 0) + 1
    into v_next from public.applications where app_no like v_prefix || '%';
  return v_prefix || lpad(v_next::text, 5, '0');
end $$;

-- ---------------------------------------------------------------------
-- 5. 업무 함수 (화면에서는 이 함수들만 호출)
-- ---------------------------------------------------------------------

-- 5-1. 한도풀 만들기 (센터장)
create or replace function public.create_limit_pool(
  p_level text, p_loan_type text, p_name text, p_amount bigint,
  p_start date, p_end date,
  p_parent text default null, p_team_id bigint default null, p_member_id uuid default null,
  p_allocation text default '선착순', p_per_person_cap bigint default null,
  p_memo text default null
) returns public.limit_pools
language plpgsql security definer set search_path = public as $$
declare
  v_row public.limit_pools;
  v_parent public.limit_pools;
  v_children_sum bigint;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception '한도풀은 센터장만 만들 수 있습니다.';
  end if;

  if p_parent is not null then
    select * into v_parent from public.limit_pools where id = p_parent for update;
    if not found then raise exception '상위 한도풀(%)이 없습니다.', p_parent; end if;
    if v_parent.loan_type <> '통합' and v_parent.loan_type <> p_loan_type then
      raise exception '상위 풀(%)과 대출종류가 다릅니다.', v_parent.loan_type;
    end if;
    if p_start < v_parent.start_date or p_end > v_parent.end_date then
      raise exception '기간이 상위 풀 기간(% ~ %)을 벗어납니다.', v_parent.start_date, v_parent.end_date;
    end if;
    -- 같은 기간에 살아 있는 형제 풀 + 이번 풀이 상위 풀 금액을 넘지 않게
    select coalesce(sum(amount), 0) into v_children_sum
      from public.limit_pools c
     where c.parent_id = p_parent
       and c.closed_at is null
       and daterange(c.start_date, c.end_date, '[]') && daterange(p_start, p_end, '[]');
    if v_children_sum + p_amount > v_parent.amount then
      raise exception '하위 풀 합계(%원)가 상위 풀 금액(%원)을 넘습니다.',
        to_char(v_children_sum + p_amount, 'FM999,999,999,999,999'),
        to_char(v_parent.amount, 'FM999,999,999,999,999');
    end if;
  end if;

  insert into public.limit_pools (id, parent_id, level, loan_type, name, team_id, member_id,
                                  amount, start_date, end_date, allocation, per_person_cap,
                                  memo, created_by)
  values (public.next_pool_id(p_level, extract(year from p_start)::int),
          p_parent, p_level, p_loan_type, p_name, p_team_id, p_member_id,
          p_amount, p_start, p_end, p_allocation, p_per_person_cap,
          p_memo, public.my_member_id())
  returning * into v_row;
  return v_row;
end $$;

-- 5-2. 한도풀 조기 종료 (센터장) — 종료 후 새 풀을 만들어 이어갑니다
create or replace function public.close_limit_pool(p_pool text, p_closed_at date)
returns public.limit_pools
language plpgsql security definer set search_path = public as $$
declare v_row public.limit_pools;
begin
  if public.my_role() is distinct from 'admin' then
    raise exception '센터장만 종료할 수 있습니다.';
  end if;
  update public.limit_pools set closed_at = p_closed_at
   where id = p_pool returning * into v_row;
  if not found then raise exception '한도풀(%)이 없습니다.', p_pool; end if;
  return v_row;
end $$;

-- 5-3. 신청 (상담사) — 신청 즉시 한도 점유
create or replace function public.apply_limit(
  p_pool text, p_product_id bigint, p_customer_name text, p_amount bigint,
  p_sign_date date, p_exec_date date
) returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me        public.members;
  v_pool    public.limit_pools;
  v_loan    text;
  v_team    text;
  r         record;
  v_rem     bigint;
  v_mine    bigint;
  v_app     public.applications;
begin
  select * into me from public.current_member();
  if me.id is null then raise exception '등록된 상담사 계정이 아닙니다.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception '신청 금액을 확인해 주세요.'; end if;
  if p_customer_name is null or btrim(p_customer_name) = '' then
    raise exception '고객명을 입력해 주세요.';
  end if;
  if p_exec_date < p_sign_date then raise exception '실행 예정일이 자서 예정일보다 빠릅니다.'; end if;

  -- 상위 풀까지 법인 → 하위 순서로 잠금 (동시 신청 시 한도 초과 방지)
  for r in select a.id from public.pool_ancestors(p_pool) a order by a.depth desc loop
    perform 1 from public.limit_pools where id = r.id for update;
  end loop;

  select * into v_pool from public.limit_pools where id = p_pool;
  if not found then raise exception '한도풀(%)이 없습니다.', p_pool; end if;

  -- 신청 자격
  if v_pool.level = '팀' and v_pool.team_id is distinct from me.team_id then
    raise exception '다른 팀의 한도입니다.';
  elsif v_pool.level = '개인' and v_pool.member_id <> me.id then
    raise exception '본인에게 배정된 한도가 아닙니다.';
  elsif v_pool.level = '그룹' and not exists (
      select 1 from public.limit_group_members g where g.pool_id = p_pool and g.member_id = me.id) then
    raise exception '이 그룹 한도의 대상자가 아닙니다.';
  end if;

  -- 상품 · 대출종류
  select loan_type into v_loan from public.products where id = p_product_id and active;
  if v_loan is null then raise exception '상품을 확인해 주세요.'; end if;
  if v_pool.loan_type <> '통합' and v_pool.loan_type <> v_loan then
    raise exception '이 한도는 %대출 전용입니다.', v_pool.loan_type;
  end if;

  -- 기간: 실행 예정일이 풀 기간 안 (조기 종료일 전까지)
  for r in select p.* from public.pool_ancestors(p_pool) a join public.limit_pools p on p.id = a.id loop
    if p_exec_date < r.start_date
       or p_exec_date > least(r.end_date, coalesce(r.closed_at - 1, r.end_date)) then
      raise exception '실행 예정일이 [%] 기간을 벗어납니다.', r.name;
    end if;
  end loop;

  -- 잔여 한도: 자신과 모든 상위 풀에서 확인
  for r in select p.* from public.pool_ancestors(p_pool) a join public.limit_pools p on p.id = a.id loop
    v_rem := r.amount - public.pool_used(r.id);
    if p_amount > v_rem then
      raise exception '[%] 잔여 한도(%원)를 넘습니다.', r.name,
        to_char(greatest(v_rem, 0), 'FM999,999,999,999,999');
    end if;
    -- 개인 상한
    if r.per_person_cap is not null then
      select coalesce(sum(a.amount), 0) into v_mine
        from public.applications a
       where a.member_id = me.id and public.is_holding(a.status)
         and a.pool_id in (select public.pool_subtree(r.id));
      if v_mine + p_amount > r.per_person_cap then
        raise exception '[%] 개인 상한(%원)을 넘습니다. 남은 개인 한도는 %원입니다.', r.name,
          to_char(r.per_person_cap, 'FM999,999,999,999,999'),
          to_char(greatest(r.per_person_cap - v_mine, 0), 'FM999,999,999,999,999');
      end if;
    end if;
  end loop;

  select name into v_team from public.teams where id = me.team_id;

  insert into public.applications (app_no, member_id, member_code, member_name, team_id, team_name,
                                   pool_id, product_id, loan_type, customer_name, amount,
                                   sign_date, exec_date, status)
  values (public.next_app_no(extract(year from p_exec_date)::int),
          me.id, me.member_code, me.name, me.team_id, v_team,
          p_pool, p_product_id, v_loan, btrim(p_customer_name), p_amount,
          p_sign_date, p_exec_date, '신청')
  returning * into v_app;

  insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name)
  values (v_app.id, '신청', null, '신청', me.id, me.name);

  return v_app;
end $$;

-- 5-4. 상태 변경 (승인·반려는 센터장, 취소·자서완료는 본인 또는 센터장)
create or replace function public.change_application_status(
  p_app_id bigint, p_action text, p_reason text default null
) returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me     public.members;
  v_app  public.applications;
  v_to   text;
  v_ok   boolean;
begin
  select * into me from public.current_member();
  if me.id is null then raise exception '등록된 상담사 계정이 아닙니다.'; end if;

  select * into v_app from public.applications where id = p_app_id for update;
  if not found then raise exception '신청 건이 없습니다.'; end if;

  case p_action
    when '승인' then
      v_to := '승인';
      v_ok := me.role = 'admin' and v_app.status = '신청';
    when '반려' then
      v_to := '반려';
      v_ok := me.role = 'admin' and v_app.status in ('신청','승인');
    when '취소' then
      v_to := '취소';
      v_ok := (me.role = 'admin' or v_app.member_id = me.id) and v_app.status in ('신청','승인');
    when '자서완료' then
      v_to := '자서완료';
      v_ok := (me.role = 'admin' or v_app.member_id = me.id) and v_app.status = '승인';
    when '실행' then
      v_to := '실행';
      v_ok := (me.role = 'admin' or v_app.member_id = me.id) and v_app.status = '자서완료';
    else
      raise exception '알 수 없는 처리입니다: %', p_action;
  end case;

  if not v_ok then
    if p_action in ('승인','반려') and me.role <> 'admin' then
      raise exception '승인·반려는 센터장만 할 수 있습니다.';
    end if;
    raise exception '현재 상태(%)에서는 %할 수 없습니다.', v_app.status, p_action;
  end if;

  if p_action = '반려' and (p_reason is null or btrim(p_reason) = '') then
    raise exception '반려 사유를 입력해 주세요.';
  end if;

  update public.applications set status = v_to, updated_at = now()
   where id = p_app_id returning * into v_app;

  insert into public.application_history (application_id, action, from_status, to_status, actor_id, actor_name, reason)
  values (v_app.id, p_action,
          (select h.to_status from public.application_history h
            where h.application_id = v_app.id order by h.id desc limit 1),
          v_to, me.id, me.name, p_reason);

  return v_app;
end $$;

-- ---------------------------------------------------------------------
-- 6. 조회용 뷰
-- ---------------------------------------------------------------------
create or replace view public.pool_status
with (security_invoker = true) as
select p.*,
       public.pool_used(p.id)                as used_amount,
       p.amount - public.pool_used(p.id)     as remaining_amount
  from public.limit_pools p;

-- ---------------------------------------------------------------------
-- 7. 권한 (행 단위 보안)
--    · 기준정보·한도풀: 로그인한 사람 모두 조회, 수정은 센터장만
--    · 신청: 본인 것 / 팀장은 자기 팀 / 센터장·조회권한은 전체
--    · 신청 등록·상태 변경은 위 함수로만 (직접 수정 불가)
-- ---------------------------------------------------------------------
alter table public.teams               enable row level security;
alter table public.members             enable row level security;
alter table public.products            enable row level security;
alter table public.policy_settings     enable row level security;
alter table public.limit_pools         enable row level security;
alter table public.limit_group_members enable row level security;
alter table public.applications        enable row level security;
alter table public.application_history enable row level security;

-- 조회
create policy read_all on public.teams               for select to authenticated using (public.my_role() is not null);
create policy read_all on public.members             for select to authenticated using (public.my_role() is not null);
create policy read_all on public.products            for select to authenticated using (public.my_role() is not null);
create policy read_all on public.policy_settings     for select to authenticated using (public.my_role() is not null);
create policy read_all on public.limit_pools         for select to authenticated using (public.my_role() is not null);
create policy read_all on public.limit_group_members for select to authenticated using (public.my_role() is not null);

create policy read_scope on public.applications for select to authenticated using (
  public.my_role() in ('admin','viewer')
  or member_id = public.my_member_id()
  or (public.my_role() = 'leader' and team_id = public.my_team_id())
);

create policy read_scope on public.application_history for select to authenticated using (
  exists (select 1 from public.applications a where a.id = application_id)
);

-- 기준정보 수정 (센터장)
create policy admin_write on public.teams           for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy admin_write on public.members         for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy admin_write on public.products        for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy admin_write on public.policy_settings for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');
create policy admin_write on public.limit_group_members for all to authenticated
  using (public.my_role() = 'admin') with check (public.my_role() = 'admin');

-- 함수 실행 권한
revoke all on function public.create_limit_pool(text,text,text,bigint,date,date,text,bigint,uuid,text,bigint,text) from public, anon;
revoke all on function public.close_limit_pool(text,date)                          from public, anon;
revoke all on function public.apply_limit(text,bigint,text,bigint,date,date)       from public, anon;
revoke all on function public.change_application_status(bigint,text,text)          from public, anon;
grant execute on function public.create_limit_pool(text,text,text,bigint,date,date,text,bigint,uuid,text,bigint,text) to authenticated;
grant execute on function public.close_limit_pool(text,date)                       to authenticated;
grant execute on function public.apply_limit(text,bigint,text,bigint,date,date)    to authenticated;
grant execute on function public.change_application_status(bigint,text,text)       to authenticated;
