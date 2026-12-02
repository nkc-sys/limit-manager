import { useState } from 'react';
import DateInput from '../components/DateInput';
import { supabase, errText } from '../lib/supabase';
import { Modal, Field, SaveButton, ErrorBox, Segmented, Empty, MoneyInput } from '../components/ui';
import { productCap, today } from '../lib/pools';
import { won, short } from '../lib/money';

const ROLE_LABEL = { admin: '센터장', leader: '팀장', counselor: '상담사', viewer: '조회' };

export default function Members({ ctx }) {
  const { members, teams } = ctx;
  const [tab, setTab] = useState('상담사');
  const [edit, setEdit] = useState(null);
  const [editTeam, setEditTeam] = useState(null);
  const [q, setQ] = useState('');
  const [editProd, setEditProd] = useState(null);

  const list = members
    .filter((m) => !q || m.name.includes(q) || m.member_code.includes(q) || (ctx.teamName(m.team_id) || '').includes(q))
    .sort((a, b) => (ctx.teamName(a.team_id) || '').localeCompare(ctx.teamName(b.team_id) || '') || a.name.localeCompare(b.name));

  return (
    <div className="page">
      <Segmented options={['상담사', '팀', '상품', '공휴일']} value={tab} onChange={setTab} />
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
      ) : tab === '공휴일' ? (
        <Holidays ctx={ctx} />
      ) : tab === '상품' ? (
        <>
          <div className="toolbar"><button className="btn primary" onClick={() => setEditProd({})}>+ 상품</button></div>
          {!ctx.products.length && <Empty>등록된 상품이 없습니다. 신청하려면 상품이 하나 이상 필요합니다.</Empty>}
          {ctx.products.map((p) => (
            <article className="card compact clickable" key={p.id} onClick={() => setEditProd(p)}>
              <div className="card-row">
                <div><strong>[{p.loan_type}] {p.name}</strong>
                  <div className="muted small">최장 {p.max_days ? `${p.max_days}일` : '제한 없음'} · 최소 {p.min_business_days ? `${p.min_business_days}영업일` : '제한 없음'}</div>
                  <div className="muted small">1건 한도 {productCap(ctx.productLimits, p.id)?.max_amount ? short(productCap(ctx.productLimits, p.id).max_amount) : '없음'}</div></div>
                <span className={`chip ${p.active ? 'st-ok' : 'st-off'}`}>{p.active ? '사용' : '중지'}</span>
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
      {editProd && <ProductForm ctx={ctx} product={editProd} onClose={() => setEditProd(null)} />}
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
        <Field label="입사일"><DateInput value={f.join_date} holidays={ctx.holidays} onChange={set('join_date')} title="입사일" /></Field>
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

function ProductForm({ ctx, product, onClose }) {
  const isNew = !product.id;
  const [loanType, setLoanType] = useState(product.loan_type || '담보');
  const [name, setName] = useState(product.name || '');
  const [days, setDays] = useState(product.max_days ?? '');
  const [minBd, setMinBd] = useState(product.min_business_days ?? '');
  const [active, setActive] = useState(product.active ?? true);
  const [err, setErr] = useState('');
  const save = async () => {
    setErr('');
    if (!name.trim()) { setErr('상품명을 입력해 주세요.'); return false; }
    const row = { loan_type: loanType, name: name.trim(), max_days: days === '' ? null : Number(days),
                  min_business_days: minBd === '' ? null : Number(minBd), active };
    const { error } = isNew
      ? await supabase.from('products').insert(row)
      : await supabase.from('products').update(row).eq('id', product.id);
    if (error) { setErr(errText(error)); return false; }
    ctx.reload();
    return true;
  };
  return (
    <Modal title={isNew ? '상품 추가' : product.name} onClose={onClose}
           footer={<><button className="btn" onClick={onClose}>닫기</button><SaveButton onSave={save} onDone={onClose} /></>}>
      <Field label="대출 종류"><Segmented options={['담보', '전세']} value={loanType} onChange={setLoanType} /></Field>
      <Field label="상품명"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 국민은행 주담대" /></Field>
      <div className="grid2">
        <Field label="최장 기간 (실행일 포함 일수)" hint="예: 50 → 실행일 포함 50일 전부터 자서">
          <input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ''))} />
        </Field>
        <Field label="최소 영업일" hint="예: 6 → 자서 다음날~실행일 영업일 6일 이상">
          <input inputMode="numeric" value={minBd} onChange={(e) => setMinBd(e.target.value.replace(/[^\d]/g, ''))} />
        </Field>
      </div>
      <Field label="사용 여부"><Segmented options={[{ value: true, label: '사용' }, { value: false, label: '중지' }]} value={active} onChange={setActive} /></Field>
      <ErrorBox text={err} />
      {!isNew && <ProductLimits ctx={ctx} product={product} />}
    </Modal>
  );
}

function Holidays({ ctx }) {
  const years = [...new Set(ctx.holidays.map((h) => h.day.slice(0, 4)))];
  const [year, setYear] = useState(years.includes(String(new Date().getFullYear() + 1)) ? String(new Date().getFullYear() + 1) : years[0] || '');
  const [day, setDay] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const list = ctx.holidays.filter((h) => h.day.startsWith(year));
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const add = async () => {
    setErr('');
    if (!day || !name.trim()) { setErr('날짜와 이름을 입력해 주세요.'); return false; }
    const { error } = await supabase.from('holidays').upsert({ day, name: name.trim() });
    if (error) { setErr(errText(error)); return false; }
    setDay(''); setName(''); ctx.reload();
    return true;
  };
  const del = async (d) => {
    const { error } = await supabase.from('holidays').delete().eq('day', d);
    if (error) setErr(errText(error)); else ctx.reload();
  };
  return (
    <>
      <div className="muted tiny">영업일 계산에서 빼는 날입니다. 토·일은 자동으로 빠지고, 임시공휴일이 생기면 여기에 추가하세요.</div>
      {years.length > 1 && <Segmented options={years} value={year} onChange={setYear} />}
      <section className="card form">
        <div className="grid2">
          <Field label="날짜"><DateInput value={day} holidays={ctx.holidays} onChange={setDay} title="공휴일 날짜" /></Field>
          <Field label="이름"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 임시공휴일" /></Field>
        </div>
        <ErrorBox text={err} />
        <SaveButton label="공휴일 추가" doneLabel="✓ 저장 완료" onSave={add} className="block" />
      </section>
      {list.map((h) => (
        <article className="card compact" key={h.day}>
          <div className="card-row">
            <div><strong>{h.day}</strong> <span className="muted small">({WD[new Date(`${h.day}T00:00:00Z`).getUTCDay()]})</span>
              <div className="muted small">{h.name}</div></div>
            <button className="btn danger" onClick={() => del(h.day)}>삭제</button>
          </div>
        </article>
      ))}
    </>
  );
}

// 상품별 1건 신청 제한 금액 (기간별)
function ProductLimits({ ctx, product }) {
  const rows = (ctx.productLimits || []).filter((l) => l.product_id === product.id)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from));
  const cur = productCap(ctx.productLimits, product.id);
  const [from, setFrom] = useState(today());
  const [amount, setAmount] = useState(null);
  const [memo, setMemo] = useState('');
  const [err, setErr] = useState('');
  const add = async () => {
    setErr('');
    if (!from) { setErr('적용 시작일을 골라 주세요.'); return false; }
    const { error } = await supabase.rpc('set_product_limit', { p_product: product.id, p_amount: amount || null, p_from: from, p_memo: memo || null });
    if (error) { setErr(errText(error)); return false; }
    setAmount(null); setMemo(''); ctx.reload();
    return true;
  };
  const del = async (id) => {
    setErr('');
    const { error } = await supabase.rpc('delete_product_limit', { p_id: id });
    if (error) setErr(errText(error)); else ctx.reload();
  };
  return (
    <>
      <h4 className="sub-title">1건 신청 제한 금액</h4>
      <div className="muted tiny">신청하는 날짜 기준으로 적용됩니다. 새 제한을 등록하면 이전 제한은 그 전날로 끝나요. 금액을 비우면 그날부터 제한 없음입니다.</div>
      {rows.length === 0 && <div className="muted small">등록된 제한이 없습니다.</div>}
      <ul className="limit-list">
        {rows.map((l) => (
          <li key={l.id} className={cur?.id === l.id ? 'cur' : ''}>
            <div>
              <strong>{l.max_amount ? won(l.max_amount) : '제한 없음'}</strong>
              {cur?.id === l.id && <span className="chip st-ok">적용 중</span>}
              <div className="muted tiny">{l.effective_from} ~ {l.effective_to || ''}{l.memo ? ` · ${l.memo}` : ''}</div>
            </div>
            {l.effective_from > today() && <button type="button" className="btn danger" onClick={() => del(l.id)}>삭제</button>}
          </li>
        ))}
      </ul>
      <Field label="적용 시작일"><DateInput value={from} min={today()} holidays={ctx.holidays} onChange={setFrom} title="적용 시작일" /></Field>
      <MoneyInput label="1건 최대 금액 (비우면 제한 없음)" value={amount} onChange={setAmount} />
      <Field label="메모"><input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="예: 국민은행 공문 12/1" /></Field>
      <ErrorBox text={err} />
      <SaveButton label="제한 등록" onSave={add} className="block" />
    </>
  );
}
