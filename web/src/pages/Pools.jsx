import { useState } from 'react';
import DateInput from '../components/DateInput';
import { supabase, errText } from '../lib/supabase';
import { short, won } from '../lib/money';
import { periodText, isOpen, today } from '../lib/pools';
import { Modal, Field, MoneyInput, SaveButton, ErrorBox, Segmented, Empty } from '../components/ui';

export default function Pools({ ctx }) {
  const { pools } = ctx;
  const [showClosed, setShowClosed] = useState(false);
  const [create, setCreate] = useState(null); // { parent } | {}
  const [detail, setDetail] = useState(null);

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
            <strong>{short(p.remaining_amount)}</strong>
          </div>
          <div className="bar thin"><div style={{ width: `${pct}%` }} /></div>
          <div className="muted tiny">
            {p.id} · {periodText(p)} · {p.loan_type} · 배정 {short(p.amount)} · 사용 {short(p.used_amount)}
            {p.per_person_cap ? ` · 개인상한 ${short(p.per_person_cap)}` : ''}
          </div>
        </div>
        {kids(p.id).map((k) => <Node key={k.id} p={k} depth={depth + 1} />)}
      </>
    );
  };

  return (
    <div className="page">
      <div className="toolbar">
        <button className="btn primary" onClick={() => setCreate({})}>+ 법인 한도 등록</button>
        <label className="check"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> 지난 한도 보기</label>
      </div>
      {!roots.length && <Empty>등록된 한도가 없습니다. 은행에서 받은 법인 한도부터 등록하세요.</Empty>}
      {roots.map((r) => (
        <section className="card tree" key={r.id}><Node p={r} depth={0} /></section>
      ))}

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

function PoolDetail({ ctx, pool, onClose, onAddChild }) {
  const { members, groupMembers, apps } = ctx;
  const [err, setErr] = useState('');
  const [closeDate, setCloseDate] = useState(today());
  const [confirmClose, setConfirmClose] = useState(false);
  const inGroup = new Set(groupMembers.filter((g) => g.pool_id === pool.id).map((g) => g.member_id));
  const [picked, setPicked] = useState(inGroup);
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
        <dt>배정</dt><dd>{won(pool.amount)}</dd>
        <dt>사용</dt><dd>{won(pool.used_amount)}</dd>
        <dt>잔여</dt><dd><strong>{won(pool.remaining_amount)}</strong></dd>
        <dt>배분 / 상한</dt><dd>{pool.allocation}{pool.per_person_cap ? ` · ${won(pool.per_person_cap)}` : ''}</dd>
        {pool.memo && <><dt>메모</dt><dd>{pool.memo}</dd></>}
      </dl>
      <div className="muted small">이 한도로 직접 들어온 신청 {holding.length}건</div>

      {pool.level === '그룹' && (
        <>
          <h4 className="sub-title">그룹 대상자 ({picked.size}명)</h4>
          <div className="pick-list">
            {members.filter((m) => m.status !== '퇴사').map((m) => (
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
          </div>
          <SaveButton onSave={saveGroup} className="block" />
        </>
      )}

      {!pool.closed_at && (
        <>
          <h4 className="sub-title">조기 종료</h4>
          <div className="muted tiny">은행 통보로 한도가 바뀌면 이 한도를 닫고 새 한도를 등록하세요. 종료일 전날까지 실행되는 건만 이 한도를 씁니다.</div>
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
