/* 주문 판매처(쇼핑몰) 배지
   shipments.store_id 는 채널 계정 아이디(NAVER_MAIN, CAFE24_MAIN …)이고,
   source_mode 는 그 행이 들어온 경로(ORDER_SYNC, EXCEL …)다.
   화면에는 store_id 로 쇼핑몰을 정하고, store_id 가 비어 있을 때만 source_mode 로 '엑셀' 을 붙인다.
   모르는 store_id 는 배지를 만들지 않는다 — 엉뚱한 이름을 붙이느니 안 붙이는 편이 낫다. */

const CHANNEL_RULES = [
  { key: 'naver', label: '네이버', prefixes: ['naver'] },
  { key: 'cafe24', label: '카페24', prefixes: ['cafe24'] },
  { key: 'coupang', label: '쿠팡', prefixes: ['coupang'] },
  { key: 'ably', label: '에이블리', prefixes: ['ably'] }
];

/* store_id 가 없을 때만 쓰는 경로 표시. 엑셀·수동 업로드로 직접 등록한 주문. */
const MANUAL_SOURCES = ['EXCEL', 'MANUAL', 'MANUAL_EXCEL'];

function norm(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function escHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

export function channelKeyOf(storeId) {
  const id = norm(storeId);
  if (!id) return '';
  for (let i = 0; i < CHANNEL_RULES.length; i++) {
    const rule = CHANNEL_RULES[i];
    if (rule.prefixes.some((p) => id.startsWith(p))) return rule.key;
  }
  return '';
}

/* { key, label, title } 또는 null. key 는 CSS 클래스(ch naver)로도 쓴다. */
export function channelBadge(ship) {
  if (!ship) return null;
  const key = channelKeyOf(ship.store_id);
  if (key) {
    const rule = CHANNEL_RULES.find((r) => r.key === key);
    const storeId = String(ship.store_id || '').trim();
    return {
      key: key,
      label: rule.label,
      title: rule.label + (storeId ? ' (' + storeId + ')' : '')
    };
  }
  if (MANUAL_SOURCES.includes(String(ship.source_mode || '').trim().toUpperCase())) {
    return { key: 'excel', label: '엑셀', title: '엑셀·수동 명세로 등록한 주문' };
  }
  return null;
}

/* 목록 행·티켓에 그대로 넣는 HTML. 배지가 없으면 빈 문자열(자리도 차지하지 않는다). */
export function channelBadgeHtml(ship) {
  const badge = channelBadge(ship);
  if (!badge) return '';
  return '<span class="ch ' + badge.key + '" title="' + escHtml(badge.title) + '">' + escHtml(badge.label) + '</span>';
}
