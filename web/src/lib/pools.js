import { short } from './money';
// 한도풀 계산 도우미 (표시용 — 실제 판정은 DB 함수가 합니다)

export function today() {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d - off).toISOString().slice(0, 10);
}

export function lastDay(p) {
  // 조기 종료일 전날까지 사용 가능
  if (p.closed_at) {
    const d = new Date(p.closed_at);
    d.setDate(d.getDate() - 1);
    const s = d.toISOString().slice(0, 10);
    return s < p.end_date ? s : p.end_date;
  }
  return p.end_date;
}

export function isOpen(p, on = today()) {
  return lastDay(p) >= on && p.start_date <= lastDay(p);
}

// 자신 → 상위 순서
export function chain(pools, id) {
  const byId = Object.fromEntries(pools.map((p) => [p.id, p]));
  const out = [];
  let cur = byId[id];
  while (cur) { out.push(cur); cur = cur.parent_id ? byId[cur.parent_id] : null; }
  return out;
}

// 이 풀로 신청할 수 있는 금액 = 자신과 상위 풀 잔여 중 가장 작은 값
//  하위로 나눠 준 풀은 '공용 몫'(나눠 주고 남은 금액, 반납분 포함)까지만
export function usable(pools, id) {
  const c = chain(pools, id);
  if (!c.length) return 0;
  const vals = c.map((p) => Number(p.remaining_amount));
  if (c[0].common_amount != null) vals.push(Number(c[0].common_amount));
  return Math.max(0, Math.min(...vals));
}

// 법인으로 반납된 하위 풀
export const isReleased = (p) => !!p?.released_at && p.level !== '법인';

// 경력·신입 구분: 자신과 상위 풀 중 하나라도 신입 전용/경력 전용이면 그 날짜 기준으로 판단
export function careerOk(pools, p, me, on) {
  return chain(pools, p.id).every((x) => (!x.newbie_only || isNewbie(me, on)) && (!x.career_only || !isNewbie(me, on)));
}

export function canUse(p, me, groupMembers, pools) {
  if (!me) return false;
  if (isReleased(p)) return false;
  // 기간 중 어느 날이든 자격이 생기면 목록에 보임 (실제 판단은 자서일 기준)
  if (pools && !careerOk(pools, p, me, today()) && !careerOk(pools, p, me, p.end_date)) return false;
  if (p.level === '법인') return true;
  if (p.level === '팀') return p.team_id === me.team_id;
  if (p.level === '개인') return p.member_id === me.id;
  if (p.level === '그룹' && (p.newbie_only || p.career_only)) return true;  // 위 careerOk 로 판단
  if (p.level === '그룹') return groupMembers.some((g) => g.pool_id === p.id && g.member_id === me.id);
  return false;
}

// 신청에 쓸 수 있는 풀: 자격이 있고 기간이 남은 것.
// 하위 풀(팀·그룹·개인)이 있으면 그걸 먼저 보여줍니다.
export function myPools(pools, me, groupMembers) {
  const order = { 개인: 0, 그룹: 1, 팀: 2, 법인: 3 };
  return pools
    .filter((p) => isOpen(p) && canUse(p, me, groupMembers, pools))
    .sort((a, b) => order[a.level] - order[b.level] || a.start_date.localeCompare(b.start_date));
}

export function periodText(p) {
  const f = (s) => s.slice(5).replace('-', '.');
  const end = lastDay(p);
  const endTxt = end.slice(0, 4) === p.start_date.slice(0, 4) ? f(end) : `${end.slice(0, 4)}.${f(end)}`;
  return `${p.start_date.slice(0, 4)}.${f(p.start_date)} ~ ${endTxt}${p.closed_at ? ' (조기종료)' : ''}`;
}

// ---------- 자서 가능 기간 (DB 규칙과 같은 계산, 화면 안내용) ----------
function addDays(s, n) {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function isBusinessDay(s, holidaySet) {
  const dow = new Date(`${s}T00:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6 && !holidaySet.has(s);
}
// 영업일 N일을 남기는 가장 늦은 자서일 (자서일 다음날 ~ 실행일 포함)
export function latestSignDate(exec, n, holidaySet) {
  let d = exec;
  let cnt = 0;
  while (cnt < n) {
    if (isBusinessDay(d, holidaySet)) cnt++;
    d = addDays(d, -1);
  }
  return d;
}
// 실행일 포함 최장 N일 전
export function earliestSignDate(exec, maxDays) {
  return addDays(exec, -(maxDays - 1));
}
export function signWindow(exec, product, holidaySet) {
  if (!exec || !product) return null;
  return {
    from: product.max_days ? earliestSignDate(exec, product.max_days) : null,
    to: product.min_business_days ? latestSignDate(exec, product.min_business_days, holidaySet) : exec,
  };
}

// 실행 보고 기한: 실행 예정일 다음 영업일
export function nextBusinessDay(s, holidaySet) {
  let d = addDays(s, 1);
  while (!isBusinessDay(d, holidaySet)) d = addDays(d, 1);
  return d;
}
// 화면 표시용 상태 보조 정보
export function appAlert(a, holidaySet, limits) {
  const t = today();
  // 1건 제한 금액은 자서일 기준 — 규제 전에 등록했어도 자서일이 시행일 이후면 초과
  if (limits && ['확정', '확인필요'].includes(a.status)) {
    const c = productCap(limits, a.product_id, a.sign_date);
    if (c?.max_amount && Number(a.amount) > c.max_amount) {
      return { level: 'bad', text: `자서일 기준 1건 한도(${short(c.max_amount)}) 초과 — 일정을 앞당기거나 반납 후 다시 신청` };
    }
  }
  if (a.carried_at && ['확정', '확인필요'].includes(a.status) && (Date.now() - new Date(a.carried_at)) < 3 * 864e5) {
    return { level: 'warn', text: `한도 조정으로 자서일이 ${a.sign_date}로 이월되었습니다 — 고객 일정 확인` };
  }
  if (a.status === '확인필요') return { level: 'bad', text: '자서 미보고 — 오늘 12시까지 보고하지 않으면 자동 반납' };
  if (a.status === '확정' && a.sign_date === t) return { level: 'warn', text: '오늘 자서 예정 — 밤 12시까지 보고' };
  if (a.status === '확정' && a.sign_date < t) return { level: 'bad', text: '자서 예정일 지남' };
  if (a.status === '자서완료' && t > nextBusinessDay(a.exec_date, holidaySet)) return { level: 'bad', text: '실행 미보고' };
  if (a.status === '자서완료' && a.exec_date <= t) return { level: 'warn', text: '실행 보고 필요' };
  return null;
}

// 실행 예정일 검사: 영업일이 아니면 이유를 돌려줌
const WD = ['일', '월', '화', '수', '목', '금', '토'];
export function execDayProblem(s, holidays) {
  if (!s) return null;
  const dow = new Date(`${s}T00:00:00Z`).getUTCDay();
  const h = (holidays || []).find((x) => x.day === s);
  if (dow === 0 || dow === 6) return `${WD[dow]}요일`;
  if (h) return h.name;
  return null;
}
export function prevNextBusinessDay(s, holidaySet) {
  let p = addDays(s, -1);
  while (!isBusinessDay(p, holidaySet)) p = addDays(p, -1);
  return { prev: p, next: nextBusinessDay(s, holidaySet) };
}

// 상품별 1건 신청 제한 금액 (DB와 같은 규칙)
export function productCap(limits, productId, on = today()) {
  const rows = (limits || [])
    .filter((l) => l.product_id === Number(productId) && l.effective_from <= on && (!l.effective_to || l.effective_to >= on))
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.id - a.id);
  return rows[0] || null;   // { max_amount: null } = 제한 없음
}
export function nextProductCap(limits, productId, on = today()) {
  return (limits || [])
    .filter((l) => l.product_id === Number(productId) && l.effective_from > on)
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from))[0] || null;
}

// 신입: 기준일에 입사 1년 미만 (DB와 같은 규칙)
export function isNewbie(m, on) {
  if (!m?.join_date) return false;
  const d = new Date(`${on}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return m.join_date > d.toISOString().slice(0, 10);
}

// 월 배정의 1인 최대한도와 이미 쓴 금액 (화면 안내용)
export function roundCapInfo(ctx, pool, me, loanType, signDate) {
  if (!pool?.round_id) return null;
  const round = (ctx.rounds || []).find((r) => r.id === pool.round_id);
  if (!round || !round.caps || !Object.keys(round.caps).length) return null;
  const kind = isNewbie(me, signDate || today()) ? '신입' : '경력';
  const caps = round.caps[kind] || {};
  const periodPools = new Set(ctx.pools.filter((p) => p.round_id === round.id && p.period_no === pool.period_no).map((p) => p.id));
  const mine = ctx.apps.filter((a) => a.member_id === me.id && periodPools.has(a.pool_id) && ['확정', '확인필요', '자서완료', '실행'].includes(a.status));
  const usedType = mine.filter((a) => a.loan_type === loanType).reduce((s, a) => s + Number(a.amount), 0);
  const usedAll = mine.reduce((s, a) => s + Number(a.amount), 0);
  const capType = caps[loanType] ? Number(caps[loanType]) : null;
  const capAll = caps['통합'] ? Number(caps['통합']) : null;
  const left = [capType != null ? capType - usedType : null, capAll != null ? capAll - usedAll : null].filter((v) => v != null);
  return { kind, capType, capAll, usedType, usedAll, left: left.length ? Math.max(0, Math.min(...left)) : null };
}
