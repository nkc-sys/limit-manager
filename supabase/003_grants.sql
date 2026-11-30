-- =====================================================================
-- 003 · 테이블 접근 권한
--  실제로 누가 무엇을 보고 고칠 수 있는지는 001의 행 단위 보안(RLS)이 결정합니다.
--  여기서는 로그인한 사용자에게 테이블 문만 열어 줍니다.
-- =====================================================================

grant usage on schema public to authenticated;

-- 조회
grant select on public.teams, public.members, public.products, public.policy_settings,
                public.limit_pools, public.limit_group_members,
                public.applications, public.application_history,
                public.pool_status
  to authenticated;

-- 센터장이 화면에서 직접 고치는 기준정보 (RLS로 센터장만 허용)
grant insert, update, delete on public.teams, public.members, public.products,
                                public.policy_settings, public.limit_group_members
  to authenticated;

-- 번호 자동 증가
grant usage, select on all sequences in schema public to authenticated;

-- 신청·한도풀·처리이력은 직접 수정 불가 (함수로만 처리)

-- 계산용 함수 실행 권한 (잔여 한도 계산 등)
grant execute on all functions in schema public to authenticated;
