-- 019: 테스트용 한도·신청 자료 전부 삭제 (처음부터 다시 테스트)
--  지우는 것: 위반 기록, 신청 이력, 신청, 그룹 구성원, 한도풀, 월 배정 회차
--  남기는 것: 팀, 상담사, 상품·상품별 건당 한도, 공휴일, 변경 기록(감사 로그)
--  * 삭제도 감사 로그에 그대로 남습니다.
do $$
declare n int;
begin
  perform set_config('app.actor', 'migration: 테스트 자료 초기화', true);
  delete from public.violations;
  delete from public.application_history;
  delete from public.applications;
  delete from public.limit_group_members;
  -- 하위 풀부터 차례로
  loop
    delete from public.limit_pools p
     where not exists (select 1 from public.limit_pools c where c.parent_id = p.id);
    get diagnostics n = row_count;
    exit when n = 0;
  end loop;
  delete from public.allocation_rounds;
  if exists (select 1 from public.limit_pools) or exists (select 1 from public.applications) then
    raise exception '삭제가 끝나지 않았습니다.';
  end if;
end $$;
