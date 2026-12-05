import { useMemo, useState } from 'react';
import { supabase, errText } from '../lib/supabase';
import { short, won } from '../lib/money';
import { Modal, Field, MoneyInput, Segmented, ErrorBox, SaveButton } from './ui';
import { isNewbie } from '../lib/pools';

// 한도 등록: 기준 월 · 대출종류 · 기간유형 · 기간별 금액 · 풀유형 · 신입 비율 · 1인 최대한도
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
const monthEnd = (month) => { const d = toD(month); return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))); };
// 기준 월 안의 첫 월요일
export function firstMonday(month) { const d = toD(month); return addD(month, (8 - d.getUTCDay()) % 7); }

// 1개월 = 1일~말일 / N주 = 시작 월요일부터 월~일 × N주 단위로 이어서 반복 (달 경계에서 자르지 않음)
export function makePeriods(month, type, startMon, count) {
  if (type === '1개월') return [{ start: month, end: monthEnd(month) }];
  const n = Number(type[0]);
  const out = [];
  for (let i = 0; i < count; i++) {
    const s = addD(startMon, i * 7 * n);
    out.push({ start: s, end: addD(s, 7 * n - 1) });
  }
  return out;
}
// 시작 월요일이 기준 월 안에 있는 기간 수 (기본값)
function defaultCount(month, type, startMon) {
  const n = Number(type[0]) || 1; const last = monthEnd(month);
  let c = 0; while (addD(startMon, c * 7 * n) <= last) c++;
  return Math.max(c, 1);
}
// 앞 회차가 일요일에 끝났으면 그다음 월요일부터 이어서, 아니면 기준 월의 첫 월요일
function defaultStart(month, pools) {
  const last = monthEnd(month);
  const ends = (pools || []).filter((p) => p.round_id && p.level === '법인' && !p.closed_at)
    .map((p) => addD(p.end_date, 1))
    .filter((d) => d >= addD(month, -6) && d <= last && toD(d).getUTCDay() === 1)
    .sort();
  return ends.length ? ends[ends.length - 1] : firstMonday(month);
  // 1일이 월요일이 아니면 ◀로 1일이 든 주의 월요일부터 시작할 수도 있음
}

export default function AllocationWizard({ ctx, onClose }) {
  const now = new Date();
  const nextM = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 1));
  const [year, setYear] = useState(nextM.getUTCFullYear());
  const [mon, setMon] = useState(nextM.getUTCMonth() + 1);
  const month = `${year}-${pad(mon)}-01`;
  const [name, setName] = useState('');
  const [loanMode, setLoanMode] = useState('구분');
  const [periodType, setPeriodType] = useState('1개월');
  const [poolType, setPoolType] = useState('팀풀');
  const [newbiePct, setNewbiePct] = useState('10');
  const [amounts, setAmounts] = useState({});           // { '0-담보': 원, ... }
  const [caps, setCaps] = useState({});                 // { '경력-담보': 원, ... }
  const [err, setErr] = useState('');

  const weekly = periodType !== '1개월';
  const [startOv, setStartOv] = useState(null);         // 사용자가 바꾼 시작 월요일
  const [countOv, setCountOv] = useState(null);
  const startMon = startOv && startOv >= addD(month, -6) && startOv <= monthEnd(month) ? startOv : defaultStart(month, ctx.pools);
  const count = countOv || defaultCount(month, periodType, startMon);
  const periods = useMemo(() => makePeriods(month, periodType, startMon, count), [month, periodType, startMon, count]);
  const moveStart = (w) => {
    const v = addD(startMon, w * 7);
    if (v < addD(month, -6) || v > monthEnd(month)) return;
    setStartOv(v); setCountOv(null);
  };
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
    if (!total) { setErr('기간별 금액을 하나 이상 입력해 주세요.'); return false; }
    const capJson = {};
    ['경력', '신입'].forEach((k) => {
      capTypes.forEach((t) => {
        const v = caps[`${k}-${t}`];
        if (v) { capJson[k] = capJson[k] || {}; capJson[k][t] = String(v); }
      });
    });
    const payload = {
      name: name.trim() || `${year}년 ${mon}월`, month, period_type: periodType, pool_type: poolType,
      loan_mode: loanMode, newbie_pct: pct, caps: capJson,
      periods: periods.map((p, i) => ({
        ...p, amounts: Object.fromEntries(types.map((t) => [t, String(amt(i, t) || 0)])),
      })),
    };
    const { error } = await supabase.rpc('create_allocation_round', { p: payload });
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };

  const years = [now.getFullYear(), now.getFullYear() + 1];
  return (
    <Modal title="한도 등록" onClose={onClose}
           footer={<><button className="btn" onClick={onClose}>닫기</button>
             <SaveButton label="배정 만들기" doneLabel="✓ 배정 완료" onSave={save} onDone={onClose} /></>}>
      <div className="grid2">
        <Field label="기준 월">
          <div className="row-gap">
            <select value={year} onChange={(e) => { setYear(Number(e.target.value)); setStartOv(null); setCountOv(null); }}>{years.map((y) => <option key={y} value={y}>{y}년</option>)}</select>
            <select value={mon} onChange={(e) => { setMon(Number(e.target.value)); setStartOv(null); setCountOv(null); }}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}월</option>)}</select>
          </div>
        </Field>
        <Field label="이름"><input value={name} onChange={(e) => setName(e.target.value)} placeholder={`${year}년 ${mon}월`} /></Field>
      </div>

      <Field label="은행 한도 구분"><Segmented options={[{ value: '구분', label: '담보·전세 따로' }, { value: '통합', label: '통합' }]} value={loanMode} onChange={setLoanMode} /></Field>
      <Field label="기간유형"><Segmented options={PERIOD_TYPES} value={periodType} onChange={(v) => { setPeriodType(v); setCountOv(null); setAmounts({}); }} /></Field>
      {weekly && (
        <div className="grid2">
          <Field label="시작 주 (월요일)">
            <div className="row-gap">
              <button type="button" className="btn" onClick={() => moveStart(-1)}>◀</button>
              <strong style={{ flex: 1, textAlign: 'center' }}>{startMon.slice(5).replace('-', '/')}(월)</strong>
              <button type="button" className="btn" onClick={() => moveStart(1)}>▶</button>
            </div>
          </Field>
          <Field label="기간 수">
            <div className="row-gap">
              <button type="button" className="btn" onClick={() => setCountOv(Math.max(1, count - 1))}>−</button>
              <strong style={{ flex: 1, textAlign: 'center' }}>{count}개</strong>
              <button type="button" className="btn" onClick={() => setCountOv(Math.min(10, count + 1))}>+</button>
            </div>
          </Field>
        </div>
      )}

      <h4 className="sub-title">기간별 법인 한도</h4>
      <div className="muted tiny">{weekly
        ? `월요일~일요일 ${periodType} 단위로 달과 상관없이 이어집니다. 앞 회차가 일요일에 끝났으면 다음 월요일부터 자동으로 이어 붙입니다.`
        : '1일부터 말일까지 한 기간입니다.'}</div>
      {periods.map((p, i) => (
        <div key={p.start} className="period-box">
          <div className="plan-title">{periods.length > 1 ? `${i + 1}기간 · ` : ''}{p.start.slice(5).replace('-', '/')}{weekly ? '(월)' : ''} ~ {p.end.slice(5).replace('-', '/')}{weekly ? '(일)' : ''}</div>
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
                {periods.length > 1 ? `${i + 1}기간 ` : ''}{t} {short(a)} → 신입 {nb ? `${short(nb)}(${c.nb}명)` : '없음'} · 경력 {short(rest)}({c.car}명)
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
