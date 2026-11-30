import { useState } from 'react';
import { supabase, errText } from '../lib/supabase';
import { Modal, Field, SaveButton, ErrorBox, Segmented, Empty } from '../components/ui';

const ROLE_LABEL = { admin: '센터장', leader: '팀장', counselor: '상담사', viewer: '조회' };

export default function Members({ ctx }) {
  const { members, teams } = ctx;
  const [tab, setTab] = useState('상담사');
  const [edit, setEdit] = useState(null);
  const [editTeam, setEditTeam] = useState(null);
  const [q, setQ] = useState('');

  const list = members
    .filter((m) => !q || m.name.includes(q) || m.member_code.includes(q) || (ctx.teamName(m.team_id) || '').includes(q))
    .sort((a, b) => (ctx.teamName(a.team_id) || '').localeCompare(ctx.teamName(b.team_id) || '') || a.name.localeCompare(b.name));

  return (
    <div className="page">
      <Segmented options={['상담사', '팀']} value={tab} onChange={setTab} />
      {tab === '상담사' ? (
        <>
          <div className="toolbar">
            <input className="search" placeholder="이름·아이디·팀 검색" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn primary" onClick={() => setEdit({})}>+ 상담사</button>
          </div>
          <div className="muted tiny">총 {members.filter((m) => m.status === '재직').length}명 재직</div>
          {!list.length && <Empty>등록된 상담사가 없습니다.</Empty>}
          {list.map((m) => (
            <article className="card compact clickable" key={m.id} onClick={() => setEdit(m)}>
              <div className="card-row">
                <div>
                  <strong>{m.name}</strong> <span className="muted small">{m.member_code}</span>
                  <div className="muted small">{ctx.teamName(m.team_id) || '팀 없음'} · 입사 {m.join_date || '-'}</div>
                </div>
                <div className="right">
                  <span className={`chip role-${m.role}`}>{ROLE_LABEL[m.role]}</span>
                  <div className="muted tiny">{m.status}{m.auth_user_id ? ' · 로그인 연결' : m.email ? ' · 연결 대기' : ''}</div>
                </div>
              </div>
            </article>
          ))}
        </>
      ) : (
        <>
          <div className="toolbar"><button className="btn primary" onClick={() => setEditTeam({})}>+ 팀</button></div>
          {teams.map((t) => (
            <article className="card compact clickable" key={t.id} onClick={() => setEditTeam(t)}>
              <div className="card-row">
                <strong>{t.name}</strong>
                <span className="muted small">
                  {members.filter((m) => m.team_id === t.id && m.status === '재직').length}명
                  {t.leader_id ? ` · 팀장 ${members.find((m) => m.id === t.leader_id)?.name || ''}` : ''}
                </span>
              </div>
            </article>
          ))}
        </>
      )}
      {edit && <MemberForm ctx={ctx} member={edit} onClose={() => setEdit(null)} />}
      {editTeam && <TeamForm ctx={ctx} team={editTeam} onClose={() => setEditTeam(null)} />}
    </div>
  );
}

function MemberForm({ ctx, member, onClose }) {
  const isNew = !member.id;
  const [f, setF] = useState({
    member_code: member.member_code || '', name: member.name || '', email: member.email || '',
    team_id: member.team_id || '', join_date: member.join_date || '', role: member.role || 'counselor',
    status: member.status || '재직',
  });
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e });

  const save = async () => {
    setErr('');
    if (!f.member_code.trim() || !f.name.trim()) { setErr('아이디와 이름은 꼭 입력해 주세요.'); return false; }
    const row = {
      member_code: f.member_code.trim(), name: f.name.trim(), email: f.email.trim() || null,
      team_id: f.team_id ? Number(f.team_id) : null, join_date: f.join_date || null,
      role: f.role, status: f.status,
    };
    const { error } = isNew
      ? await supabase.from('members').insert(row)
      : await supabase.from('members').update(row).eq('id', member.id);
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };

  return (
    <Modal title={isNew ? '상담사 등록' : `${member.name} 정보`} onClose={onClose}
           footer={<><button className="btn" onClick={onClose}>닫기</button><SaveButton onSave={save} onDone={onClose} /></>}>
      <div className="grid2">
        <Field label="아이디"><input value={f.member_code} onChange={set('member_code')} /></Field>
        <Field label="이름"><input value={f.name} onChange={set('name')} /></Field>
      </div>
      <Field label="로그인 이메일" hint="이 이메일로 처음 로그인하면 자동으로 연결됩니다.">
        <input type="email" value={f.email} onChange={set('email')} placeholder="name@example.com" />
      </Field>
      <div className="grid2">
        <Field label="팀">
          <select value={f.team_id} onChange={set('team_id')}>
            <option value="">없음</option>
            {ctx.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label="입사일"><input type="date" value={f.join_date} onChange={set('join_date')} /></Field>
      </div>
      <Field label="권한">
        <Segmented options={Object.entries(ROLE_LABEL).map(([value, label]) => ({ value, label }))}
                   value={f.role} onChange={set('role')} />
      </Field>
      <Field label="상태"><Segmented options={['재직', '휴직', '퇴사']} value={f.status} onChange={set('status')} /></Field>
      <ErrorBox text={err} />
    </Modal>
  );
}

function TeamForm({ ctx, team, onClose }) {
  const isNew = !team.id;
  const [name, setName] = useState(team.name || '');
  const [leader, setLeader] = useState(team.leader_id || '');
  const [err, setErr] = useState('');
  const save = async () => {
    setErr('');
    if (!name.trim()) { setErr('팀 이름을 입력해 주세요.'); return false; }
    const row = { name: name.trim(), leader_id: leader || null };
    const { error } = isNew
      ? await supabase.from('teams').insert(row)
      : await supabase.from('teams').update(row).eq('id', team.id);
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };
  return (
    <Modal title={isNew ? '팀 추가' : team.name} onClose={onClose}
           footer={<><button className="btn" onClick={onClose}>닫기</button><SaveButton onSave={save} onDone={onClose} /></>}>
      <Field label="팀 이름"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {!isNew && (
        <Field label="팀장">
          <select value={leader} onChange={(e) => setLeader(e.target.value)}>
            <option value="">없음</option>
            {ctx.members.filter((m) => m.team_id === team.id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Field>
      )}
      <ErrorBox text={err} />
    </Modal>
  );
}
