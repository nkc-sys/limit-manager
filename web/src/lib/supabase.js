import { createClient } from '@supabase/supabase-js';

// 공개용 키(publishable) — 화면에 들어가도 되는 값입니다.
// secret / service_role 키는 절대 여기에 넣지 마세요.
const SUPABASE_URL = 'https://gckfksbwzgrvroxwkzpb.supabase.co';
const SUPABASE_KEY = 'sb_publishable_-hF2nQQCa0tMO0TOS80B4g_6SWqS56Q';

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// DB 함수 오류 문구를 그대로 보여주기
export function errText(error) {
  if (!error) return '';
  const m = error.message || String(error);
  if (/failed to fetch|load failed|networkerror/i.test(m)) {
    return '인터넷 연결이 끊겨 처리하지 못했습니다. 연결을 확인한 뒤 다시 눌러 주세요. (저장된 상태는 목록에서 확인할 수 있습니다)';
  }
  return m;
}
