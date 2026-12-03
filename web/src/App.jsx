import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase, errText } from './lib/supabase';
import Home from './pages/Home';
import Apply from './pages/Apply';
import { Board } from './pages/Lists';
import Search from './pages/Search';
import { appAlert } from './lib/pools';
import Pools from './pages/Pools';
import Members from './pages/Members';
import Records from './pages/Records';
import { Field, ErrorBox } from './components/ui';
import { initTabs, pushTab } from './lib/backnav';
import './App.css';

const TABS = [
  { key: 'home', label: '홈', icon: '⌂' },
  { key: 'apply', label: '신청', icon: '＋' },
  { key: 'mine', label: '내 신청', icon: '☰', only: ['counselor'] },
  { key: 'search', label: '조회', icon: '⌕', only: ['admin', 'leader', 'viewer'] },
  { key: 'approve', label: '관리', icon: '✓', admin: true },
  { key: 'pools', label: '한도풀', icon: '◎', admin: true },
  { key: 'records', label: '기록', icon: '◷' },
  { key: 'members', label: '설정', icon: '⚙', admin: true },
];

export default function App() {
  const [session, setSession] = useState(undefined);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  if (session === undefined) return <div className="splash">불러오는 중…</div>;
  if (!session) return <Login />;
  return <Main session={session} />;
}

function Login() {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setErr(''); setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: pw });
    setBusy(false);
    if (error) setErr(error.message === 'Invalid login credentials' ? '이메일 또는 비밀번호가 맞지 않습니다.' : errText(error));
  };
  return (
    <div className="login-wrap">
      <form className="login card" onSubmit={submit}>
        <div className="brand">한도관리</div>
        <div className="muted small center">법인 대출한도 신청 · 승인</div>
        <Field label="이메일"><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></Field>
        <Field label="비밀번호"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></Field>
        <ErrorBox text={err} />
        <button className="btn primary block" disabled={busy}>{busy ? '로그인 중…' : '로그인'}</button>
        <button type="button" className="btn kakao block" disabled title="준비 중">카카오로 로그인 (준비 중)</button>
      </form>
    </div>
  );
}

function Main({ session }) {
  const [tab, setTabRaw] = useState('home');
  const [toast, setToast] = useState('');
  // 탭 이동도 뒤로가기 기록에 남김
  const tabRef = useRef('home');
  tabRef.current = tab;
  const setTab = useCallback((k) => { if (tabRef.current !== k) { pushTab(k); setTabRaw(k); } }, []);
  useEffect(() => {
    initTabs('home', (k) => setTabRaw(k), (msg) => { setToast(msg); setTimeout(() => setToast(''), 2000); });
  }, []);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [offline, setOffline] = useState(false);       // 화면은 유지하고 위에 띠만 표시
  const hasData = useRef(false);
  const busy = useRef(false);

  // 네트워크 오류(앱 복귀 직후·데이터 끊김)는 잠깐 기다렸다 자동 재시도
  const isNet = (e) => /failed to fetch|network|load failed|fetch/i.test(String(e?.message || e || ''));
  const fetchAll = useCallback(async () => {
    const { data: me, error: e1 } = await supabase.rpc('link_my_member');
    if (e1) throw e1;
    if (!me || !me.id) return { me: null };
    if (!me || !me.id) { setData({ me: null }); return; }
    const [teams, members, products, pools, groupMembers, apps, holidays, violations, productLimits, rounds] = await Promise.all([
      supabase.from('teams').select('*').order('name'),
      supabase.from('members').select('*').order('name'),
      supabase.from('products').select('*').order('loan_type').order('name'),
      supabase.from('pool_status').select('*').order('start_date'),
      supabase.from('limit_group_members').select('*'),
      supabase.from('applications').select('*').order('created_at', { ascending: false }).limit(2000),
      supabase.from('holidays').select('*').order('day'),
      supabase.from('violations').select('*').order('created_at', { ascending: false }).limit(500),
      supabase.from('product_amount_limits').select('*').order('effective_from'),
      supabase.from('allocation_rounds').select('*').order('month'),
    ]);
    const firstErr = [teams, members, products, pools, groupMembers, apps, holidays, violations, productLimits, rounds].find((r) => r.error);
    if (firstErr) throw firstErr.error;
    return ({
      me, teams: teams.data, members: members.data, products: products.data,
      pools: pools.data, groupMembers: groupMembers.data, apps: apps.data,
      violations: violations.data, productLimits: productLimits.data, rounds: rounds.data, holidays: holidays.data, holidaySet: new Set(holidays.data.map((h) => h.day)),
    });
  }, []);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      for (let i = 0; i < 4; i++) {
        try {
          const d = await fetchAll();
          setData(d); hasData.current = true; setErr(''); setOffline(false);
          return;
        } catch (e) {
          if (!isNet(e)) { if (hasData.current) setOffline(true); else setErr(errText(e)); return; }
          if (i < 3) await new Promise((r) => setTimeout(r, [1000, 3000, 6000][i]));
          else if (hasData.current) setOffline(true);
          else setErr('인터넷 연결이 불안정합니다. 연결되면 자동으로 다시 불러옵니다.');
        }
      }
    } finally { busy.current = false; }
  }, [fetchAll]);

  useEffect(() => {
    load();
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    const onOnline = () => load();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    // 화면이 보일 때만 30초마다 새로고침 (백그라운드에서는 쉼)
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30000);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', onOnline); clearInterval(t); };
  }, [load]);

  const logout = () => supabase.auth.signOut();

  if (err) return <div className="splash"><ErrorBox text={err} /><button className="btn" onClick={() => { setErr(''); load(); }}>다시 시도</button></div>;
  if (!data) return <div className="splash">불러오는 중…</div>;
  if (!data.me) {
    return (
      <div className="splash">
        <p><strong>{session.user.email}</strong></p>
        <p className="muted">아직 상담사 명단에 등록되지 않은 계정입니다.<br />센터장에게 이 이메일로 등록을 요청해 주세요.</p>
        <button className="btn" onClick={logout}>로그아웃</button>
      </div>
    );
  }

  const isAdmin = data.me.role === 'admin';
  const tabs = TABS.filter((t) => (!t.admin || isAdmin) && (!t.only || t.only.includes(data.me.role)));
  const ctx = {
    ...data,
    reload: load,
    teamName: (id) => data.teams.find((t) => t.id === id)?.name,
  };
  const hs = new Set(data.holidays.map((h) => h.day));
  const waiting = data.apps.filter((a) => appAlert(a, hs, data.productLimits)?.level === 'bad').length;

  // '내 신청' 탭이 없는 권한(센터장 등)은 조회 화면으로
  const go = (k) => setTab(k === 'mine' && !tabs.some((t) => t.key === 'mine') ? 'search' : k);

  const pages = {
    home: <Home ctx={ctx} go={go} />,
    apply: <Apply ctx={ctx} go={go} />,
    mine: <Search ctx={ctx} scope="mine" />,
    search: <Search ctx={ctx} scope="all" />,
    approve: <Board ctx={ctx} />,
    pools: <Pools ctx={ctx} />,
    members: <Members ctx={ctx} />,
    records: <Records ctx={ctx} />,
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">한도관리</div>
        <nav className="top-tabs">
          {tabs.map((t) => (
            <button key={t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
              {t.label}{t.key === 'approve' && waiting > 0 && <span className="badge">{waiting}</span>}
            </button>
          ))}
        </nav>
        <button className="link" onClick={logout}>{data.me.name} · 로그아웃</button>
      </header>
      {offline && (
        <div className="net-bar" onClick={load}>연결이 잠시 끊겼어요. 화면은 마지막 상태입니다 · 눌러서 다시 불러오기</div>
      )}
      <main>
        <h1 className="page-title">{tabs.find((t) => t.key === tab)?.label}</h1>
        {pages[tab]}
      </main>
      {toast && <div className="toast">{toast}</div>}
      <nav className="bottom-tabs">
        {tabs.map((t) => (
          <button key={t.key} className={tab === t.key ? 'on' : ''} onClick={() => setTab(t.key)}>
            <span className="ic">{t.icon}</span>
            <span>{t.label}</span>
            {t.key === 'approve' && waiting > 0 && <span className="badge">{waiting}</span>}
          </button>
        ))}
      </nav>
    </div>
  );
}
