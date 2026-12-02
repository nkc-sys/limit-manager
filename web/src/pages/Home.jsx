import { short, won } from '../lib/money';
import { myPools, usable, periodText, chain } from '../lib/pools';
import { Empty, StatusChip } from '../components/ui';

export default function Home({ ctx, go }) {
  const { me, pools, groupMembers, apps } = ctx;
  const list = myPools(pools, me, groupMembers);
  const mine = apps.filter((a) => a.member_id === me.id && ['확정', '확인필요', '자서완료'].includes(a.status));
  const holding = mine.reduce((s, a) => s + Number(a.amount), 0);

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-label">{me.name}님 · {ctx.teamName(me.team_id) || '팀 미지정'}</div>
        <div className="hero-title">지금 신청할 수 있는 한도</div>
        <div className="hero-amount">
          {list.length ? short(Math.max(...list.map((p) => usable(pools, p.id)))) : '0원'}
        </div>
        <div className="hero-sub">진행 중인 내 신청 {mine.length}건 · {short(holding)}</div>
        <button className="btn gold" onClick={() => go('apply')}>한도 신청하기</button>
      </section>

      <h2 className="section-title">사용 가능한 한도</h2>
      {!list.length && <Empty>지금 사용할 수 있는 한도가 없습니다.</Empty>}
      {list.map((p) => {
        const c = chain(pools, p.id);
        const pct = p.amount > 0 ? Math.min(100, (Number(p.used_amount) / Number(p.amount)) * 100) : 0;
        return (
          <article className="card" key={p.id}>
            <div className="card-row">
              <div>
                <div className="pool-name"><span className={`lv lv-${p.level}`}>{p.level}</span>{p.name}</div>
                <div className="muted small">{periodText(p)} · {p.loan_type}{p.per_person_cap ? ` · 개인상한 ${short(p.per_person_cap)}` : ''}</div>
              </div>
            </div>
            <div className="bar"><div style={{ width: `${pct}%` }} /></div>
            <div className="card-row small">
              <span className="muted">사용 {short(p.used_amount)} / {short(p.amount)}</span>
              <strong>신청 가능 {short(usable(pools, p.id))}</strong>
            </div>
            {c.length > 1 && (
              <div className="muted tiny">
                {c.map((x) => `${x.level} 잔여 ${short(x.remaining_amount)}`).join(' · ')} — 가장 작은 금액까지 신청할 수 있습니다.
              </div>
            )}
          </article>
        );
      })}

      {mine.length > 0 && (
        <>
          <h2 className="section-title">진행 중인 내 신청</h2>
          {mine.slice(0, 5).map((a) => (
            <article className="card compact" key={a.id} onClick={() => go('mine')}>
              <div className="card-row">
                <div>
                  <div><strong>{a.customer_name}</strong> <span className="muted small">{a.app_no}</span></div>
                  <div className="muted small">자서 {a.sign_date} · 실행 {a.exec_date}</div>
                </div>
                <div className="right">
                  <StatusChip status={a.status} />
                  <div className="amount">{won(a.amount)}</div>
                </div>
              </div>
            </article>
          ))}
        </>
      )}
    </div>
  );
}
