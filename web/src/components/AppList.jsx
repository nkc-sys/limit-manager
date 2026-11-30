import { useEffect, useState } from 'react';
import { supabase, errText } from '../lib/supabase';
import { won, hangul } from '../lib/money';
import { Modal, StatusChip, ErrorBox, Empty, Field } from './ui';

// 신청 목록 + 처리 버튼 + 처리이력 팝업
export default function AppList({ ctx, list, mode }) {
  const [open, setOpen] = useState(null);
  if (!list.length) return <Empty>해당하는 신청이 없습니다.</Empty>;
  return (
    <>
      {list.map((a) => (
        <article className="card compact clickable" key={a.id} onClick={() => setOpen(a)}>
          <div className="card-row">
            <div>
              <div><strong>{a.customer_name}</strong> <span className="muted small">{a.app_no}</span></div>
              <div className="muted small">
                {mode === 'admin' && <>{a.team_name} · {a.member_name} · </>}
                {a.loan_type} · 자서 {a.sign_date} · 실행 {a.exec_date}
              </div>
            </div>
            <div className="right">
              <StatusChip status={a.status} />
              <div className="amount">{won(a.amount)}</div>
            </div>
          </div>
        </article>
      ))}
      {open && <AppDetail ctx={ctx} app={open} mode={mode} onClose={() => setOpen(null)} />}
    </>
  );
}

function AppDetail({ ctx, app, mode, onClose }) {
  const { me, pools, products } = ctx;
  const [hist, setHist] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [reasonFor, setReasonFor] = useState(null);
  const [reason, setReason] = useState('');
  const [doneMsg, setDoneMsg] = useState('');

  useEffect(() => {
    supabase.from('application_history').select('*').eq('application_id', app.id).order('id')
      .then(({ data }) => setHist(data || []));
  }, [app.id]);

  const isAdmin = me.role === 'admin';
  const isOwner = app.member_id === me.id;
  const actions = [];
  if (isAdmin && app.status === '신청') actions.push('승인');
  if (isAdmin && ['신청', '승인'].includes(app.status)) actions.push('반려');
  if ((isAdmin || isOwner) && ['신청', '승인'].includes(app.status)) actions.push('취소');
  if ((isAdmin || isOwner) && app.status === '승인') actions.push('자서완료');
  if ((isAdmin || isOwner) && app.status === '자서완료') actions.push('실행');

  const run = async (action, why) => {
    setErr('');
    if ((action === '반려' || action === '취소') && why === undefined) { setReasonFor(action); return; }
    setBusy(action);
    const { error } = await supabase.rpc('change_application_status', {
      p_app_id: app.id, p_action: action, p_reason: why || null,
    });
    setBusy('');
    if (error) { setErr(errText(error)); return; }
    setDoneMsg(`✓ ${action} 완료`);
    ctx.reload();
    setTimeout(onClose, 900);
  };

  const pool = pools.find((p) => p.id === app.pool_id);
  const prod = products.find((p) => p.id === app.product_id);

  return (
    <Modal title={`${app.customer_name} · ${app.app_no}`} onClose={onClose}
           footer={actions.length ? actions.map((a) => (
             <button key={a} disabled={!!busy || !!doneMsg}
                     className={`btn ${a === '승인' || a === '자서완료' || a === '실행' ? 'primary' : a === '반려' ? 'danger' : ''}`}
                     onClick={() => run(a)}>
               {busy === a ? '처리 중…' : a}
             </button>
           )) : null}>
      <div className="center"><StatusChip status={app.status} /></div>
      <p className="big-amount">{won(app.amount)}</p>
      <p className="muted center">{hangul(app.amount)}</p>
      <dl className="kv">
        <dt>상담사</dt><dd>{app.member_name} ({app.team_name || '팀 없음'})</dd>
        <dt>한도</dt><dd>{pool ? `[${pool.level}] ${pool.name}` : app.pool_id}</dd>
        <dt>상품</dt><dd>{prod ? `[${prod.loan_type}] ${prod.name}` : app.loan_type}</dd>
        <dt>자서 예정일</dt><dd>{app.sign_date}</dd>
        <dt>실행 예정일</dt><dd>{app.exec_date}</dd>
      </dl>
      <ErrorBox text={err} />
      {doneMsg && <div className="ok-box">{doneMsg}</div>}

      <h4 className="sub-title">처리 이력</h4>
      <ul className="timeline">
        {(hist || []).map((h) => (
          <li key={h.id}>
            <strong>{h.action}</strong> · {h.actor_name}
            <span className="muted tiny"> {new Date(h.created_at).toLocaleString('ko-KR')}</span>
            {h.reason && <div className="muted small">사유: {h.reason}</div>}
          </li>
        ))}
      </ul>

      {reasonFor && (
        <Modal title={`${reasonFor} 사유`} onClose={() => setReasonFor(null)}
               footer={<>
                 <button className="btn" onClick={() => setReasonFor(null)}>닫기</button>
                 <button className={`btn ${reasonFor === '반려' ? 'danger' : 'primary'}`}
                         onClick={() => { const r = reason; setReasonFor(null); setReason(''); run(reasonFor, r); }}>
                   {reasonFor}하기
                 </button>
               </>}>
          <Field label={reasonFor === '반려' ? '반려 사유 (필수)' : '취소 사유 (선택)'}>
            <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </Field>
        </Modal>
      )}
    </Modal>
  );
}
