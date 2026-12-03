// 금액 도우미 — 모든 금액은 원 단위 정수

const DIGITS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
const SMALL = ['', '십', '백', '천'];
const BIG = ['', '만', '억', '조'];

// 150000000 → "150,000,000"
export function comma(n) {
  if (n === null || n === undefined || n === '') return '';
  return Number(n).toLocaleString('ko-KR');
}

// 150000000 → "150,000,000원"
export function won(n) {
  return `${comma(n ?? 0)}원`;
}

// 150000000 → "일억오천만원" (입력 칸 아래 한글 부가표기)
export function hangul(n) {
  n = Math.floor(Number(n) || 0);
  if (n <= 0) return '';
  let out = '';
  let bigIdx = 0;
  while (n > 0) {
    const chunk = n % 10000;
    if (chunk > 0) {
      let s = '';
      let c = chunk;
      for (let i = 0; i < 4 && c > 0; i++) {
        const d = c % 10;
        // 모든 자리의 1에 '일'을 붙임 (예: 일십만원, 일백만원, 일천만원)
        if (d > 0) s = DIGITS[d] + SMALL[i] + s;
        c = Math.floor(c / 10);
      }
      out = s + BIG[bigIdx] + out;
    }
    n = Math.floor(n / 10000);
    bigIdx++;
  }
  return out + '원';
}

// 150000000 → "1억5,000만원" (목록·요약용 짧은 표기)
export function short(n) {
  n = Math.floor(Number(n) || 0);
  if (n === 0) return '0원';
  const sign = n < 0 ? '-' : '';
  n = Math.abs(n);
  const jo = Math.floor(n / 1e12);
  const eok = Math.floor((n % 1e12) / 1e8);
  const man = Math.floor((n % 1e8) / 1e4);
  const rest = n % 1e4;
  let s = '';
  if (jo) s += `${comma(jo)}조`;
  if (eok) s += `${comma(eok)}억`;
  if (man) s += `${comma(man)}만`;
  if (rest) s += comma(rest);
  return `${sign}${s}원`;
}

export function digitsOnly(str) {
  return String(str ?? '').replace(/[^\d]/g, '');
}

// 고객명 가림: 첫 글자와 마지막 글자만 남김 (DB와 같은 규칙)
export function maskName(name) {
  const s = Array.from(String(name ?? '').replace(/\s+/g, ''));
  if (s.length <= 1) return s.join('');
  if (s.length === 2) return `${s[0]}○`;
  return s[0] + '○'.repeat(s.length - 2) + s[s.length - 1];
}

// 시각을 한국시간 초 단위로: 2027-01-05 14:03:27
export function dateTimeSec(ts) {
  if (!ts) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
