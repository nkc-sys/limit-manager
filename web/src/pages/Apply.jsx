import { useEffect, useMemo, useState } from 'react';
import DateInput from '../components/DateInput';
import { supabase, errText } from '../lib/supabase';
import { short, won, hangul, maskName } from '../lib/money';
import { myPools, usable, periodText, lastDay, today, signWindow, execDayProblem, prevNextBusinessDay, productCap, nextProductCap, roundCapInfo, careerOk, chain } from '../lib/pools';
import { Field, MoneyInput, ErrorBox, Modal, Empty, ExecDayWarning } from '../components/ui';
import AddressInput, { addressTitle, addressDetail } from '../components/AddressInput';

export default function Apply({ ctx, go }) {
  const { me, pools, groupMembers, products } = ctx;
  const list = myPools(pools, me, groupMembers);
  const [poolId, setPoolId] = useState(list[0]?.id || '');
  const pool = pools.find((p) => p.id === poolId);
  const prodList = useMemo(
    () => products.filter((p) => p.active && (!pool || pool.loan_type === '통합' || pool.loan_type === p.loan_type)),
    [products, pool]
  );
  const [productId, setProductId] = useState('');
  const [customer, setCustomer] = useState('');
  const [amount, setAmount] = useState(null);
  const [signDate, setSignDate] = useState('');
  const [execDate, setExecDate] = useState('');
  const [address, setAddress] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);

  if (!list.length) return <div className="page"><Empty>지금 신청할 수 있는 한도가 없습니다.</Empty></div>;

  const avail = pool ? usable(pools, pool.id) : 0;
  const product = products.find((p) => String(p.id) === String(productId));
  const win = signWindow(execDate, product, ctx.holidaySet);
  // 자서 예정일: 상품 기간 규칙 + 한도풀 기간(차감은 자서일 기준) 둘 다 만족
  const maxOf = (...a) => a.filter(Boolean).sort().pop();
  const minOf = (...a) => a.filter(Boolean).sort()[0];
  const signMin = maxOf(today(), win?.from);
  const signMax = minOf(win?.to);
  const covers = (p, d) => d >= p.start_date && d <= lastDay(p);
  const signOutPool = signDate && pool && !covers(pool, signDate);
  // 신입풀: 오늘은 신입이어도 자서일에 입사 1년이 지나면 못 씀
  const newbieOk = (p, d) => careerOk(pools, p, me, d);
  const addYear = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCFullYear(x.getUTCFullYear() + 1); return x.toISOString().slice(0, 10); };
  // 신입으로 자서할 수 있는 마지막 날 = 입사 1주년 전날
  const newbieLast = me.join_date ? (() => { const d = new Date(`${me.join_date}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + 1); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })() : '-';
  const newbieBad = signDate && pool && !newbieOk(pool, signDate);
  const poolIsNewbie = pool && chain(pools, pool.id).some((x) => x.newbie_only);
  // 자서일을 고르면 그 날짜가 속한 한도로 자동 선택 (같은 단계 우선)
  useEffect(() => {
    if (!signDate || (pool && covers(pool, signDate) && newbieOk(pool, signDate))) return;
    const cand = list.filter((p) => covers(p, signDate) && newbieOk(p, signDate) && (!product || p.loan_type === '통합' || p.loan_type === product.loan_type));
    // 같은 단계 우선, 그다음 기간이 짧은(주간 등) 한도 우선
    const span = (p) => new Date(lastDay(p)) - new Date(p.start_date);
    cand.sort((a, b) => (a.level === pool?.level ? 0 : 1) - (b.level === pool?.level ? 0 : 1) || span(a) - span(b));
    if (cand[0]) setPoolId(cand[0].id);
  }, [signDate]); // eslint-disable-line react-hooks/exhaustive-deps
  const signBad = signDate && win && (signDate < (win.from || '0000') || signDate > win.to);
  // 1건 제한 금액은 자서 예정일 기준 (자서일을 고르기 전엔 오늘 기준으로 안내)
  const capDay = signDate || today();
  const cap = product ? productCap(ctx.productLimits, product.id, capDay) : null;
  const capNext = product ? nextProductCap(ctx.productLimits, product.id, capDay) : null;
  const overCap = amount && cap?.max_amount && amount > cap.max_amount;
  const capInfo = pool ? roundCapInfo(ctx, pool, me, product?.loan_type || (pool.loan_type !== '통합' ? pool.loan_type : '담보'), signDate) : null;
  const overPerson = amount && capInfo?.left != null && amount > capInfo.left;
  const over = amount && amount > avail;
  const execBad = execDayProblem(execDate, ctx.holidays);

  const submit = async () => {
    setErr('');
    if (!productId) return setErr('상품을 선택해 주세요.');
    if (!customer.trim()) return setErr('고객명을 입력해 주세요.');
    if (!amount) return setErr('신청 금액을 입력해 주세요.');
    if (overCap) return setErr(`자서일(${capDay}) 기준 1건 최대 ${won(cap.max_amount)}까지 신청할 수 있습니다.`);
    if (!address?.bcode) return setErr('물건지 주소를 검색해서 선택해 주세요.');
    if (!address.detail?.trim()) return setErr('물건지 상세주소(동·호수)를 입력해 주세요.');
    if (!signDate || !execDate) return setErr('실행 예정일과 자서 예정일을 입력해 주세요.');
    if (execBad) return setErr(`실행 예정일은 영업일이어야 합니다 (${execBad}).`);
    if (newbieBad) return setErr(poolIsNewbie
      ? `자서 예정일(${signDate})에는 입사 1년이 지나 신입 한도를 쓸 수 없습니다. 경력 한도를 골라 주세요.`
      : `자서 예정일(${signDate})에는 아직 입사 1년이 안 되어 경력 한도를 쓸 수 없습니다. 신입 한도를 골라 주세요.`);
    if (signOutPool) return setErr(`한도는 자서일 기준으로 차감됩니다. 자서 예정일이 [${pool.name}] 기간(${pool.start_date} ~ ${lastDay(pool)}) 안이어야 합니다.`);
    if (signBad) return setErr(`자서 예정일은 ${win.from || ''} ~ ${win.to} 사이여야 합니다.`);
    setBusy(true);
    const { data, error } = await supabase.rpc('apply_limit', {
      p_pool: poolId, p_product_id: Number(productId), p_customer_name: maskName(customer),
      p_amount: amount, p_sign_date: signDate, p_exec_date: execDate, p_address: address,
    });
    setBusy(false);
    if (error) return setErr(errText(error));
    setDone(data);
    setCustomer(''); setAmount(null); setAddress(null);
    ctx.reload();
  };

  return (
    <div className="page">
      {/* 폼 맨 위: 현재 신청 가능한 한도 현황 */}
      <section className="hero slim">
        <div className="hero-label">{pool?.name}</div>
        <div className="hero-title">이 한도로 신청 가능한 금액</div>
        <div className="hero-amount">{short(avail)}</div>
        <div className="hero-sub">{won(avail)}</div>
      </section>

      <section className="card form">
        <Field label="사용할 한도">
          <select value={poolId} onChange={(e) => { setPoolId(e.target.value); }}>
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                [{p.level}] {p.name} · 가능 {short(usable(pools, p.id))}
              </option>
            ))}
          </select>
        </Field>
        {pool && <div className="muted tiny">{periodText(pool)} · {pool.loan_type}</div>}

        <div className="grid2">
          <Field label="상품">
            <select value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">선택</option>
              {prodList.map((p) => <option key={p.id} value={p.id}>[{p.loan_type}] {p.name}</option>)}
            </select>
          </Field>
          <Field label="고객명" hint={customer.trim() ? `저장될 이름: ${maskName(customer)}` : '이름을 그대로 입력하면 가운데 글자는 자동으로 가려서 저장합니다.'}>
            <input value={customer} onChange={(e) => setCustomer(e.target.value)} placeholder="고객 이름" autoComplete="off" />
          </Field>
        </div>

        <AddressInput value={address} onChange={setAddress} />

        <MoneyInput label="신청 금액" value={amount} onChange={setAmount} />
        {over && <div className="warn">신청 가능 금액({won(avail)})을 넘습니다.</div>}
        {newbieBad && <div className="warn">{poolIsNewbie
          ? `신입 한도는 입사 1년이 되기 전날(${newbieLast})까지 자서하는 건만 쓸 수 있어요. 경력 한도로 신청해 주세요.`
          : `경력 한도는 입사 1년이 되는 날(${me.join_date ? addYear(me.join_date) : '-'})부터 자서하는 건만 쓸 수 있어요. 신입 한도로 신청해 주세요.`}</div>}
        {signOutPool && <div className="warn">자서 예정일이 이 한도 기간({pool.start_date} ~ {lastDay(pool)}) 밖입니다. 한도는 자서일 기준으로 차감돼요.</div>}
        {capInfo && (
          <div className={overPerson ? 'warn' : 'muted tiny'}>
            1인 한도({capInfo.kind}) — {capInfo.capType != null ? `${product?.loan_type || ''} ${short(capInfo.usedType)} / ${short(capInfo.capType)}` : ''}
            {capInfo.capType != null && capInfo.capAll != null ? ' · ' : ''}
            {capInfo.capAll != null ? `통합 ${short(capInfo.usedAll)} / ${short(capInfo.capAll)}` : ''}
            {capInfo.left != null ? ` · 남은 금액 ${short(capInfo.left)}` : ''}
          </div>
        )}
        {overCap && <div className="warn">자서일({capDay}) 기준 1건 최대 {won(cap.max_amount)}까지 신청할 수 있습니다.</div>}
        {product && (cap?.max_amount || capNext) && (
          <div className="muted tiny">
            {signDate ? `자서일(${signDate}) 기준 ` : ''}
            {cap?.max_amount ? `1건 신청 한도 ${short(cap.max_amount)}` : '1건 신청 한도 없음'}
            {capNext && ` · 자서일이 ${capNext.effective_from} 이후면 ${capNext.max_amount ? short(capNext.max_amount) : '제한 없음'}`}
          </div>
        )}

        <div className="grid2">
          <Field label="실행 예정일">
            <DateInput value={execDate} min={today()}
                       holidays={ctx.holidays} onChange={setExecDate} title="실행 예정일" />
          </Field>
          <Field label="자서 예정일">
            <DateInput value={signDate} min={signMin} max={signMax}
                       holidays={ctx.holidays} onChange={setSignDate} title="자서 예정일"
                       openAt={signMax} highlight={!!win}
                       note={win ? `자서 가능 기간 ${win.from || '제한 없음'} ~ ${win.to} · 고른 자서일이 속한 기간의 한도에서 차감됩니다` : '실행 예정일을 먼저 고르면 자서 가능 기간이 표시됩니다.'} />
          </Field>
        </div>
        <ExecDayWarning problem={execBad} alt={execBad ? prevNextBusinessDay(execDate, ctx.holidaySet) : null} onPick={setExecDate} />
        {win && !execBad && (
          <div className={`window-box ${signBad ? 'bad' : ''}`}>
            자서 가능 기간 <strong>{win.from || '제한 없음'} ~ {win.to}</strong>
            <div className="tiny">
              {product.max_days ? `실행일 포함 최장 ${product.max_days}일` : ''}
              {product.max_days && product.min_business_days ? ' · ' : ''}
              {product.min_business_days ? `실행일까지 최소 ${product.min_business_days}영업일` : ''}
            </div>
          </div>
        )}
        {!win && productId && !execDate && <div className="muted tiny">실행 예정일을 먼저 고르면 자서 가능 기간을 알려드립니다.</div>}

        <ErrorBox text={err} />
        <button className="btn primary block" disabled={busy || over || overCap || overPerson || signBad || signOutPool || newbieBad || !!execBad} onClick={submit}>
          {busy ? '신청 중…' : '신청하기'}
        </button>
        <div className="muted tiny center">신청하는 순간 한도가 확정됩니다. 자서 예정일 당일 밤 12시까지 자서 완료를 보고해 주세요.</div>
      </section>

      {done && (
        <Modal title="✓ 신청 완료" onClose={() => setDone(null)}
               footer={<>
                 <button className="btn" onClick={() => setDone(null)}>계속 신청</button>
                 <button className="btn primary" onClick={() => go('mine')}>내 신청 보기</button>
               </>}>
          <p className="big-amount">{won(done.amount)}</p>
          <p className="muted center">{hangul(done.amount)}</p>
          <dl className="kv">
            <dt>신청번호</dt><dd>{done.app_no}</dd>
            <dt>고객명</dt><dd>{done.customer_name}</dd>
            <dt>물건지</dt><dd>{addressTitle(done)} {addressDetail(done)}</dd>
            <dt>자서 / 실행</dt><dd>{done.sign_date} / {done.exec_date}</dd>
          </dl>
        </Modal>
      )}
    </div>
  );
}
