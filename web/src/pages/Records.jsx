import { useEffect, useState } from 'react';
import { supabase, errText } from '../lib/supabase';
import { Segmented, Empty, ErrorBox } from '../components/ui';

const TABLE_LABEL = {
  limit_pools: '한도풀', limit_group_members: '그룹 대상자', applications: '신청', members: '상담사',
  teams: '팀', products: '상품', holidays: '공휴일', violations: '위반', policy_settings: '운영 설정',
};
const ACTION_LABEL = { INSERT: '추가', UPDATE: '수정', DELETE: '삭제' };
const SKIP = new Set(['updated_at', 'created_at']);
const FIELD = {
  amount: '금액', status: '상태', name: '이름', closed_at: '조기 종료일', start_date: '시작일', end_date: '종료일',
  sign_date: '자서 예정일', exec_date: '실행 예정일', pool_id: '한도풀', per_person_cap: '개인 상한', allocation: '배분 방식',
  role: '권한', team_id: '팀', email: '이메일', join_date: '입사일', excused: '위반 제외', excuse_reason: '제외 사유',
  reschedule_count: '일정 변경 횟수', customer_name: '고객명', max_days: '최장 기간', min_business_days: '최소 영업일',
  active: '사용 여부', leader_id: '팀장', member_code: '아이디', auth_user_id: '로그인 연결', returned_at: '반납 시각',
  signed_at: '자서 보고 시각', executed_at: '실행 보고 시각', addr_detail: '상세주소', value: '값',
};

function fmtTime(t) {
  return new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function val(v) {
  if (v === null || v === undefined) return '없음';
  if (typeof v === 'number' && Math.abs(v) >= 10000) return `${v.toLocaleString('ko-KR')}원`;
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}
function diff(a) {
  if (a.action !== 'UPDATE') return null;
  return Object.keys(a.new_data || {})
    .filter((k) => !SKIP.has(k) && JSON.stringify(a.old_data?.[k]) !== JSON.stringify(a.new_data?.[k]))
    .map((k) => `${FIELD[k] || k}: ${val(a.old_data?.[k])} → ${val(a.new_data?.[k])}`);
}
function rowName(a) {
  const r = a.new_data || a.old_data || {};
  return r.name || r.app_no || r.customer_name || a.row_key;
}

export default function Records({ ctx }) {
  const canAudit = ['admin', 'viewer'].includes(ctx.me.role);
  const [tab, setTab] = useState('공개 기록');
  return (
    <div className="page">
      <div className="muted tiny">
        한도 변경, 그룹 대상자 변경, 센터장의 예외 처리는 모든 상담사에게 공개됩니다. 모든 변경은 데이터베이스가 자동으로 기록하며 누구도 고치거나 지울 수 없습니다.
      </div>
      {canAudit && <Segmented options={['공개 기록', '전체 감사 기록']} value={tab} onChange={setTab} />}
      {tab === '공개 기록' ? <PublicLog /> : <AuditLog />}
    </div>
  );
}

function PublicLog() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    supabase.rpc('public_change_log', { p_limit: 300 }).then(({ data, error }) => {
      if (error) setErr(errText(error)); else setRows(data || []);
    });
  }, []);
  if (err) return <ErrorBox text={err} />;
  if (!rows) return <div className="muted small center">불러오는 중…</div>;
  if (!rows.length) return <Empty>아직 공개된 변경 기록이 없습니다.</Empty>;
  return rows.map((r, i) => (
    <article className="card compact" key={i}>
      <div className="card-row">
        <div>
          <span className={`chip log-${r.category.replace(/\s/g, '')}`}>{r.category}</span> <strong>{r.title}</strong>
          <div className="small">{r.detail}</div>
          <div className="muted tiny">{r.actor_name} · {fmtTime(r.changed_at)}</div>
        </div>
      </div>
    </article>
  ));
}

function AuditLog() {
  const [rows, setRows] = useState(null);
  const [check, setCheck] = useState(null);
  const [table, setTable] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let q = supabase.from('audit_log').select('*').order('id', { ascending: false }).limit(300);
    if (table) q = q.eq('table_name', table);
    q.then(({ data, error }) => { if (error) setErr(errText(error)); else setRows(data || []); });
  }, [table]);
  useEffect(() => {
    supabase.rpc('verify_audit_chain').then(({ data, error }) => setCheck(error ? { error: errText(error) } : data));
  }, []);
  return (
    <>
      <div className={`window-box ${check && check.ok === false ? 'bad' : ''}`}>
        {!check ? '기록 무결성 확인 중…'
          : check.error ? `무결성 확인 실패: ${check.error}`
          : check.ok ? <span>기록 무결성 <strong>정상</strong> · 전체 {check.count.toLocaleString('ko-KR')}건이 끊김 없이 이어져 있습니다.</span>
          : <span>기록 무결성 <strong>이상</strong> · {check.broken_id}번 기록부터 내용이 바뀌었거나 빠졌습니다.</span>}
      </div>
      <select className="filter" value={table} onChange={(e) => setTable(e.target.value)}>
        <option value="">전체 항목</option>
        {Object.entries(TABLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <ErrorBox text={err} />
      {rows && !rows.length && <Empty>기록이 없습니다.</Empty>}
      {(rows || []).map((a) => {
        const d = diff(a);
        const direct = !a.actor_id;
        return (
          <article className={`card compact ${direct && !String(a.actor_name).startsWith('시스템') ? 'al-bad' : ''}`} key={a.id}>
            <div className="card-row">
              <div>
                <span className="chip st-ok">{TABLE_LABEL[a.table_name] || a.table_name}</span>{' '}
                <strong>{ACTION_LABEL[a.action]}</strong> <span className="small">{rowName(a)}</span>
                {d && d.length > 0 && <ul className="diff">{d.slice(0, 6).map((x) => <li key={x}>{x}</li>)}</ul>}
                <div className="muted tiny">#{a.id} · {a.actor_name} · {fmtTime(a.changed_at)}</div>
              </div>
            </div>
          </article>
        );
      })}
    </>
  );
}
