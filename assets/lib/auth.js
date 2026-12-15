/* 로그인과 권한
   - Supabase Auth 세션을 브라우저에 유지한다 (persistSession).
   - 로그인한 계정의 user_permissions 행을 읽어 화면에 적용한다.
   - 권한 판정은 화면에서 한 번 더 막는 용도이고, 실제 차단은 DB 의 RLS 와 함수가 한다. */

export const PERMISSION_KEYS = [
  'can_outbound',
  'can_inbound',
  'can_print_label',
  'can_adjust_stock',
  'can_manage_products',
  'is_admin'
];

export const PERMISSION_LABELS = {
  can_outbound: '출고 검수',
  can_inbound: '입고 처리',
  can_print_label: '라벨 출력',
  can_adjust_stock: '재고 수정',
  can_manage_products: '상품 관리',
  is_admin: '관리자'
};

/* 권한을 확인할 수 없을 때(로컬 모드) 쓰는 기본값: 모든 기능 허용 */
export const LOCAL_PERMISSIONS = {
  user_id: '',
  email: '',
  display_name: '',
  is_admin: true,
  can_outbound: true,
  can_inbound: true,
  can_print_label: true,
  can_adjust_stock: true,
  can_manage_products: true,
  is_active: true
};

export function createWmsClient(url, key) {
  return supabase.createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'analo.wms.auth'
    }
  });
}

/* 로그인 계정의 권한 행. 없으면 null */
export async function fetchPermissions(client, userId) {
  const res = await client
    .from('user_permissions')
    .select('user_id,email,display_name,is_admin,can_outbound,can_inbound,can_print_label,can_adjust_stock,can_manage_products,is_active')
    .eq('user_id', userId)
    .maybeSingle();
  if (res.error) {
    const err = new Error(res.error.message || '권한을 읽지 못했습니다');
    err.code = res.error.code;
    throw err;
  }
  return res.data || null;
}

/* 로그인 오류 문구를 사람이 읽는 말로 */
export function loginErrorMessage(err) {
  const code = (err && (err.code || err.status)) || '';
  const msg = String((err && err.message) || '');
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return '이메일 또는 비밀번호가 맞지 않습니다.';
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(msg)) return '이메일 확인이 끝나지 않은 계정입니다. 관리자에게 문의하세요.';
  if (/fetch|network|failed to fetch/i.test(msg)) return '서버에 연결하지 못했습니다. 네트워크를 확인하세요.';
  if (/rate limit|too many/i.test(msg)) return '시도가 너무 많습니다. 잠시 후 다시 시도하세요.';
  return msg || '로그인하지 못했습니다.';
}

/* 해야 할 일이 권한 때문에 막혔을 때 보여 줄 말 */
export function forbiddenMessage(need) {
  const label = PERMISSION_LABELS[need] || need || '';
  return label ? label + ' 권한이 없습니다. 관리자에게 요청하세요.' : '권한이 없습니다. 관리자에게 요청하세요.';
}
