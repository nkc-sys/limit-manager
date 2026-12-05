import { useMemo, useState } from 'react';
import { Modal } from './ui';

// 날짜 입력: 누르면 라운드 팝업 달력
//  · 토·일·공휴일 숫자는 빨간색, 공휴일·명절은 이름도 표시
//  · min ~ max 밖의 날짜, allow(날짜)가 false인 날짜는 흐리게 표시하고 고를 수 없음
const WD = ['일', '월', '화', '수', '목', '금', '토'];

function pad(n) { return String(n).padStart(2, '0'); }
function ymd(y, m, d) { return `${y}-${pad(m + 1)}-${pad(d)}`; }
function todayStr() {
  const d = new Date();
  return ymd(d.getFullYear(), d.getMonth(), d.getDate());
}
function dow(s) { return new Date(`${s}T00:00:00Z`).getUTCDay(); }

// 칸에 들어갈 짧은 공휴일 이름
function shortName(n) {
  if (!n) return '';
  if (n.startsWith('대체')) return '대체';
  return n.replace(/\s*연휴$/, '').replace(/\(.*\)/, '');
}

export function dateLabel(s) {
  if (!s) return '';
  return `${s.replaceAll('-', '.')} (${WD[dow(s)]})`;
}

export default function DateInput({ value, onChange, min, max, holidays = [], placeholder = '날짜 선택', title = '날짜 선택', openAt, highlight, note, allow }) {
  const [open, setOpen] = useState(false);
  const hol = useMemo(() => Object.fromEntries(holidays.map((h) => [h.day, h.name])), [holidays]);
  const off = value && (dow(value) === 0 || dow(value) === 6 || hol[value]);
  return (
    <>
      <button type="button" className={`date-field ${value ? '' : 'empty'} ${off ? 'off' : ''}`} onClick={() => setOpen(true)}>
        <span>{value ? dateLabel(value) : placeholder}</span>
        {value && hol[value] && <span className="date-hol">{hol[value]}</span>}
        <svg className="date-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
          <path d="M3.5 10h17M8 3v4M16 3v4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <Calendar value={value} min={min} max={max} hol={hol} title={title} openAt={openAt} highlight={highlight} note={note} allow={allow}
                  onClose={() => setOpen(false)}
                  onPick={(d) => { onChange(d); setOpen(false); }} />
      )}
    </>
  );
}

function Calendar({ value, min, max, hol, title, openAt, highlight, note, allow, onClose, onPick }) {
  const base = value || openAt || (min && min > todayStr() ? min : todayStr());
  const [y, setY] = useState(Number(base.slice(0, 4)));
  const [m, setM] = useState(Number(base.slice(5, 7)) - 1);
  const t = todayStr();

  const first = new Date(Date.UTC(y, m, 1)).getUTCDay();
  const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);

  const move = (k) => {
    const d = new Date(Date.UTC(y, m + k, 1));
    setY(d.getUTCFullYear()); setM(d.getUTCMonth());
  };
  const years = [];
  for (let yy = new Date().getFullYear() - 30; yy <= new Date().getFullYear() + 3; yy++) years.push(yy);
  const monthHols = Object.entries(hol).filter(([d]) => d.startsWith(`${y}-${pad(m + 1)}`));

  return (
    <Modal title={title} onClose={onClose}>
      {note && <div className="cal-note">{note}</div>}
      <div className="cal-head">
        <button type="button" className="icon-btn" onClick={() => move(-1)} aria-label="이전 달">‹</button>
        <div className="cal-ym">
          <select value={y} onChange={(e) => setY(Number(e.target.value))}>
            {years.map((yy) => <option key={yy} value={yy}>{yy}년</option>)}
          </select>
          <select value={m} onChange={(e) => setM(Number(e.target.value))}>
            {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{i + 1}월</option>)}
          </select>
        </div>
        <button type="button" className="icon-btn" onClick={() => move(1)} aria-label="다음 달">›</button>
      </div>
      <div className="cal-grid">
        {WD.map((w, i) => <div key={w} className={`cal-wd ${i === 0 || i === 6 ? 'red' : ''}`}>{w}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="cal-cell blank" />;
          const s = ymd(y, m, d);
          const red = i % 7 === 0 || i % 7 === 6 || hol[s];
          const disabled = (min && s < min) || (max && s > max) || (allow && !allow(s));
          return (
            <button type="button" key={i} disabled={disabled}
                    className={`cal-cell ${red ? 'red' : ''} ${s === value ? 'sel' : ''} ${s === t ? 'today' : ''} ${highlight && !disabled ? 'in' : ''}`}
                    onClick={() => onPick(s)}>
              <span className="cal-num">{d}</span>
              {hol[s] && <span className="cal-hol">{shortName(hol[s])}</span>}
            </button>
          );
        })}
      </div>
      {monthHols.length > 0 && (
        <div className="cal-legend">
          {monthHols.map(([d, n]) => <span key={d}>{Number(d.slice(8))}일 {n}</span>)}
        </div>
      )}
      <div className="muted tiny center">빨간 날짜는 토·일·공휴일입니다. 흐린 날짜는 고를 수 없습니다.</div>
    </Modal>
  );
}
