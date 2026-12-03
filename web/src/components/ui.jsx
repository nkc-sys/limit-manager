import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pushModal } from '../lib/backnav';
import { comma, digitsOnly, hangul } from '../lib/money';

// 팝업: 폰에서도 전체 화면이 아닌 라운드 박스
export function Modal({ title, onClose, children, footer }) {
  // 폰 뒤로가기: 이 팝업만 닫히게
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => pushModal(() => closeRef.current?.()), []);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // 팝업은 body에 바로 붙여서 바깥 요소(라벨 등)의 영향을 받지 않게
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="닫기">✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}

// 금액 입력: 원 단위, 입력과 동시에 천 단위 쉼표, 아래에 한글 금액
export function MoneyInput({ value, onChange, label, placeholder = '0', autoFocus }) {
  const ref = useRef(null);
  const caret = useRef(null);

  useLayoutEffect(() => {
    if (caret.current === null || !ref.current) return;
    // 커서 앞 숫자 개수를 유지하도록 위치 복원
    const text = ref.current.value;
    let digits = 0;
    let pos = 0;
    while (pos < text.length && digits < caret.current) {
      if (/\d/.test(text[pos])) digits++;
      pos++;
    }
    ref.current.setSelectionRange(pos, pos);
    caret.current = null;
  });

  const handle = (e) => {
    const raw = e.target.value;
    const before = raw.slice(0, e.target.selectionStart ?? raw.length);
    caret.current = digitsOnly(before).replace(/^0+(?=\d)/, '').length;
    const d = digitsOnly(raw).replace(/^0+(?=\d)/, '').slice(0, 15);
    onChange(d === '' ? null : Number(d));
  };

  return (
    <label className="field">
      {label && <span className="field-label">{label}</span>}
      <div className="money-box">
        <input
          ref={ref}
          inputMode="numeric"
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder={placeholder}
          value={value ? comma(value) : ''}
          onChange={handle}
        />
        <span className="unit">원</span>
      </div>
      <span className="hangul">{value ? hangul(value) : ' '}</span>
    </label>
  );
}

export function Field({ label, children, hint }) {
  return (
    <label className="field">
      {label && <span className="field-label">{label}</span>}
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

// 저장 버튼: 성공하면 「✓ 저장 완료」
export function SaveButton({ onSave, label = '저장', doneLabel = '✓ 저장 완료', disabled, onDone, className = '' }) {
  const [state, setState] = useState('idle');
  const click = async () => {
    if (state === 'busy') return;
    setState('busy');
    const ok = await onSave();
    if (ok === false) { setState('idle'); return; }
    setState('done');
    setTimeout(() => { setState('idle'); onDone?.(); }, 900);
  };
  return (
    <button className={`btn primary ${className}`} disabled={disabled || state === 'busy'} onClick={click}>
      {state === 'done' ? doneLabel : state === 'busy' ? '처리 중…' : label}
    </button>
  );
}

export function ErrorBox({ text }) {
  if (!text) return null;
  return <div className="error-box">{text}</div>;
}

const STATUS_CLASS = {
  확정: 'st-ok', 확인필요: 'st-wait', 자서완료: 'st-sign', 실행: 'st-done',
  반납: 'st-off', 자동반납: 'st-no',
};
export function StatusChip({ status }) {
  return <span className={`chip ${STATUS_CLASS[status] || ''}`}>{status}</span>;
}

export function Segmented({ options, value, onChange }) {
  return (
    <div className={`segmented ${options.length > 4 ? 'scroll' : ''}`} role="group">
      {options.map((o) => {
        const v = typeof o === 'string' ? o : o.value;
        const l = typeof o === 'string' ? o : o.label;
        return (
          <button type="button" key={v} aria-pressed={value === v}
                  className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>
        );
      })}
    </div>
  );
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

// 실행 예정일이 영업일이 아닐 때 안내 + 앞뒤 영업일로 바로 바꾸기
export function ExecDayWarning({ problem, alt, onPick }) {
  if (!problem) return null;
  return (
    <div className="window-box bad">
      <span>실행 예정일은 영업일이어야 합니다 ({problem}).</span>
      <div className="row-gap" style={{ marginTop: 6 }}>
        <button type="button" className="btn" onClick={() => onPick(alt.prev)}>앞 영업일 {alt.prev.slice(5)}</button>
        <button type="button" className="btn" onClick={() => onPick(alt.next)}>뒤 영업일 {alt.next.slice(5)}</button>
      </div>
    </div>
  );
}
