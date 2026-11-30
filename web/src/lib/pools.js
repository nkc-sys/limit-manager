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
export function usable(pools, id) {
  const c = chain(pools, id);
  if (!c.length) return 0;
  return Math.max(0, Math.min(...c.map((p) => Number(p.remaining_amount))));
}

export function canUse(p, me, groupMembers) {
  if (!me) return false;
  if (p.level === '법인') return true;
  if (p.level === '팀') return p.team_id === me.team_id;
  if (p.level === '개인') return p.member_id === me.id;
  if (p.level === '그룹') return groupMembers.some((g) => g.pool_id === p.id && g.member_id === me.id);
  return false;
}

// 신청에 쓸 수 있는 풀: 자격이 있고 기간이 남은 것.
// 하위 풀(팀·그룹·개인)이 있으면 그걸 먼저 보여줍니다.
export function myPools(pools, me, groupMembers) {
  const order = { 개인: 0, 그룹: 1, 팀: 2, 법인: 3 };
  return pools
    .filter((p) => isOpen(p) && canUse(p, me, groupMembers))
    .sort((a, b) => order[a.level] - order[b.level] || a.start_date.localeCompare(b.start_date));
}

export function periodText(p) {
  const f = (s) => s.slice(5).replace('-', '.');
  const end = lastDay(p);
  return `${p.start_date.slice(0, 4)}.${f(p.start_date)} ~ ${f(end)}${p.closed_at ? ' (조기종료)' : ''}`;
}
