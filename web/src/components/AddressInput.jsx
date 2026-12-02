import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui';

// 물건지 주소: 카카오(다음) 우편번호 검색으로만 입력 → 법정동 코드까지 정규화해서 저장
// 실적 가중치는 법정동 코드(10자리)로 국토부 실거래 자료와 연결합니다.

// 카카오 공식 경로 (t1.daumcdn.net은 2026년 말 종료 예정)
const SCRIPT = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
const Postcode = () => window.kakao?.Postcode || window.daum?.Postcode;
let loading = null;
function loadPostcode() {
  if (Postcode()) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT;
      s.onload = resolve;
      s.onerror = () => { loading = null; reject(new Error('주소 검색을 불러오지 못했습니다.')); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

// 검색 결과 → 저장 형식
export function normalizeAddress(d) {
  const bname = [d.bname1, d.bname].filter(Boolean).join(' ') || d.bname || '';
  return {
    roadAddress: d.roadAddress || d.autoRoadAddress || '',
    jibunAddress: d.jibunAddress || d.autoJibunAddress || '',
    sido: d.sido || '',
    sigungu: d.sigungu || '',
    sigunguCode: d.sigunguCode || (d.bcode || '').slice(0, 5),
    bname,
    bcode: d.bcode || '',
    buildingName: d.buildingName || '',
    apartment: d.apartment || 'N',
    zonecode: d.zonecode || '',
    buildingCode: d.buildingCode || '',
  };
}

export function addressDetail(a) {
  return (a?.detail ?? a?.addr_detail) || '';
}

export function addressTitle(a) {
  if (!a) return '';
  const area = [a.sido ?? a.addr_sido, a.sigungu ?? a.addr_sigungu, a.bname ?? a.addr_bname].filter(Boolean).join(' ');
  const bld = a.buildingName ?? a.addr_building;
  return bld ? `${area} · ${bld}` : area;
}

export default function AddressInput({ value, onChange, label = '물건지 주소' }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      {value ? (
        <button type="button" className="addr-picked" onClick={() => setOpen(true)}>
          <strong>{addressTitle(value)}</strong>
          <span className="muted tiny">{value.roadAddress || value.jibunAddress}</span>
          <span className="addr-change">변경</span>
        </button>
      ) : (
        <button type="button" className="btn addr-btn" onClick={() => setOpen(true)}>
          <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }}>
            <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M15.5 15.5 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>주소 검색
        </button>
      )}
      {value && (
        <input className="addr-detail" value={value.detail || ''} placeholder="상세주소 (예: 101동 1203호)"
               onChange={(e) => onChange({ ...value, detail: e.target.value })} />
      )}
      <span className="field-hint">단지명이나 도로명+건물번호로 검색한 뒤, 동·호수까지 입력하세요.</span>
      {open && (
        <PostcodeModal onClose={() => setOpen(false)}
                       onPick={(d) => { onChange({ ...normalizeAddress(d), detail: value?.detail || '' }); setOpen(false); }} />
      )}
    </div>
  );
}

function PostcodeModal({ onClose, onPick }) {
  const box = useRef(null);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  const [err, setErr] = useState('');
  // 한 번만 띄움: 화면이 다시 그려져도(키보드·자동 새로고침) 검색 창이 초기화되지 않게
  useEffect(() => {
    let alive = true;
    loadPostcode().then(() => {
      if (!alive || !box.current || box.current.childElementCount) return;
      const P = Postcode();
      new P({
        oncomplete: (d) => pickRef.current(d),
        width: '100%',
        height: '100%',
        animation: false,
        hideMapBtn: true,
        hideEngBtn: true,
      }).embed(box.current, { autoClose: false });
    }).catch((e) => setErr(e.message));
    return () => { alive = false; };
  }, []);
  return (
    <Modal title="물건지 주소 검색" onClose={onClose}>
      {err ? <div className="error-box">{err}</div> : <div ref={box} className="postcode-box" />}
    </Modal>
  );
}
