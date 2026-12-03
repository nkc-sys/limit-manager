// 폰의 뒤로가기 처리
//  · 팝업이 열려 있으면 → 가장 위 팝업만 닫힘
//  · 팝업이 없으면 → 이전 탭으로
//  · 홈에서 누르면 → "한 번 더 누르면 종료" 안내 후, 2초 안에 다시 누르면 종료

const stack = [];          // 열린 팝업들 (위가 마지막)
let skip = 0;              // 코드에서 history.back() 한 횟수 (그때 생기는 popstate는 무시)
let tabHandler = null;     // 탭 이동 처리 (App에서 등록)
let toastHandler = null;
let exitArmed = false;

window.addEventListener('popstate', (e) => {
  if (skip > 0) { skip -= 1; return; }
  if (stack.length) {
    const top = stack.pop();
    top.byBack = true;
    top.close();
    return;
  }
  const tab = e.state?.tab;
  if (tab) { tabHandler?.(tab); return; }
  // 맨 처음 화면까지 왔을 때: 바로 닫지 않고 한 번 더 확인
  if (!exitArmed) {
    exitArmed = true;
    history.pushState({ tab: 'home' }, '');
    tabHandler?.('home');
    toastHandler?.('뒤로가기를 한 번 더 누르면 앱이 닫힙니다.');
    setTimeout(() => { exitArmed = false; }, 2000);
  } else {
    history.back();
  }
});

// 팝업이 열릴 때 호출 → 닫을 때 쓸 함수를 돌려줌
export function pushModal(close) {
  const entry = { close, byBack: false };
  stack.push(entry);
  history.pushState({ modal: true }, '');
  return () => {
    // 버튼·바깥 클릭으로 닫힌 경우: 쌓아 둔 기록을 하나 되돌림
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    if (!entry.byBack) { skip += 1; history.back(); }
  };
}

export function initTabs(initial, onTab, onToast) {
  tabHandler = onTab;
  toastHandler = onToast;
  history.replaceState({ root: true }, '');
  history.pushState({ tab: initial }, '');
}

export function pushTab(tab) {
  history.pushState({ tab }, '');
}
