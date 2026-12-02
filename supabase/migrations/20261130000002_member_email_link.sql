-- =====================================================================
-- 002 · 상담사 이메일로 로그인 계정 자동 연결
--  센터장이 상담사 명단에 이메일을 적어 두면,
--  그 이메일로 처음 로그인하는 순간 상담사 정보와 자동으로 연결됩니다.
-- =====================================================================

alter table public.members add column if not exists email text;
create unique index if not exists members_email_key on public.members (lower(email));

create or replace function public.link_my_member() returns public.members
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_row   public.members;
begin
  if auth.uid() is null then return null; end if;

  select * into v_row from public.members where auth_user_id = auth.uid();
  if found then return v_row; end if;

  if v_email = '' then return null; end if;

  update public.members
     set auth_user_id = auth.uid()
   where lower(email) = v_email and auth_user_id is null and status <> '퇴사'
  returning * into v_row;
  return v_row;
end $$;

revoke all on function public.link_my_member() from public, anon;
grant execute on function public.link_my_member() to authenticated;

-- 센터장 본인 이메일도 채워 두기 (이미 연결된 계정 기준)
update public.members m
   set email = u.email
  from auth.users u
 where u.id = m.auth_user_id and m.email is null;
