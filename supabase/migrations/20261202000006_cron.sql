-- =====================================================================
-- 006 · 마감 자동 처리 예약 (10분마다)
--  자서 예정일 24시 → 확인필요, 다음 날 12시 → 자동반납
-- =====================================================================
create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'limit-deadlines';
select cron.schedule('limit-deadlines', '*/10 * * * *', $$select public.process_deadlines()$$);

-- 확인: 등록된 예약 작업
select jobname, schedule, command from cron.job where jobname = 'limit-deadlines';
