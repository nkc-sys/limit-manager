-- =====================================================================
-- 015 · 자서 보고 때 실제 자서 금액 보고
--  · 예약(신청) 금액보다 많이 자서할 수는 없음
--  · 적게 자서하면 그 금액으로 확정하고, 차액은 한도에 바로 반환
--  · 원래 예약 금액은 reserved_amount 에 보관
-- =====================================================================
alter table public.applications add column if not exists reserved_amount bigint;

drop function if exists public.report_application(bigint, text, text);
create or replace function public.report_application(p_app_id bigint, p_action text, p_reason text default null,
                                                     p_signed_amount bigint default null)
returns public.applications
language plpgsql security definer set search_path = public as $$
declare
  me    public.members;
  v     public.applications;
  v_to  text;
  v_act text := p_action;
  v_amt bigint;
  v_note text := p_reason;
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
    -- 실제 자서 금액: 예약 금액 이하만 허용, 줄어든 만큼 한도에 반환
    v_amt := coalesce(p_signed_amount, v.amount);
    if v_amt <= 0 then raise exception '자서 금액을 확인해 주세요.'; end if;
    if v_amt > v.amount then
      raise exception '예약 금액(%원)보다 많이 자서할 수 없습니다. 추가 금액은 새로 신청해 주세요.',
        to_char(v.amount, 'FM999,999,999,999,999');
    end if;
    if v_amt < v.amount then
      v_note := concat_ws(' · ', v_note, format('예약 %s원 → 자서 %s원 (%s원 반환)',
        to_char(v.amount, 'FM999,999,999,999,999'), to_char(v_amt, 'FM999,999,999,999,999'),
        to_char(v.amount - v_amt, 'FM999,999,999,999,999')));
    end if;
    v_to := '자서완료';
    update public.applications
       set status = v_to, signed_at = now(), updated_at = now(),
           reserved_amount = coalesce(reserved_amount, amount), amount = v_amt
     where id = v.id returning * into v;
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

  perform public.log_history(v.id, v_act, null, v_to, me, v_note);
  return v;
end $$;


grant execute on function public.report_application(bigint,text,text,bigint) to authenticated;
revoke all on function public.report_application(bigint,text,text,bigint) from anon;
