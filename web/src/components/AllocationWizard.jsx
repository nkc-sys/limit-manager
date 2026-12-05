import { useMemo, useState } from 'react';
import { supabase, errText } from '../lib/supabase';
import { short, won } from '../lib/money';
import { Modal, Field, MoneyInput, Segmented, ErrorBox, SaveButton } from './ui';
import { isNewbie } from '../lib/pools';
import DateInput from './DateInput';

// 한도 등록: 시작일·종료일 · 대출종류 · 기간유형 · 기간별 금액 · 풀유형 · 신입 비율 · 1인 최대한도
const PERIOD_TYPES = ['1개월', '1주', '2주', '3주', '4주'];
const POOL_TYPES = {
  법인풀: '경력 몫은 경력 상담사 전체가 선착순으로 함께 씁니다.',
  팀풀: '경력 몫을 팀별 경력 인원수에 비례해 나눠 줍니다. 팀 안에서는 선착순입니다.',
  개인풀: '경력 몫을 경력 상담사 1인당 같은 금액으로 나눠 줍니다.',
};

function pad(n) { return String(n).padStart(2, '0'); }
function iso(d) { return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }

const DAY = 86400000;
const toD = (v) => new Date(`${v}T00:00:00Z`);
const addD = (v, n) => iso(new Date(toD(v).getTime() + n * DAY));
const dow = (v) => toD(v).getUTCDay();                  // 0=일 1=월
const monthEnd = (v) => { const d = toD(v); return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); };
const ym = (v) => `${Number(v.slice(0, 4))}년 ${Number(v.slice(5, 7))}월`;

// 주차: 그 주(월~일)의 목요일이 속한 달의 몇째 주 — 날이 더 많은 달로 셈
export function weekOf(mon) {
  const thu = addD(mon, 3);
  return { y: Number(thu.slice(0, 4)), m: Number(thu.slice(5, 7)), w: Math.floor((Number(thu.slice(8, 10)) - 1) / 7) + 1 };
}
// 기간 제목: 2026년 12월 1주차~2주차 / 2026년 12월 5주차~2027년 1월 1주차 / 2027년 1월 / 2027년 1월~2월
export function rangeTitle(start, end, weekly) {
  if (!weekly) {
    const a = ym(start); const b = ym(end);
    if (a === b) return a;
    return start.slice(0, 4) === end.slice(0, 4) ? `${a}~${Number(end.slice(5, 7))}월` : `${a}~${b}`;
  }
  const s = weekOf(start); const e = weekOf(addD(end, -6));
  if (s.y === e.y && s.m === e.m) return s.w === e.w ? `${s.y}년 ${s.m}월 ${s.w}주차` : `${s.y}년 ${s.m}월 ${s.w}주차~${e.w}주차`;
  return s.y === e.y ? `${s.y}년 ${s.m}월 ${s.w}주차~${e.m}월 ${e.w}주차` : `${s.y}년 ${s.m}월 ${s.w}주차~${e.y}년 ${e.m}월 ${e.w}주차`;
}

// 시작일~종료일을 기간유형대로 나눔. 1개월 = 달마다, N주 = 월~일 N주씩 (마지막 기간은 남은 주만큼 짧을 수 있음)
export function makePeriods(start, end, type) {
  const out = [];
  if (!start || !end || end < start) return out;
  if (type === '1개월') {
    for (let s = start; s <= end; s = addD(monthEnd(s), 1)) out.push({ start: s, end: monthEnd(s) });
  } else {
    const n = Number(type[0]);
    for (let s = start; s <= end; s = addD(s, 7 * n)) {
      const e = addD(s, 7 * n - 1);
      out.push({ start: s, end: e < end ? e : end });
    }
  }
  return out.map((p) => ({ ...p, label: rangeTitle(p.start, p.end, type !== '1개월') }));
}

// 앞 회차가 끝난 다음 날부터 이어서 (없으면 다음 주 월요일 / 다음 달 1일)
function defaultStart(pools, weekly) {
  const ends = (pools || []).filter((p) => p.round_id && p.level === '법인' && !p.closed_at).map((p) => addD(p.end_date, 1)).sort();
  const t = iso(new Date());
  const last = ends[ends.length - 1];
  if (last && last >= t && (weekly ? dow(last) === 1 : last.slice(8) === '01')) return last;
  if (weekly) return addD(t, ((8 - dow(t)) % 7) || 7);
  return addD(monthEnd(t), 1);
}

export default function AllocationWizard({ ctx, onClose }) {
  const [loanMode, setLoanMode] = useState('구분');
  const [periodType, setPeriodType] = useState('1개월');
  const weekly = periodType !== '1개월';
  const [startDate, setStartDate] = useState(() => defaultStart(ctx.pools, false));
  const [endDate, setEndDate] = useState(() => monthEnd(defaultStart(ctx.pools, false)));
  const [poolType, setPoolType] = useState('팀풀');
  const [newbiePct, setNewbiePct] = useState('10');
  const [amounts, setAmounts] = useState({});           // { '0-담보': 원, ... }
  const [caps, setCaps] = useState({});                 // { '경력-담보': 원, ... }
  const [err, setErr] = useState('');

  // 기간유형이 바뀌면 시작·종료일을 그 유형에 맞는 날로 다시 잡음
  const changeType = (v) => {
    const w = v !== '1개월';
    const s = defaultStart(ctx.pools, w);
    setPeriodType(v); setAmounts({}); setStartDate(s);
    setEndDate(w ? addD(s, 7 * Number(v[0]) * (v === '1주' ? 4 : v === '2주' ? 2 : 1) - 1) : monthEnd(s));
  };
  const okStart = (d) => (weekly ? dow(d) === 1 : d.slice(8) === '01');
  const okEnd = (d) => (weekly ? dow(d) === 0 : d === monthEnd(d));
  const periods = useMemo(() => (startDate && endDate && okStart(startDate) && okEnd(endDate) ? makePeriods(startDate, endDate, periodType) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [startDate, endDate, periodType]);
  const title = periods.length ? rangeTitle(startDate, endDate, weekly) : '';
  const shortLast = weekly && periods.length > 1 && periods[periods.length - 1].end !== addD(periods[periods.length - 1].start, 7 * Number(periodType[0]) - 1);
  const types = loanMode === '구분' ? ['담보', '전세'] : ['통합'];
  const capTypes = loanMode === '구분' ? ['담보', '전세', '통합'] : ['통합'];
  const amt = (i, t) => amounts[`${i}-${t}`] || null;
  const pct = Math.max(0, Math.min(99, Number(newbiePct) || 0));

  // 미리보기용 인원
  // 경력·신입 인원은 각 기간 시작일 기준 (서버도 같은 기준)
  const active = ctx.members.filter((m) => m.status === '재직' && m.role !== 'viewer');
  const countsAt = (d) => {
    const car = active.filter((m) => !isNewbie(m, d));
    const teams = ctx.teams.map((t) => ({ ...t, n: car.filter((m) => m.team_id === t.id).length })).filter((t) => t.n > 0);
    return { car: car.length, nb: active.length - car.length, teams };
  };
  const floor10k = (v) => Math.floor(v / 10000) * 10000;
  const total = periods.reduce((s, _, i) => s + types.reduce((a, t) => a + (amt(i, t) || 0), 0), 0);

  const save = async () => {
    setErr('');
    if (!periods.length) { setErr(weekly ? '시작일은 월요일, 종료일은 일요일로 골라 주세요.' : '시작일은 1일, 종료일은 말일로 골라 주세요.'); return false; }
    if (!total) { setErr('기간별 금액을 하나 이상 입력해 주세요.'); return false; }
    const capJson = {};
    ['경력', '신입'].forEach((k) => {
      capTypes.forEach((t) => {
        const v = caps[`${k}-${t}`];
        if (v) { capJson[k] = capJson[k] || {}; capJson[k][t] = String(v); }
      });
    });
    const payload = {
      name: title, month: weekly ? `${weekOf(startDate).y}-${pad(weekOf(startDate).m)}-01` : startDate,
      period_type: periodType, pool_type: poolType,
      loan_mode: loanMode, newbie_pct: pct, caps: capJson,
      periods: periods.map((p, i) => ({
        start: p.start, end: p.end, label: p.label, amounts: Object.fromEntries(types.map((t) => [t, String(amt(i, t) || 0)])),
      })),
    };
    const { error } = await supabase.rpc('create_allocation_round', { p: payload });
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };

  return (
    <Modal title="한도 등록" onClose={onClose}
           footer={<><button className="btn" onClick={onClose}>닫기</button>
             <SaveButton label="등록하기" doneLabel="✓ 등록 완료" onSave={save} onDone={onClose} /></>}>
      <Field label="은행 한도 구분"><Segmented options={[{ value: '구분', label: '담보·전세 따로' }, { value: '통합', label: '통합' }]} value={loanMode} onChange={setLoanMode} /></Field>
      <Field label="기간유형"><Segmented options={PERIOD_TYPES} value={periodType} onChange={changeType} /></Field>
      <div className="grid2">
        <Field label={weekly ? '시작일 (월요일)' : '시작일 (1일)'}>
          <DateInput value={startDate} onChange={(v) => { setStartDate(v); if (endDate < v) setEndDate(weekly ? addD(v, 7 * Number(periodType[0]) - 1) : monthEnd(v)); }}
                     holidays={ctx.holidays} allow={okStart} title="한도 시작일" />
        </Field>
        <Field label={weekly ? '종료일 (일요일)' : '종료일 (말일)'}>
          <DateInput value={endDate} onChange={setEndDate} min={startDate} holidays={ctx.holidays} allow={okEnd} title="한도 종료일" openAt={startDate} />
        </Field>
      </div>
      {title && <div className="window-box"><span>제목 <strong>{title}</strong> · {periods.length}개 기간</span></div>}
      {shortLast && <div className="muted tiny">마지막 기간은 남은 {Math.round((toD(periods[periods.length - 1].end) - toD(periods[periods.length - 1].start)) / DAY / 7 + 1 / 7)}주만큼 짧게 만들어집니다.</div>}

      <h4 className="sub-title">기간별 법인 한도</h4>
      <div className="muted tiny">{weekly
        ? `월요일~일요일 ${periodType} 단위로 달과 상관없이 이어집니다. 시작일은 앞 등록이 끝난 다음 날로 자동으로 잡힙니다.`
        : '달마다 1일부터 말일까지 한 기간입니다.'}</div>
      {periods.map((p, i) => (
        <div key={p.start} className="period-box">
          <div className="plan-title">{p.label} · {p.start.slice(5).replace('-', '/')}{weekly ? '(월)' : ''} ~ {p.end.slice(5).replace('-', '/')}{weekly ? '(일)' : ''}</div>
          {types.map((t) => (
            <MoneyInput key={t} label={`${t} 한도`} value={amt(i, t)}
                        onChange={(v) => setAmounts({ ...amounts, [`${i}-${t}`]: v })} />
          ))}
        </div>
      ))}

      <h4 className="sub-title">풀유형</h4>
      <Segmented options={Object.keys(POOL_TYPES)} value={poolType} onChange={setPoolType} />
      <div className="muted tiny">{POOL_TYPES[poolType]}</div>
      <h4 className="sub-title">경력·신입 배정 비율</h4>
      <div className="grid2">
        <Field label="경력 (%)">
          <input inputMode="numeric" value={String(100 - pct)} onChange={(e) => { const v = Number(e.target.value.replace(/[^\d]/g, '')) || 0; setNewbiePct(String(Math.max(0, Math.min(99, 100 - Math.min(v, 100))))); }} />
        </Field>
        <Field label="신입 (%)">
          <input inputMode="numeric" value={newbiePct} onChange={(e) => setNewbiePct(e.target.value.replace(/[^\d.]/g, ''))} />
        </Field>
      </div>
      <div className="muted tiny">법인 한도를 경력 그룹과 신입 그룹으로 나눕니다. 신입(자서일 기준 입사 1년 미만)은 신입 그룹만, 경력은 경력 그룹만 씁니다. 기간 시작일에 신입이 없으면 신입 그룹 없이 경력이 100%입니다.</div>

      <h4 className="sub-title">1인당 기간별 최대한도</h4>
      <div className="muted tiny">한 기간 안에서 한 사람이 신청할 수 있는 최대 금액입니다. 비우면 제한 없음.{loanMode === '구분' ? ' 통합은 담보+전세 합계입니다.' : ''}</div>
      {['경력', '신입'].map((k) => (
        <div key={k} className="period-box">
          <div className="plan-title">{k}</div>
          {capTypes.map((t) => (
            <MoneyInput key={t} label={t} value={caps[`${k}-${t}`] || null}
                        onChange={(v) => setCaps({ ...caps, [`${k}-${t}`]: v })} />
          ))}
        </div>
      ))}

      <h4 className="sub-title">미리보기</h4>
      <div className="window-box">
        <span>
          {periods.length}개 기간 · 법인 한도 합계 <strong>{won(total)}</strong><br />
          {periods.map((p, i) => types.filter((t) => amt(i, t)).map((t) => {
            const a = amt(i, t);
            const c = countsAt(p.start);
            const nb = c.nb > 0 ? floor10k(a * pct / 100) : 0;
            const rest = a - nb;
            return (
              <span key={`${i}-${t}`} className="tiny" style={{ display: 'block' }}>
                {p.label} {t} {short(a)} → 신입 {nb ? `${short(nb)}(${c.nb}명)` : '없음'} · 경력 {short(rest)}({c.car}명)
                {poolType === '팀풀' && ` → 팀 ${c.teams.length}개 (1인당 약 ${short(floor10k(rest / Math.max(c.car, 1)))})`}
                {poolType === '개인풀' && ` → 1인 ${short(floor10k(rest / Math.max(c.car, 1)))}`}
              </span>
            );
          }))}
        </span>
      </div>
      <div className="muted tiny">경력·신입 그룹과 그 아래 팀·개인 한도에서 쓰지 않은 금액은 각 기간 마감 전날 오후 3시(그날이 휴일이면 그 전 영업일 오후 3시)에 법인으로 자동 반납되어, 경력·신입 구분 없이 법인 전체가 선착순으로 씁니다.</div>
      <ErrorBox text={err} />
    </Modal>
  );
}
