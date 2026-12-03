import { useEffect, useState } from 'react';
import DateInput from './DateInput';
import { supabase, errText } from '../lib/supabase';
import { won, hangul } from '../lib/money';
import { appAlert, signWindow, today, myPools, usable, lastDay, execDayProblem, prevNextBusinessDay, productCap } from '../lib/pools';
import { short } from '../lib/money';
import { Modal, StatusChip, ErrorBox, Empty, Field, Segmented, ExecDayWarning, MoneyInput } from './ui';
import { addressTitle, addressDetail } from './AddressInput';

// 신청 목록 + 상세 팝업(보고·일정변경·반납·이력)
const md = (d) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '');

export default function AppList({ ctx, list, mode, view = 'card' }) {
  const [openId, setOpenId] = useState(null);
  const open = list.find((a) => a.id === openId) || ctx.apps.find((a) => a.id === openId);
  if (!list.length) return <Empty>해당하는 신청이 없습니다.</Empty>;
  if (view === 'table') {
    const admin = mode === 'admin';
    return (
      <>
        <div className="table-wrap">
          <table className="app-table">
            <thead>
              <tr>
                <th className="sticky-col">고객</th>
                <th className="num">금액</th><th>상태</th><th>자서일</th><th>실행일</th><th>종류</th>
                {admin && <th>팀</th>}
                {admin && <th>상담사</th>}
                <th>물건지</th><th>신청번호</th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => {
                const al = appAlert(a, ctx.holidaySet, ctx.productLimits);
                return (
                  <tr key={a.id} className={al ? `al-${al.level}` : ''} onClick={() => setOpenId(a.id)} title={al?.text || ''}>
                    <td className="sticky-col"><strong>{a.customer_name}</strong>{al && <span className={`dot ${al.level}`} />}</td>
                    <td className="num">{won(a.amount)}</td>
                    <td><StatusChip status={a.status} /></td>
                    <td>{md(a.sign_date)}</td>
                    <td>{md(a.exec_date)}</td>
                    <td>{a.loan_type}</td>
                    {admin && <td>{a.team_name}</td>}
                    {admin && <td>{a.member_name}</td>}
                    <td className="muted">{a.addr_bname ? `${a.addr_sigungu || ''} ${a.addr_bname}` : ''}</td>
                    <td className="muted">{a.app_no}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {open && <AppDetail ctx={ctx} app={open} onClose={() => setOpenId(null)} />}
      </>
    );
  }
  return (
    <>
      {list.map((a) => {
        const al = appAlert(a, ctx.holidaySet, ctx.productLimits);
        return (
          <article className={`card compact clickable ${al ? `al-${al.level}` : ''}`} key={a.id} onClick={() => setOpenId(a.id)}>
            <div className="card-row">
              <div>
                <div><strong>{a.customer_name}</strong> <span className="muted small">{a.app_no}</span></div>
                <div className="muted small">
                  {mode === 'admin' && <>{a.team_name} · {a.member_name} · </>}
                  {a.loan_type} · 자서 {a.sign_date} · 실행 {a.exec_date}
                </div>
                {a.addr_bname && <div className="muted tiny">{addressTitle(a)} {addressDetail(a)}</div>}
                {al && <div className={`alert-line ${al.level}`}>{al.text}</div>}
              </div>
              <div className="right">
                <StatusChip status={a.status} />
                <div className="amount">{won(a.amount)}</div>
              </div>
            </div>
          </article>
        );
      })}
      {open && <AppDetail ctx={ctx} app={open} onClose={() => setOpenId(null)} />}
    </>
  );
}

const RETURN_REASONS = ['고객 취소', '부결', '타사 진행', '중복 신청', '기타'];

function AppDetail({ ctx, app, onClose }) {
  const { me, pools, products } = ctx;
  const [hist, setHist] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [doneMsg, setDoneMsg] = useState('');
  const [sub, setSub] = useState(null); // 'resched' | 'return' | 'restore'

  useEffect(() => {
    supabase.from('application_history').select('*').eq('application_id', app.id).order('id')
      .then(({ data }) => setHist(data || []));
  }, [app.id, app.status, app.sign_date]);

  const isAdmin = me.role === 'admin';
  const mine = isAdmin || app.member_id === me.id;
  const canSign = mine && ['확정', '확인필요'].includes(app.status);
  const canExec = mine && app.status === '자서완료';
  const own = app.member_id === me.id;
  const canResched = mine && ['확정', '확인필요'].includes(app.status) && ((isAdmin && !own) || app.reschedule_count < 2);
  const canReturn = mine && ['확정', '확인필요', '자서완료'].includes(app.status);
  const canRestore = isAdmin && !own && ['반납', '자동반납'].includes(app.status);

  const run = async (action, reason, signedAmount) => {
    setErr(''); setBusy(action);
    const { error } = await supabase.rpc('report_application', {
      p_app_id: app.id, p_action: action, p_reason: reason || null, p_signed_amount: signedAmount ?? null,
    });
    setBusy('');
    if (error) { setErr(errText(error)); return false; }
    setDoneMsg(`✓ ${action} 완료`);
    ctx.reload();
    return true;
  };

  const pool = pools.find((p) => p.id === app.pool_id);
  const prod = products.find((p) => p.id === app.product_id);
  const al = appAlert(app, ctx.holidaySet, ctx.productLimits);

  return (
    <Modal title={`${app.customer_name} · ${app.app_no}`} onClose={onClose}
           footer={(canSign || canExec || canResched || canReturn || canRestore) ? <>
             {canSign && <button className="btn primary" disabled={!!busy} onClick={() => setSub('sign')}>자서 완료</button>}
             {canExec && <button className="btn primary" disabled={!!busy} onClick={() => run('실행')}>{busy === '실행' ? '처리 중…' : '실행 완료'}</button>}
             {canResched && <button className="btn" onClick={() => setSub('resched')}>일정 변경</button>}
             {canReturn && <button className="btn danger" onClick={() => setSub('return')}>반납</button>}
             {canRestore && <button className="btn" onClick={() => setSub('restore')}>복구</button>}
           </> : null}>
      <div className="center"><StatusChip status={app.status} /></div>
      {al && <div className={`alert-line ${al.level} center`}>{al.text}</div>}
      <p className="big-amount">{won(app.amount)}</p>
      <p className="muted center">{hangul(app.amount)}</p>
      {app.reserved_amount && Number(app.reserved_amount) !== Number(app.amount) && (
        <p className="muted small center">예약 {won(app.reserved_amount)} → 자서 {won(app.amount)} ({won(app.reserved_amount - app.amount)} 반환)</p>
      )}
      <dl className="kv">
        <dt>상담사</dt><dd>{app.member_name} ({app.team_name || '팀 없음'})</dd>
        <dt>물건지</dt><dd>{app.addr_bname ? `${addressTitle(app)} ${addressDetail(app)}` : '-'}{app.addr_road && <div className="muted tiny">{app.addr_road}</div>}</dd>
        <dt>한도</dt><dd>{pool ? `[${pool.level}] ${pool.name}` : app.pool_id}</dd>
        <dt>상품</dt><dd>{prod ? `[${prod.loan_type}] ${prod.name}` : app.loan_type}</dd>
        <dt>자서 예정일</dt><dd>{app.sign_date}</dd>
        <dt>실행 예정일</dt><dd>{app.exec_date}</dd>
        <dt>일정 변경</dt><dd>{app.reschedule_count}회{app.reschedule_count >= 2 && (!isAdmin || own) ? (own && isAdmin ? ' (본인 건은 대표에게 요청)' : ' (더 바꾸려면 센터장 요청)') : ''}</dd>
      </dl>
      <ErrorBox text={err} />
      {doneMsg && <div className="ok-box">{doneMsg}</div>}

      <h4 className="sub-title">처리 이력</h4>
      <ul className="timeline">
        {(hist || []).map((h) => (
          <li key={h.id}>
            <strong>{h.action}</strong> · {h.actor_name}
            <span className="muted tiny"> {new Date(h.created_at).toLocaleString('ko-KR')}</span>
            {h.reason && <div className="muted small">{h.reason}</div>}
          </li>
        ))}
      </ul>

      {sub === 'sign' && <SignReport app={app} onClose={() => setSub(null)}
                                     onConfirm={async (amt) => { const ok = await run('자서완료', null, amt); if (ok) setSub(null); return ok; }} />}
      {sub === 'resched' && <Reschedule ctx={ctx} app={app} prod={prod} onClose={() => setSub(null)}
                                        onDone={() => { setSub(null); setDoneMsg('✓ 일정 변경 완료'); ctx.reload(); }} />}
      {sub === 'return' && <ReasonModal title="한도 반납" reasons={RETURN_REASONS} danger confirm="반납하기"
                                        note="반납하면 한도가 바로 다른 상담사에게 열립니다."
                                        onClose={() => setSub(null)}
                                        onConfirm={async (r) => { const ok = await run('반납', r); if (ok) setSub(null); return ok; }} />}
      {sub === 'restore' && <ReasonModal title="반납 건 복구" reasons={['반납 착오', '자서 확인됨', '기타']} confirm="복구하기"
                                         note="잔여 한도가 있어야 복구됩니다."
                                         onClose={() => setSub(null)}
                                         onConfirm={async (r) => {
                                           setErr('');
                                           const { error } = await supabase.rpc('admin_restore', { p_app_id: app.id, p_reason: r });
                                           if (error) { setErr(errText(error)); return false; }
                                           setSub(null); setDoneMsg('✓ 복구 완료'); ctx.reload(); return true;
                                         }} />}
    </Modal>
  );
}

function ReasonModal({ title, reasons, note, confirm, danger, onClose, onConfirm }) {
  const [pick, setPick] = useState(reasons[0]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const reason = pick === '기타' ? text.trim() : (text.trim() ? `${pick} · ${text.trim()}` : pick);
  return (
    <Modal title={title} onClose={onClose}
           footer={<>
             <button className="btn" onClick={onClose}>닫기</button>
             <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy || !reason}
                     onClick={async () => { setBusy(true); await onConfirm(reason); setBusy(false); }}>
               {busy ? '처리 중…' : confirm}
             </button>
           </>}>
      <Field label="사유"><Segmented options={reasons} value={pick} onChange={setPick} /></Field>
      <Field label={pick === '기타' ? '사유 (필수)' : '메모 (선택)'}>
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      {note && <div className="muted tiny">{note}</div>}
    </Modal>
  );
}

const RESCHED_REASONS = ['고객 사정', '서류 미비', '은행·심사', '기타'];

function Reschedule({ ctx, app, prod, onClose, onDone }) {
  const [exec, setExec] = useState(app.exec_date);
  const [sign, setSign] = useState(app.sign_date >= today() ? app.sign_date : today());
  const [pick, setPick] = useState(RESCHED_REASONS[0]);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const owner = ctx.members.find((m) => m.id === app.member_id) || ctx.me;
  const win = signWindow(exec, prod, ctx.holidaySet);
  const signBad = win && (sign < (win.from || '0000') || sign > win.to);
  const execBad = execDayProblem(exec, ctx.holidays);
  const capRow = productCap(ctx.productLimits, app.product_id, sign);
  const overCap = capRow?.max_amount && Number(app.amount) > capRow.max_amount;
  const cur = ctx.pools.find((p) => p.id === app.pool_id);
  // 한도 차감은 자서일 기준: 자서일이 지금 한도 기간을 벗어나면 옮겨 갈 한도를 고름
  const inCur = cur && sign >= cur.start_date && sign <= lastDay(cur);
  // 실행일이 지금 한도 기간을 벗어나면 옮겨 갈 한도를 고름
  const candidates = inCur ? [] : myPools(ctx.pools, owner, ctx.groupMembers)
    .filter((p) => sign >= p.start_date && sign <= lastDay(p) && (p.loan_type === '통합' || p.loan_type === app.loan_type));
  const [newPool, setNewPool] = useState('');
  const reason = pick === '기타' ? text.trim() : (text.trim() ? `${pick} · ${text.trim()}` : pick);

  const save = async () => {
    setErr('');
    if (execBad) return setErr(`실행 예정일은 영업일이어야 합니다 (${execBad}).`);
    if (overCap) return setErr(`자서일(${sign}) 기준 1건 최대 ${won(capRow.max_amount)}까지만 가능합니다. 자서일을 앞당겨 주세요.`);
    if (signBad) return setErr(`자서 예정일은 ${win.from || ''} ~ ${win.to} 사이여야 합니다. 실행일을 늦추면 범위가 넓어집니다.`);
    if (!inCur && !newPool) return setErr('자서일이 지금 한도 기간을 벗어납니다. 옮겨 갈 한도를 선택해 주세요.');
    if (!reason) return setErr('사유를 입력해 주세요.');
    setBusy(true);
    const { error } = await supabase.rpc('reschedule_application', {
      p_app_id: app.id, p_sign: sign, p_exec: exec, p_reason: reason, p_new_pool: inCur ? null : newPool,
    });
    setBusy(false);
    if (error) return setErr(errText(error));
    onDone();
  };

  return (
    <Modal title="일정 변경" onClose={onClose}
           footer={<>
             <button className="btn" onClick={onClose}>닫기</button>
             <button className="btn primary" disabled={busy || signBad || !!execBad || overCap} onClick={save}>{busy ? '처리 중…' : '변경하기'}</button>
           </>}>
      <div className="muted small">한도는 그대로 유지한 채 날짜만 바꿉니다. 남은 변경 횟수: {ctx.me.role === 'admin' && app.member_id !== ctx.me.id ? '제한 없음(센터장)' : `${2 - app.reschedule_count}회`}</div>
      <div className="grid2">
        <Field label="실행 예정일"><DateInput value={exec} min={today()} holidays={ctx.holidays} onChange={setExec} title="실행 예정일" /></Field>
        <Field label="자서 예정일"><DateInput value={sign} min={win?.from && win.from > today() ? win.from : today()} max={win?.to} holidays={ctx.holidays} onChange={setSign} title="자서 예정일" openAt={win?.to} highlight={!!win} note={win ? `자서 가능 기간 ${win.from || '제한 없음'} ~ ${win.to}` : null} /></Field>
      </div>
      <ExecDayWarning problem={execBad} alt={execBad ? prevNextBusinessDay(exec, ctx.holidaySet) : null} onPick={setExec} />
      {win && !execBad && (
        <div className={`window-box ${signBad ? 'bad' : ''}`}>
          자서 가능 기간 <strong>{win.from || '제한 없음'} ~ {win.to}</strong>
          {signBad && <div className="tiny">자서가 밀리면 실행 예정일도 함께 늦춰 주세요.</div>}
        </div>
      )}
      {overCap && <div className="warn">자서일({sign}) 기준 1건 한도 {won(capRow.max_amount)}를 넘습니다. 시행일 전으로 자서를 잡아 주세요.</div>}
      {!inCur && (
        <Field label="옮겨 갈 한도" hint={`자서일이 [${cur?.name || app.pool_id}] 기간을 벗어납니다. 한도는 자서일 기준으로 차감돼요.`}>
          <select value={newPool} onChange={(e) => setNewPool(e.target.value)}>
            <option value="">선택</option>
            {candidates.map((p) => <option key={p.id} value={p.id}>[{p.level}] {p.name} · 가능 {short(usable(ctx.pools, p.id))}</option>)}
          </select>
          {!candidates.length && <span className="warn">이 날짜에 쓸 수 있는 한도가 없습니다.</span>}
        </Field>
      )}
      <Field label="변경 사유"><Segmented options={RESCHED_REASONS} value={pick} onChange={setPick} /></Field>
      <Field label={pick === '기타' ? '사유 (필수)' : '메모 (선택)'}><input value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <ErrorBox text={err} />
    </Modal>
  );
}

// 자서 보고: 실제 자서 금액 입력 (예약 금액 이하, 줄어든 만큼 한도 반환)
function SignReport({ app, onClose, onConfirm }) {
  const [amt, setAmt] = useState(Number(app.amount));
  const [busy, setBusy] = useState(false);
  const over = amt > Number(app.amount);
  const back = amt && !over ? Number(app.amount) - amt : 0;
  return (
    <Modal title="자서 완료 보고" onClose={onClose}
           footer={<>
             <button className="btn" onClick={onClose}>닫기</button>
             <button className="btn primary" disabled={busy || !amt || over}
                     onClick={async () => { setBusy(true); await onConfirm(amt); setBusy(false); }}>
               {busy ? '처리 중…' : '자서 완료'}
             </button>
           </>}>
      <div className="muted small">예약 금액 {won(app.amount)}</div>
      <MoneyInput label="실제 자서 금액" value={amt} onChange={setAmt} autoFocus />
      {over && <div className="warn">예약 금액보다 많이 자서할 수 없습니다. 추가 금액은 새로 신청해 주세요.</div>}
      {back > 0 && <div className="window-box"><span>차액 <strong>{won(back)}</strong>은 바로 한도에 반환되어 다른 신청에 쓸 수 있습니다.</span></div>}
    </Modal>
  );
}
