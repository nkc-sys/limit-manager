import { useEffect, useState } from 'react';
import DateInput from '../components/DateInput';
import { supabase, errText } from '../lib/supabase';
import { short, won, dateTimeSec } from '../lib/money';
import { periodText, isOpen, today, isNewbie, isReleased } from '../lib/pools';
import { Modal, Field, MoneyInput, SaveButton, ErrorBox, Segmented, Empty } from '../components/ui';
import AllocationWizard from '../components/AllocationWizard';

export default function Pools({ ctx }) {
  const { pools } = ctx;
  const [showClosed, setShowClosed] = useState(false);
  const [create, setCreate] = useState(null); // { parent } | {}
  const [detail, setDetail] = useState(null);
  const [wizard, setWizard] = useState(false);
  const [openKids, setOpenKids] = useState({});
  const [roundErr, setRoundErr] = useState('');

  const visible = pools.filter((p) => showClosed || isOpen(p));
  const roots = visible.filter((p) => p.level === '법인').sort((a, b) => b.start_date.localeCompare(a.start_date));
  const kids = (id) => visible.filter((p) => p.parent_id === id);

  const Node = ({ p, depth }) => {
    const pct = p.amount > 0 ? Math.min(100, (Number(p.used_amount) / Number(p.amount)) * 100) : 0;
    return (
      <>
        <div className={`tree-node d${depth}`} onClick={() => setDetail(p)}>
          <div className="card-row">
            <div className="pool-name"><span className={`lv lv-${p.level}`}>{p.level}</span>{p.name}</div>
            {isReleased(p) ? <span className="chip released">법인 반납</span> : <strong>{short(p.remaining_amount)}</strong>}
          </div>
          <div className="bar thin"><div style={{ width: `${pct}%` }} /></div>
          <div className="muted tiny">
            {p.id} · {periodText(p)} · {p.loan_type} · 배정 {p.initial_amount != null && Number(p.initial_amount) !== Number(p.amount)
              ? <b className="adj">{short(p.initial_amount)} → {short(p.amount)} ({hm(p.adjusted_at).split(' ')[0]} 조정)</b>
              : short(p.amount)} · 사용 {short(p.used_amount)}
            {p.per_person_cap ? ` · 개인상한 ${short(p.per_person_cap)}` : ''}
            {p.common_amount != null && ` · 공용 몫 ${short(Math.max(0, Number(p.common_amount)))}`}
            {isReleased(p) && ` · ${hm(p.released_at)} 반납 ${short(p.released_amount || 0)}`}
            {!isReleased(p) && p.release_at && ` · 반납 예정 ${hm(p.release_at)}`}
          </div>
        </div>
        {(() => {
          const ks = kids(p.id);
          // 하위가 많으면(개인풀 등) 접어서 요약만
          const many = ks.length > 6;
          const shown = many && !openKids[p.id] ? ks.filter((k) => k.level === '그룹') : ks;
          const folded = ks.filter((k) => !shown.includes(k));
          return (
            <>
              {shown.map((k) => <Node key={k.id} p={k} depth={depth + 1} />)}
              {many && (
                <button type="button" className={`tree-fold d${depth + 1}`} onClick={() => setOpenKids({ ...openKids, [p.id]: !openKids[p.id] })}>
                  {openKids[p.id] ? '접기 ▲' : `${folded[0]?.level || '하위'}풀 ${folded.length}개 · 배정 ${short(folded.reduce((s, k) => s + Number(k.amount), 0))} · 사용 ${short(folded.reduce((s, k) => s + Number(k.used_amount), 0))} 펼치기 ▼`}
                </button>
              )}
            </>
          );
        })()}
      </>
    );
  };

  const delRound = async (r) => {
    setRoundErr('');
    const { error } = await supabase.rpc('delete_allocation_round', { p_round: r.id });
    if (error) setRoundErr(errText(error)); else ctx.reload();
  };
  const rounds = (ctx.rounds || []).slice().sort((a, b) => b.month.localeCompare(a.month));

  return (
    <div className="page">
      <div className="toolbar">
        <button className="btn primary" onClick={() => setWizard(true)}>+ 한도 등록</button>
        <button className="btn" onClick={() => setCreate({})}>직접 등록</button>
        <label className="check"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> 지난 한도 보기</label>
      </div>
      {rounds.length > 0 && (
        <section className="card compact">
          <div className="plan-title">배정 회차</div>
          {rounds.slice(0, 6).map((r) => (
            <div key={r.id} className="card-row small">
              <span>{r.name} · {r.period_type} · {r.pool_type}{Number(r.newbie_pct) ? ` · 신입 ${Number(r.newbie_pct)}%` : ''}</span>
              <button className="btn danger" onClick={() => delRound(r)}>취소</button>
            </div>
          ))}
          <ErrorBox text={roundErr} />
        </section>
      )}
      {!roots.length && <Empty>등록된 한도가 없습니다. 은행에서 받은 법인 한도부터 등록하세요.</Empty>}
      {roots.map((r) => (
        <section className="card tree" key={r.id}><Node p={r} depth={0} /></section>
      ))}

      {wizard && <AllocationWizard ctx={ctx} onClose={() => setWizard(false)} />}
      {create && <CreatePool ctx={ctx} parent={create.parent} onClose={() => setCreate(null)} />}
      {detail && (
        <PoolDetail ctx={ctx} pool={detail} onClose={() => setDetail(null)}
                    onAddChild={() => { setCreate({ parent: detail }); setDetail(null); }} />
      )}
    </div>
  );
}

function CreatePool({ ctx, parent, onClose }) {
  const { teams, members } = ctx;
  const [level, setLevel] = useState(parent ? '팀' : '법인');
  const [loanType, setLoanType] = useState(parent ? (parent.loan_type === '통합' ? '통합' : parent.loan_type) : '통합');
  const [name, setName] = useState('');
  const [amount, setAmount] = useState(null);
  const [start, setStart] = useState(parent?.start_date || today());
  const [end, setEnd] = useState(parent?.end_date || '');
  const [teamId, setTeamId] = useState('');
  const [memberId, setMemberId] = useState('');
  const [allocation, setAllocation] = useState('선착순');
  const [cap, setCap] = useState(null);
  const [memo, setMemo] = useState('');
  const [err, setErr] = useState('');

  const save = async () => {
    setErr('');
    if (!name.trim()) { setErr('한도 이름을 입력해 주세요.'); return false; }
    if (!amount) { setErr('금액을 입력해 주세요.'); return false; }
    if (!start || !end) { setErr('기간을 입력해 주세요.'); return false; }
    if (level === '팀' && !teamId) { setErr('팀을 선택해 주세요.'); return false; }
    if (level === '개인' && !memberId) { setErr('상담사를 선택해 주세요.'); return false; }
    const { error } = await supabase.rpc('create_limit_pool', {
      p_level: level, p_loan_type: loanType, p_name: name.trim(), p_amount: amount,
      p_start: start, p_end: end, p_parent: parent?.id || null,
      p_team_id: level === '팀' ? Number(teamId) : null,
      p_member_id: level === '개인' ? memberId : null,
      p_allocation: allocation, p_per_person_cap: cap || null, p_memo: memo || null,
    });
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };

  return (
    <Modal title={parent ? `하위 한도 추가 — ${parent.name}` : '법인 한도 등록'} onClose={onClose}
           footer={<><button className="btn" onClick={onClose}>닫기</button><SaveButton onSave={save} onDone={onClose} /></>}>
      {parent && (
        <>
          <Field label="구분"><Segmented options={['팀', '그룹', '개인']} value={level} onChange={setLevel} /></Field>
          <div className="muted tiny">상위 잔여 {won(parent.remaining_amount)} · 기간 {periodText(parent)}</div>
        </>
      )}
      <Field label="대출 종류">
        <Segmented options={parent && parent.loan_type !== '통합' ? [parent.loan_type] : ['통합', '담보', '전세']}
                   value={loanType} onChange={setLoanType} />
      </Field>
      <Field label="한도 이름">
        <input value={name} onChange={(e) => setName(e.target.value)}
               placeholder={parent ? '예: 빅뱅팀 1월' : '예: 2027년 1월 국민은행 법인한도'} />
      </Field>
      {level === '팀' && parent && (
        <Field label="팀">
          <select value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">선택</option>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
      )}
      {level === '개인' && (
        <Field label="상담사">
          <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
            <option value="">선택</option>
            {members.filter((m) => m.status !== '퇴사').map((m) => <option key={m.id} value={m.id}>{m.name} ({m.member_code})</option>)}
          </select>
        </Field>
      )}
      <MoneyInput label="배정 금액" value={amount} onChange={setAmount} />
      <div className="grid2">
        <Field label="시작일"><DateInput value={start} min={parent?.start_date} max={parent?.end_date} holidays={ctx.holidays} onChange={setStart} title="시작일" /></Field>
        <Field label="종료일"><DateInput value={end} min={start} max={parent?.end_date} holidays={ctx.holidays} onChange={setEnd} title="종료일" /></Field>
      </div>
      <Field label="배분 방식">
        <Segmented options={['선착순', '균등', '실적차등', '혼합']} value={allocation} onChange={setAllocation} />
      </Field>
      <MoneyInput label="개인 상한 (없으면 비워 두세요)" value={cap} onChange={setCap} />
      <Field label="메모"><input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="은행 통보 내용 등" /></Field>
      {level === '그룹' && <div className="muted tiny">그룹 대상자 명단은 저장 후 한도를 눌러 지정합니다.</div>}
      <ErrorBox text={err} />
    </Modal>
  );
}

// 5/14 15:00 형식
const hm = (ts) => { const t = dateTimeSec(ts); return t ? `${Number(t.slice(5, 7))}/${Number(t.slice(8, 10))} ${t.slice(11, 16)}` : ''; };

// 한도 변경 이력 (변경 기록에서 이 한도에 관한 것만 시간순으로 쌓아 보여 줌)
function PoolHistory({ pool }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    let alive = true;
    supabase.from('audit_log').select('id, action, actor_name, old_data, new_data, changed_at')
      .eq('table_name', 'limit_pools').eq('row_key', pool.id).order('changed_at', { ascending: true })
      .then(({ data }) => { if (alive) setRows(data || []); });
    return () => { alive = false; };
  }, [pool.id, pool.amount, pool.released_at, pool.closed_at]);
  if (!rows) return <div className="muted tiny">불러오는 중…</div>;
  const items = [];
  rows.forEach((r) => {
    const o = r.old_data || {}; const n = r.new_data || {};
    if (r.action === 'INSERT') items.push({ r, what: '등록', text: won(n.amount) });
    if (r.action === 'UPDATE') {
      if (String(o.amount) !== String(n.amount)) items.push({ r, what: '한도 조정', text: `${won(o.amount)} → ${won(n.amount)}` });
      if (!o.released_at && n.released_at) items.push({ r, what: '법인 반납', text: `남은 ${won(n.released_amount || 0)}` });
      if (!o.closed_at && n.closed_at) items.push({ r, what: '조기 종료', text: `${n.closed_at}부터` });
      if (o.closed_at && !n.closed_at) items.push({ r, what: '종료 취소', text: '' });
    }
  });
  if (!items.length) return <div className="muted tiny">변경 기록이 없습니다.</div>;
  return (
    <ol className="pool-hist">
      {items.map((it, i) => (
        <li key={`${it.r.id}-${i}`}>
          <span className="tnum muted tiny">{dateTimeSec(it.r.changed_at)}</span>
          <div><strong>{it.what}</strong> {it.text}</div>
          <span className="muted tiny">{it.r.actor_name || ''}</span>
        </li>
      ))}
    </ol>
  );
}

function PoolDetail({ ctx, pool, onClose, onAddChild }) {
  const { members, groupMembers, apps } = ctx;
  const [err, setErr] = useState('');
  const [closeDate, setCloseDate] = useState(today());
  const [confirmClose, setConfirmClose] = useState(false);
  const inGroup = new Set(groupMembers.filter((g) => g.pool_id === pool.id).map((g) => g.member_id));
  const [picked, setPicked] = useState(inGroup);
  const [kw, setKw] = useState('');
  const [onlyPicked, setOnlyPicked] = useState(false);
  const active = members.filter((m) => m.status !== '퇴사');
  const pickable = active.filter((m) => (!onlyPicked || picked.has(m.id))
    && (!kw.trim() || `${m.name}${ctx.teamName(m.team_id) || ''}`.includes(kw.trim())));
  const newbies = active.filter((m) => m.status === '재직' && m.role !== 'viewer' && isNewbie(m, today()));
  const holding = apps.filter((a) => a.pool_id === pool.id && ['확정', '확인필요', '자서완료', '실행'].includes(a.status));

  const saveGroup = async () => {
    setErr('');
    const add = [...picked].filter((id) => !inGroup.has(id)).map((id) => ({ pool_id: pool.id, member_id: id }));
    const del = [...inGroup].filter((id) => !picked.has(id));
    if (add.length) {
      const { error } = await supabase.from('limit_group_members').insert(add);
      if (error) { setErr(errText(error)); return false; }
    }
    if (del.length) {
      const { error } = await supabase.from('limit_group_members').delete().eq('pool_id', pool.id).in('member_id', del);
      if (error) { setErr(errText(error)); return false; }
    }
    ctx.reload();
    return true;
  };

  const doClose = async () => {
    const { error } = await supabase.rpc('close_limit_pool', { p_pool: pool.id, p_closed_at: closeDate });
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };

  return (
    <Modal title={`[${pool.level}] ${pool.name}`} onClose={onClose}
           footer={pool.level !== '개인' ? <button className="btn primary" onClick={onAddChild}>+ 하위 한도 추가</button> : null}>
      <dl className="kv">
        <dt>한도번호</dt><dd>{pool.id}</dd>
        <dt>기간</dt><dd>{periodText(pool)}</dd>
        <dt>배정</dt><dd>{won(pool.amount)}{pool.initial_amount != null && Number(pool.initial_amount) !== Number(pool.amount) && <div className="muted tiny">처음 {won(pool.initial_amount)} · {dateTimeSec(pool.adjusted_at)} 조정</div>}</dd>
        <dt>사용</dt><dd>{won(pool.used_amount)}</dd>
        <dt>잔여</dt><dd><strong>{won(pool.remaining_amount)}</strong></dd>
        {pool.common_amount != null && <><dt>공용 몫</dt><dd>{won(Math.max(0, Number(pool.common_amount)))}</dd></>}
        {pool.career_only && <><dt>대상</dt><dd>경력 (자서일 기준 입사 1년 이상)</dd></>}
        {isReleased(pool) && <><dt>법인 반납</dt><dd>{dateTimeSec(pool.released_at)} · {won(pool.released_amount || 0)}</dd></>}
        {!isReleased(pool) && pool.release_at && <><dt>반납 예정</dt><dd>{dateTimeSec(pool.release_at).slice(0, 16)}</dd></>}
        <dt>배분 / 상한</dt><dd>{pool.allocation}{pool.per_person_cap ? ` · ${won(pool.per_person_cap)}` : ''}</dd>
        {pool.memo && <><dt>메모</dt><dd>{pool.memo}</dd></>}
      </dl>
      <div className="muted small">이 한도로 직접 들어온 신청 {holding.length}건</div>

      <h4 className="sub-title">한도 변경 이력</h4>
      <PoolHistory pool={pool} />

      {pool.level === '그룹' && pool.newbie_only && (
        <>
          <h4 className="sub-title">대상자: 신입 자동 ({newbies.length}명)</h4>
          <div className="muted tiny">신입 전용 풀은 명단을 따로 지정하지 않습니다. 신청할 때 자서일 기준 입사 1년 미만이면 자동으로 쓸 수 있어요. 아래는 오늘 기준 신입입니다.</div>
          <div className="pick-list">
            {newbies.length ? newbies.map((m) => (
              <div key={m.id} className="check">{m.name} <span className="muted tiny">{ctx.teamName(m.team_id)} · 입사 {m.join_date}</span></div>
            )) : <div className="check muted">오늘 기준 신입이 없습니다.</div>}
          </div>
        </>
      )}
      {pool.level === '그룹' && pool.career_only && (
        <>
          <h4 className="sub-title">대상자: 경력 자동 ({active.length - newbies.length}명)</h4>
          <div className="muted tiny">경력 그룹은 명단을 따로 지정하지 않습니다. 자서일 기준 입사 1년 이상이면 자동으로 쓸 수 있어요. 팀풀·개인풀은 이 그룹 아래에 있습니다.</div>
        </>
      )}
      {pool.level === '그룹' && !pool.newbie_only && !pool.career_only && (
        <>
          <h4 className="sub-title">그룹 대상자 ({picked.size}명)</h4>
          <div className="row-gap">
            <input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="이름·팀 검색" />
            <label className="check" style={{ whiteSpace: 'nowrap' }}><input type="checkbox" checked={onlyPicked} onChange={(e) => setOnlyPicked(e.target.checked)} /> 선택만</label>
          </div>
          <div className="pick-list">
            {pickable.map((m) => (
              <label key={m.id} className="check">
                <input type="checkbox" checked={picked.has(m.id)}
                       onChange={(e) => {
                         const n = new Set(picked);
                         e.target.checked ? n.add(m.id) : n.delete(m.id);
                         setPicked(n);
                       }} />
                {m.name} <span className="muted tiny">{ctx.teamName(m.team_id)} · 입사 {m.join_date || '-'}</span>
              </label>
            ))}
            {!pickable.length && <div className="check muted">해당하는 사람이 없습니다.</div>}
          </div>
          <SaveButton onSave={saveGroup} className="block" />
        </>
      )}

      {!pool.closed_at && <Rebalance ctx={ctx} pool={pool} onDone={onClose} />}

      {!pool.closed_at && (
        <>
          <h4 className="sub-title">조기 종료</h4>
          <div className="muted tiny">은행 통보로 한도가 바뀌면 이 한도를 닫고 새 한도를 등록하세요. 종료일 전날까지 자서하는 건만 이 한도를 씁니다. 금액만 바뀌면 위의 한도 조정을 쓰세요.</div>
          <div className="row-gap">
            <DateInput value={closeDate} min={pool.start_date} max={pool.end_date} holidays={ctx.holidays} onChange={setCloseDate} title="조기 종료일" />
            {!confirmClose
              ? <button className="btn danger" onClick={() => setConfirmClose(true)}>종료하기</button>
              : <SaveButton label="정말 종료" doneLabel="✓ 종료 완료" onSave={doClose} onDone={onClose} />}
          </div>
        </>
      )}
      <ErrorBox text={err} />
    </Modal>
  );
}

// 한도 조정: 금액을 바꾸면 넘치는 건을 다음 기간으로 이월 (미리보기 → 확정)
function Rebalance({ ctx, pool, onDone }) {
  const [amount, setAmount] = useState(null);
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  const run = async (dry) => {
    setErr(''); setBusy(true);
    const { data, error } = await supabase.rpc('rebalance_pool', {
      p_pool: pool.id, p_new_amount: amount, p_dry_run: dry, p_reason: reason || null,
    });
    setBusy(false);
    if (error) { setErr(errText(error)); return; }
    if (dry) setPlan(data); else { setDone(data); setPlan(null); ctx.reload(); }
  };

  const flat = (r, out = []) => { if (!r) return out; out.push(r); (r.cascades || []).forEach((c) => flat(c, out)); return out; };
  const steps = flat(plan);
  const totalCarried = steps.reduce((n, r) => n + (r.carried?.length || 0), 0);
  const unresolved = steps.flatMap((r) => r.unresolved || []);

  return (
    <>
      <h4 className="sub-title">한도 조정</h4>
      <div className="muted tiny">
        은행 통보로 한도가 바뀌면 새 금액을 넣고 시뮬레이션하세요. 넘치는 건은 실행일이 빠른 건부터 남기고, 나머지는 다음 기간의 첫 영업일로 이월합니다.
        이월하면 자서 기준을 못 맞추는 건은 남기고, 대신 실행일 여유가 큰 건을 비슷한 금액으로 골라 이월해요.
      </div>
      <MoneyInput label={`새 한도 금액 (현재 ${won(pool.amount)})`} value={amount}
                  onChange={(v) => { setAmount(v); setPlan(null); }} />
      <Field label="사유"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 국민은행 통보 12/9" /></Field>
      <ErrorBox text={err} />
      <button className="btn block" disabled={busy || amount === null} onClick={() => run(true)}>
        {busy && !plan ? '계산 중…' : '시뮬레이션'}
      </button>

      {plan && (
        <div className="plan">
          <div className={`window-box ${unresolved.length ? 'bad' : ''}`}>
            <span>
              <strong>{won(plan.old_amount)} → {won(plan.new_amount)}</strong><br />
              이미 자서 {short(plan.fixed)} · 남김 {plan.kept.length}건 {short(plan.kept_sum)} · 이월 {totalCarried}건
              {plan.cascades.length > 0 && ' (다음 기간 연쇄 이월 포함)'}
              {unresolved.length > 0 && <><br />해소 못 한 건 {unresolved.length}건 — 직접 조정이 필요합니다.</>}
            </span>
          </div>
          {steps.map((r) => (
            <div key={r.pool} className="plan-step">
              <div className="plan-title">[{r.pool_name}] {r.carried.length ? `${r.carried.length}건 이월` : '이월 없음'}{r.over > 0 ? ` · ${short(r.over)} 초과 남음` : ''}</div>
              {r.carried.map((c) => (
                <div key={c.id} className="plan-row">
                  <span>{c.app_no} · {c.member}</span>
                  <span>{short(c.amount)}</span>
                  <span className="muted tiny">자서 {c.sign.slice(5)} → <strong>{c.to_sign.slice(5)}</strong> · {c.to_pool_name} · 실행 {c.exec.slice(5)}</span>
                </div>
              ))}
              {r.swaps.map((w) => (
                <div key={w.stay.id} className="plan-row swap">
                  <span>교체: {w.stay.app_no} · {w.stay.member} {short(w.stay.amount)} 남김</span>
                  <span className="muted tiny">({w.why}) 대신 {w.instead.map((x) => `${x.app_no} ${short(x.amount)}`).join(', ')} 이월</span>
                </div>
              ))}
              {r.unresolved.map((u) => (
                <div key={u.id} className="plan-row bad">
                  <span>해소 불가: {u.app_no} · {u.member} {short(u.amount)}</span>
                  <span className="muted tiny">{u.why}</span>
                </div>
              ))}
            </div>
          ))}
          <SaveButton label="이대로 확정" doneLabel="✓ 조정 완료" onSave={async () => { await run(false); return true; }} className="block" />
        </div>
      )}
      {done && <div className="ok-box">✓ 조정 완료 · 이월 {flat(done).reduce((n, r) => n + r.carried.length, 0)}건. 상담사 화면에 이월 안내가 표시됩니다.</div>}
    </>
  );
}
