-- =====================================================================
-- 008 · 고객명 자동 가림
--  첫 글자와 마지막 글자만 남기고 가운데는 ○로 저장
--  예) 홍길동 → 홍○동, 남궁민수 → 남○○수, 김구 → 김○
--  화면을 거치지 않고 저장돼도 데이터베이스에서 한 번 더 가립니다.
-- =====================================================================
create or replace function public.mask_name(p text) returns text
language plpgsql immutable as $$
declare s text := regexp_replace(coalesce(p, ''), '\s+', '', 'g'); n int;
begin
  n := char_length(s);
  if n <= 1 then return s; end if;
  if n = 2 then return left(s, 1) || '○'; end if;
  return left(s, 1) || repeat('○', n - 2) || right(s, 1);
end $$;

create or replace function public.applications_mask_name() returns trigger
language plpgsql as $$
begin
  new.customer_name := public.mask_name(new.customer_name);
  return new;
end $$;

drop trigger if exists trg_mask_customer_name on public.applications;
create trigger trg_mask_customer_name
  before insert or update of customer_name on public.applications
  for each row execute function public.applications_mask_name();

-- 이미 저장된 이름도 같은 규칙으로 정리
update public.applications set customer_name = customer_name;

select customer_name from public.applications order by id desc limit 5;
