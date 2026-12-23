/* 재고 동기화 급락 보류(BLOCKED) 알림 — 화면 표시용 순수 헬퍼 (마이그레이션 024)
   운영 DB 함수 wms_sync_get_blocked() 가 돌려주는 항목 하나를 사람이 읽는 말로 바꾼다.
   항목 예: { listing_id, sku, product_name, option_name, store_id, platform, channel_role,
              last_pushed_qty, target_qty, blocked_reason, blocked_at } */

export function syncBlockItems(data) {
  if (!data || data.ok === false) return [];
  const arr = Array.isArray(data.items) ? data.items : [];
  return arr.filter((it) => it && Number(it.listing_id) > 0);
}

export function syncBlockChannelKey(item) {
  const role = String((item && item.channel_role) || '');
  if (role === 'naver_option' || role === 'naver_single') return 'naver';
  if (role === 'cafe24') return 'cafe24';
  const platform = String((item && item.platform) || '').toUpperCase();
  const store = String((item && item.store_id) || '').toUpperCase();
  if (platform === 'NAVER' || store.indexOf('NAVER') === 0) return 'naver';
  if (platform === 'CAFE24' || store.indexOf('CAFE24') === 0) return 'cafe24';
  if (platform === 'COUPANG' || store.indexOf('COUPANG') === 0) return 'coupang';
  return '';
}

/* 채널 이름: 네이버 옵션형 · 네이버 낱개형 · 카페24 */
export function syncBlockChannelLabel(item) {
  const role = String((item && item.channel_role) || '');
  if (role === 'naver_option') return '네이버 옵션형';
  if (role === 'naver_single') return '네이버 낱개형';
  if (role === 'cafe24') return '카페24';
  const key = syncBlockChannelKey(item);
  if (key === 'naver') return '네이버';
  if (key === 'cafe24') return '카페24';
  if (key === 'coupang') return '쿠팡';
  return String((item && (item.store_id || item.platform)) || '채널');
}

/* 사이트 목표 수량 − 채널에 마지막으로 보낸 수량. 모르면 null. */
export function syncBlockDelta(item) {
  const last = item && item.last_pushed_qty;
  const target = item && item.target_qty;
  if (last == null || target == null) return null;
  const d = Number(target) - Number(last);
  return Number.isFinite(d) ? d : null;
}

/* "채널 29개 → 사이트 6개 (−23)" */
export function syncBlockShiftText(item) {
  const last = item && item.last_pushed_qty;
  const target = item && item.target_qty;
  const from = last == null ? '—' : String(last) + '개';
  const to = target == null ? '—' : String(target) + '개';
  const d = syncBlockDelta(item);
  let tail = '';
  if (d != null && d !== 0) tail = ' (' + (d < 0 ? '−' + Math.abs(d) : '+' + d) + ')';
  return '채널 ' + from + ' → 사이트 ' + to + tail;
}

/* "정말 네이버 옵션형 재고를 29개 → 6개로 바꿀까요?" */
export function syncBlockConfirmTitle(item) {
  const last = item && item.last_pushed_qty;
  const target = item && item.target_qty;
  const from = last == null ? '—' : String(last) + '개';
  const to = target == null ? '—' : String(target) + '개';
  return '정말 ' + syncBlockChannelLabel(item) + ' 재고를 ' + from + ' → ' + to + '로 바꿀까요?';
}

/* 일괄 확인창 본문: 채널·수량 한 줄씩을 ' · ' 로 잇는다 */
export function syncBlockBatchDetail(items) {
  return (items || [])
    .map((it) => syncBlockChannelLabel(it) + ' ' + syncBlockShiftText(it))
    .join(' · ');
}

/* 상품명(products.name)이 없을 때의 대체 표시 */
export function syncBlockProductName(item, productName) {
  const name = String(productName || (item && item.product_name) || (item && item.sku) || '').trim();
  return name || '상품';
}

/* 모달 카드의 둘째 줄: SKU · 옵션명 */
export function syncBlockSubline(item) {
  const parts = [];
  if (item && item.sku) parts.push(String(item.sku));
  if (item && item.option_name) parts.push(String(item.option_name));
  return parts.join(' · ');
}
