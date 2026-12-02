import { useState } from 'react';
import AppList from '../components/AppList';
import { Segmented, Modal, Field, ErrorBox, Empty } from '../components/ui';
import { short } from '../lib/money';
import { appAlert, today } from '../lib/pools';
import { supabase, errText } from '../lib/supabase';

const MY_GROUPS = {
  진행중: ['확정', '확인필요', '자서완료'],
  실행: ['실행'],
  반납: ['반납', '자동반납'],
};

export function MyApps({ ctx }) {
  const [tab, setTab] = useState('진행중');
  const list = ctx.apps
    .filter((a) => a.member_id === ctx.me.id && MY_GROUPS[tab].includes(a.status))
    .sort((a, b) => (appAlert(b, ctx.holidaySet, ctx.productLimits) ? 1 : 0) - (appAlert(a, ctx.holidaySet, ctx.productLimits) ? 1 : 0) || a.sign_date.localeCompare(b.sign_date));
  return (
    <div className="page">
      <Segmented options={Object.keys(MY_GROUPS)} value={tab} onChange={setTab} />
      <AppList ctx={ctx} list={list} mode="mine" />
    </div>
  );
}

// 센터장 관리 현황판: 승인 대신 예외만 처리
export function Board({ ctx }) {
  const [tab, setTab] = useState('확인필요');
  const [team, setTeam] = useState('');
  const t = today();
  const isExecLate = (a) => a.status === '자서완료' && appAlert(a, ctx.holidaySet, ctx.productLimits)?.text === '실행 미보고';
  const filters = {
    확인필요: (a) => a.status === '확인필요' || appAlert(a, ctx.holidaySet, ctx.productLimits)?.text?.includes('1건 한도'),
    '오늘 자서': (a) => a.status === '확정' && a.sign_date === t,
    '실행 미보고': isExecLate,
    진행중: (a) => ['확정', '확인필요', '자서완료'].includes(a.status),
    전체: () => true,
  };
  const count = (k) => ctx.apps.filter(filters[k]).length;
  const holding = ctx.apps.filter(filters['진행중']);
  const list = tab === '위반' ? [] : ctx.apps
    .filter(filters[tab])
    .filter((a) => !team || String(a.team_id) === team)
    .sort((a, b) => a.sign_date.localeCompare(b.sign_date));

  return (
    <div className="page">
      <div className="summary-row">
        <button className="sum-card bad" onClick={() => setTab('확인필요')}><span className="muted small">확인 필요</span><strong>{count('확인필요')}건</strong></button>
        <button className="sum-card" onClick={() => setTab('오늘 자서')}><span className="muted small">오늘 자서</span><strong>{count('오늘 자서')}건</strong></button>
        <button className="sum-card bad" onClick={() => setTab('실행 미보고')}><span className="muted small">실행 미보고</span><strong>{count('실행 미보고')}건</strong></button>
      </div>
      <div className="muted tiny">진행 중 {holding.length}건 · {short(holding.reduce((s, a) => s + Number(a.amount), 0))} 점유</div>
      <Segmented options={[...Object.keys(filters), '위반']} value={tab} onChange={setTab} />
      {tab === '위반' ? <Violations ctx={ctx} /> : (
        <>
          <select className="filter" value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">전체 팀</option>
            {ctx.teams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <AppList ctx={ctx} list={list} mode="admin" />
        </>
      )}
    </div>
  );
}

function Violations({ ctx }) {
  const [excuse, setExcuse] = useState(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const list = ctx.violations || [];
  const name = (id) => ctx.members.find((m) => m.id === id)?.name || '-';
  const appNo = (id) => ctx.apps.find((a) => a.id === id)?.app_no || '';
  if (!list.length) return <Empty>위반 기록이 없습니다.</Empty>;

  const byMember = {};
  list.filter((v) => !v.excused).forEach((v) => { byMember[v.member_id] = (byMember[v.member_id] || 0) + 1; });

  const save = async () => {
    setErr('');
    const { error } = await supabase.rpc('excuse_violation', { p_id: excuse.id, p_reason: reason || null });
    if (error) { setErr(errText(error)); return; }
    setExcuse(null); setReason(''); ctx.reload();
  };

  return (
    <>
      <div className="muted tiny">제재 단계는 아직 정하지 않아 기록만 남깁니다. 상담사 책임이 아닌 건은 '제외'로 빼 주세요.</div>
      <div className="chips-row">
        {Object.entries(byMember).sort((a, b) => b[1] - a[1]).map(([id, n]) => (
          <span key={id} className="chip st-no">{name(id)} {n}회</span>
        ))}
      </div>
      {list.map((v) => (
        <article className="card compact" key={v.id}>
          <div className="card-row">
            <div>
              <strong>{name(v.member_id)}</strong> <span className="muted small">{appNo(v.application_id)}</span>
              <div className="muted small">{v.kind} · {new Date(v.created_at).toLocaleString('ko-KR')}</div>
              {v.excused && <div className="muted tiny">제외됨{v.excuse_reason ? ` · ${v.excuse_reason}` : ''}</div>}
            </div>
            {ctx.me.role === 'admin' && !v.excused && v.member_id !== ctx.me.id && <button className="btn" onClick={() => setExcuse(v)}>제외</button>}
          </div>
        </article>
      ))}
      {excuse && (
        <Modal title="위반에서 제외" onClose={() => setExcuse(null)}
               footer={<><button className="btn" onClick={() => setExcuse(null)}>닫기</button><button className="btn primary" onClick={save}>제외하기</button></>}>
          <Field label="사유"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: 은행 심사 지연" /></Field>
          <ErrorBox text={err} />
        </Modal>
      )}
    </>
  );
}
