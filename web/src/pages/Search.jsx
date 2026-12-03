import { useMemo, useState } from 'react';
import AppList, { TABLE_COLS } from '../components/AppList';
import DateInput from '../components/DateInput';
import { Modal, Field, MoneyInput, Segmented } from '../components/ui';
import { short, won } from '../lib/money';
import { appAlert } from '../lib/pools';

// 신청 조회: 검색·필터·정렬·합계·엑셀
//  보이는 범위는 권한 그대로 (상담사=본인, 팀장=팀, 센터장·조회=전체)
const STATUS = ['확정', '확인필요', '자서완료', '실행', '반납', '자동반납'];
const STATUS_GROUP = {
  진행중: ['확정', '확인필요', '자서완료'],
  전체: STATUS,
};
const SORTS = {
  '자서일 빠른순': (a, b) => a.sign_date.localeCompare(b.sign_date) || a.id - b.id,
  '자서일 늦은순': (a, b) => b.sign_date.localeCompare(a.sign_date) || b.id - a.id,
  '실행일 빠른순': (a, b) => a.exec_date.localeCompare(b.exec_date) || a.id - b.id,
  '신청 최신순': (a, b) => b.created_at.localeCompare(a.created_at),
  '금액 큰순': (a, b) => Number(b.amount) - Number(a.amount),
};
const EMPTY = {
  statuses: STATUS_GROUP.진행중, loanType: '', team: '', member: '', pool: '',
  signFrom: '', signTo: '', execFrom: '', execTo: '', minAmt: null, maxAmt: null, alertOnly: false,
};
const PAGE = 50;

export default function Search({ ctx, scope }) {
  // scope: 'mine' = 상담사 '내 신청' / 'all' = 권한 안의 전체
  const isMine = scope === 'mine';
  const canWide = ['admin', 'leader', 'viewer'].includes(ctx.me.role) && !isMine;
  const [q, setQ] = useState('');
  const [f, setF] = useState(EMPTY);
  const [onlyMe, setOnlyMe] = useState(false);
  const [sort, setSortRaw] = useState('자서일 빠른순');
  const [colSort, setColSort] = useState(null);         // 표 머리글 정렬 { key, dir }
  const setSort = (v) => { setSortRaw(v); setColSort(null); };
  const [view, setViewRaw] = useState(() => { try { return localStorage.getItem('lm_view') || 'card'; } catch { return 'card'; } });
  const setView = (v) => { setViewRaw(v); try { localStorage.setItem('lm_view', v); } catch { /* 무시 */ } };
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);

  const base = useMemo(() => ctx.apps.filter((a) => (isMine || onlyMe ? a.member_id === ctx.me.id : true)),
    [ctx.apps, ctx.me.id, isMine, onlyMe]);

  const list = useMemo(() => {
    const kw = q.trim().replace(/\s+/g, '');
    return base.filter((a) => {
      if (!f.statuses.includes(a.status)) return false;
      if (f.loanType && a.loan_type !== f.loanType) return false;
      if (f.team && String(a.team_id) !== f.team) return false;
      if (f.member && a.member_id !== f.member) return false;
      if (f.pool && a.pool_id !== f.pool) return false;
      if (f.signFrom && a.sign_date < f.signFrom) return false;
      if (f.signTo && a.sign_date > f.signTo) return false;
      if (f.execFrom && a.exec_date < f.execFrom) return false;
      if (f.execTo && a.exec_date > f.execTo) return false;
      if (f.minAmt && Number(a.amount) < f.minAmt) return false;
      if (f.maxAmt && Number(a.amount) > f.maxAmt) return false;
      if (f.alertOnly && !appAlert(a, ctx.holidaySet, ctx.productLimits)) return false;
      if (kw) {
        const hay = [a.customer_name, a.app_no, a.member_name, a.team_name, a.addr_jibun, a.addr_road,
          a.addr_bname, a.addr_building, a.addr_detail].filter(Boolean).join(' ').replace(/\s+/g, '');
        if (!hay.includes(kw)) return false;
      }
      return true;
    }).sort(SORTS[sort]);
  }, [base, f, q, sort, ctx.holidaySet, ctx.productLimits]);
  const shown = useMemo(() => {
    const c = colSort && view === 'table' && TABLE_COLS.find((x) => x.key === colSort.key);
    if (!c) return list;
    const k = colSort.dir === 'desc' ? -1 : 1;
    return [...list].sort((a, b) => k * c.cmp(a, b) || SORTS[sort](a, b));
  }, [list, colSort, view, sort]);

  const total = list.reduce((s, a) => s + Number(a.amount), 0);
  const byType = (t) => list.filter((a) => a.loan_type === t).reduce((s, a) => s + Number(a.amount), 0);

  // 걸려 있는 필터 표시
  const chips = [];
  const statusLabel = Object.entries(STATUS_GROUP).find(([, v]) => v.length === f.statuses.length && v.every((x) => f.statuses.includes(x)))?.[0];
  if (statusLabel !== '전체') chips.push(['상태', statusLabel || f.statuses.join('·'), { statuses: STATUS }]);
  if (f.loanType) chips.push(['종류', f.loanType, { loanType: '' }]);
  if (f.team) chips.push(['팀', ctx.teamName(Number(f.team)), { team: '' }]);
  if (f.member) chips.push(['상담사', ctx.members.find((m) => m.id === f.member)?.name, { member: '' }]);
  if (f.pool) chips.push(['한도', ctx.pools.find((p) => p.id === f.pool)?.name, { pool: '' }]);
  if (f.signFrom || f.signTo) chips.push(['자서일', `${f.signFrom || '처음'} ~ ${f.signTo || '끝'}`, { signFrom: '', signTo: '' }]);
  if (f.execFrom || f.execTo) chips.push(['실행일', `${f.execFrom || '처음'} ~ ${f.execTo || '끝'}`, { execFrom: '', execTo: '' }]);
  if (f.minAmt || f.maxAmt) chips.push(['금액', `${f.minAmt ? short(f.minAmt) : '0원'} ~ ${f.maxAmt ? short(f.maxAmt) : ''}`, { minAmt: null, maxAmt: null }]);
  if (f.alertOnly) chips.push(['알림', '조치 필요만', { alertOnly: false }]);

  const download = () => {
    const pools = Object.fromEntries(ctx.pools.map((p) => [p.id, p.name]));
    const prods = Object.fromEntries(ctx.products.map((p) => [p.id, p.name]));
    const head = ['신청번호', '팀', '상담사', '고객명', '대출종류', '상품', '금액(원)', '예약금액(원)', '자서예정일', '실행예정일',
      '상태', '물건지', '상세주소', '법정동코드', '한도풀', '일정변경횟수', '신청시각'];
    const rows = shown.map((a) => [a.app_no, a.team_name, a.member_name, a.customer_name, a.loan_type, prods[a.product_id] || '',
      a.amount, a.reserved_amount ?? a.amount, a.sign_date, a.exec_date, a.status, a.addr_jibun || a.addr_road || '',
      a.addr_detail || '', a.addr_bcode || '', pools[a.pool_id] || a.pool_id, a.reschedule_count,
      new Date(a.created_at).toLocaleString('ko-KR')]);
    const csv = [head, ...rows].map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const el = document.createElement('a');
    el.href = url;
    el.download = `신청조회_${new Date().toISOString().slice(0, 10)}.csv`;
    el.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page">
      <div className="search-bar">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M15.5 15.5 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        <input value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }}
               placeholder={isMine ? '고객명·신청번호·동 검색' : '고객명·신청번호·상담사·팀·동 검색'} />
        {q && <button className="icon-btn" onClick={() => setQ('')} aria-label="지우기">✕</button>}
      </div>

      <div className="toolbar">
        <button className="btn" onClick={() => setOpen(true)}>필터{chips.length ? ` ${chips.length}` : ''}</button>
        <select className="filter" value={colSort && view === 'table' ? '' : sort} onChange={(e) => setSort(e.target.value)}>
          {colSort && view === 'table' && <option value="">표 머리글 정렬 중</option>}
          {Object.keys(SORTS).map((k) => <option key={k}>{k}</option>)}
        </select>
        <div className="view-toggle" role="group" aria-label="보기 방식">
          <button className={view === 'card' ? 'on' : ''} onClick={() => setView('card')}>카드</button>
          <button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>표</button>
        </div>
        {canWide && (
          <label className="check"><input type="checkbox" checked={onlyMe} onChange={(e) => setOnlyMe(e.target.checked)} /> 내 신청만</label>
        )}
      </div>

      {chips.length > 0 && (
        <div className="chips-row">
          {chips.map(([k, v, reset]) => (
            <button key={k} className="chip filter-chip" onClick={() => { setF({ ...f, ...reset }); setLimit(PAGE); }}>
              {k}: {v} ✕
            </button>
          ))}
          <button className="chip filter-chip clear" onClick={() => setF({ ...EMPTY, statuses: STATUS })}>모두 지우기</button>
        </div>
      )}

      <div className="summary-row">
        <div><span className="muted small">조회</span><strong>{list.length.toLocaleString('ko-KR')}건</strong></div>
        <div><span className="muted small">합계</span><strong>{short(total)}</strong></div>
      </div>
      <div className="muted tiny">담보 {short(byType('담보'))} · 전세 {short(byType('전세'))} · 합계 {won(total)}</div>

      <AppList ctx={ctx} list={shown.slice(0, limit)} mode={isMine ? 'mine' : 'admin'} view={view}
               colSort={colSort} onSort={(v) => { setColSort(v); setLimit(PAGE); }} />
      {list.length > limit && (
        <button className="btn block" onClick={() => setLimit(limit + PAGE)}>
          더 보기 ({(list.length - limit).toLocaleString('ko-KR')}건 남음)
        </button>
      )}
      {!isMine && list.length > 0 && (
        <button className="btn block" onClick={download}>엑셀로 내려받기 ({list.length.toLocaleString('ko-KR')}건)</button>
      )}

      {open && <FilterModal ctx={ctx} f={f} wide={canWide && !onlyMe}
                            onApply={(v) => { setF(v); setLimit(PAGE); setOpen(false); }}
                            onClose={() => setOpen(false)} />}
    </div>
  );
}

function FilterModal({ ctx, f: init, wide, onApply, onClose }) {
  const [f, setF] = useState(init);
  const set = (k) => (v) => setF({ ...f, [k]: v?.target ? v.target.value : v });
  const toggle = (s) => setF({ ...f, statuses: f.statuses.includes(s) ? f.statuses.filter((x) => x !== s) : [...f.statuses, s] });
  const members = ctx.members
    .filter((m) => !f.team || String(m.team_id) === f.team)
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Modal title="필터" onClose={onClose}
           footer={<>
             <button className="btn" onClick={() => setF({ ...EMPTY, statuses: STATUS })}>초기화</button>
             <button className="btn primary" onClick={() => onApply(f)}>적용</button>
           </>}>
      <Field label="상태">
        <div className="chips-row">
          {Object.entries(STATUS_GROUP).map(([k, v]) => (
            <button key={k} type="button" className="chip filter-chip" onClick={() => setF({ ...f, statuses: v })}>{k}</button>
          ))}
        </div>
        <div className="segmented status-grid">
          {STATUS.map((s) => (
            <button key={s} type="button" className={f.statuses.includes(s) ? 'on' : ''} onClick={() => toggle(s)}>{s}</button>
          ))}
        </div>
      </Field>
      <Field label="대출 종류"><Segmented options={[{ value: '', label: '전체' }, '담보', '전세']} value={f.loanType} onChange={set('loanType')} /></Field>
      {wide && (
        <div className="grid2">
          <Field label="팀">
            <select value={f.team} onChange={(e) => setF({ ...f, team: e.target.value, member: '' })}>
              <option value="">전체</option>
              {ctx.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="상담사">
            <select value={f.member} onChange={set('member')}>
              <option value="">전체</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
        </div>
      )}
      <Field label="한도풀">
        <select value={f.pool} onChange={set('pool')}>
          <option value="">전체</option>
          {ctx.pools.map((p) => <option key={p.id} value={p.id}>[{p.level}] {p.name}</option>)}
        </select>
      </Field>
      <div className="grid2">
        <Field label="자서일 부터"><DateInput value={f.signFrom} holidays={ctx.holidays} onChange={set('signFrom')} title="자서일 부터" /></Field>
        <Field label="자서일 까지"><DateInput value={f.signTo} min={f.signFrom || undefined} holidays={ctx.holidays} onChange={set('signTo')} title="자서일 까지" /></Field>
      </div>
      <div className="grid2">
        <Field label="실행일 부터"><DateInput value={f.execFrom} holidays={ctx.holidays} onChange={set('execFrom')} title="실행일 부터" /></Field>
        <Field label="실행일 까지"><DateInput value={f.execTo} min={f.execFrom || undefined} holidays={ctx.holidays} onChange={set('execTo')} title="실행일 까지" /></Field>
      </div>
      <MoneyInput label="금액 이상" value={f.minAmt} onChange={set('minAmt')} />
      <MoneyInput label="금액 이하" value={f.maxAmt} onChange={set('maxAmt')} />
      <label className="check"><input type="checkbox" checked={f.alertOnly} onChange={(e) => setF({ ...f, alertOnly: e.target.checked })} /> 조치가 필요한 건만 (확인필요·실행 미보고·이월·한도 초과)</label>
    </Modal>
  );
}
