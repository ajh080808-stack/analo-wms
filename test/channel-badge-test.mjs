/* 판매처 배지(channelBadge) 검증 (DB 없이)
   실제 운영 DB shipments 값: NAVER_MAIN / CAFE24_MAIN (source_mode ORDER_SYNC), store_id null + EXCEL.
   - store_id 앞부분으로 쇼핑몰을 정한다(대소문자·공백 무시)
   - store_id 가 없을 때만 source_mode 로 '엑셀'
   - 모르는 store_id 는 배지를 만들지 않는다
   - 나오는 HTML 은 22자 안쪽의 작은 span 하나, 값은 전부 이스케이프된다 */

const { channelKeyOf, channelBadge, channelBadgeHtml } = await import('../assets/lib/channel.js');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. store_id → 채널 ---------- */

const cases = [
  ['NAVER_MAIN', 'naver', '네이버'],
  ['naver_main', 'naver', '네이버'],
  [' Naver_Main ', 'naver', '네이버'],
  ['CAFE24_MAIN', 'cafe24', '카페24'],
  ['cafe24_2', 'cafe24', '카페24'],
  ['COUPANG_MAIN', 'coupang', '쿠팡'],
  ['ABLY_MAIN', 'ably', '에이블리']
];
for (const [storeId, key, label] of cases) {
  const b = channelBadge({ store_id: storeId, source_mode: 'ORDER_SYNC' });
  check(b && b.key === key && b.label === label, storeId + ' → ' + label, b);
}

check(channelKeyOf('PICKSCON_MAIN') === '', '모르는 store_id 는 빈 키');
check(channelBadge({ store_id: 'PICKSCON_MAIN', source_mode: 'ORDER_SYNC' }) === null,
  '모르는 store_id 는 배지 없음(엉뚱한 이름을 붙이지 않는다)');
check(channelBadge({ store_id: null, source_mode: 'ORDER_SYNC' }) === null, 'store_id 없고 경로가 주문연동이면 배지 없음');
check(channelBadge({}) === null, '빈 행은 배지 없음');
check(channelBadge(null) === null, 'null 은 배지 없음');

/* ---------- 2. store_id 가 없을 때만 경로(엑셀) ---------- */

const excel = channelBadge({ store_id: null, source_mode: 'EXCEL' });
check(excel && excel.key === 'excel' && excel.label === '엑셀', 'store_id null + EXCEL → 엑셀', excel);
check(channelBadge({ store_id: '', source_mode: 'excel' }) !== null, 'source_mode 소문자도 엑셀');
check(channelBadgeHtml({ store_id: null, source_mode: 'MANUAL' }).includes('엑셀'), 'MANUAL 업로드도 엑셀 배지');
const both = channelBadge({ store_id: 'NAVER_MAIN', source_mode: 'EXCEL' });
check(both && both.key === 'naver', 'store_id 가 있으면 경로보다 채널이 우선', both);

/* ---------- 3. HTML ---------- */

const html = channelBadgeHtml({ store_id: 'NAVER_MAIN', source_mode: 'ORDER_SYNC' });
check(html === '<span class="ch naver" title="네이버 (NAVER_MAIN)">네이버</span>', '네이버 배지 HTML', html);
check(channelBadgeHtml({ store_id: 'CAFE24_MAIN' }) === '<span class="ch cafe24" title="카페24 (CAFE24_MAIN)">카페24</span>',
  '카페24 배지 HTML', channelBadgeHtml({ store_id: 'CAFE24_MAIN' }));
check(channelBadgeHtml({ store_id: null, source_mode: 'EXCEL' }) === '<span class="ch excel" title="엑셀·수동 명세로 등록한 주문">엑셀</span>',
  '엑셀 배지 HTML', channelBadgeHtml({ store_id: null, source_mode: 'EXCEL' }));
check(channelBadgeHtml({ store_id: 'PICKSCON_MAIN' }) === '', '배지가 없으면 빈 문자열(자리도 차지하지 않음)');
check(channelBadgeHtml(null) === '', 'null 행도 빈 문자열');
check(!/["'<>]/.test(html.replace(/^<span class="ch naver" title="네이버 \(NAVER_MAIN\)">네이버<\/span>$/, '')),
  '배지 HTML 은 span 하나로 끝난다', html);
const xss = channelBadgeHtml({ store_id: 'NAVER_<b>"x"', source_mode: '' });
check(!xss.includes('<b>') && xss.includes('&lt;b&gt;') && xss.includes('&quot;x&quot;'),
  'title 안의 store_id 는 이스케이프', xss);

/* ---------- 4. 실제 운영 DB 분포(2026-12-17) 그대로 ---------- */

const prod = [
  { store_id: 'NAVER_MAIN', source_mode: 'ORDER_SYNC' },
  { store_id: 'CAFE24_MAIN', source_mode: 'ORDER_SYNC' },
  { store_id: null, source_mode: 'EXCEL' }
].map((s) => (channelBadge(s) || {}).label || '(없음)');
check(prod.join(',') === '네이버,카페24,엑셀', '운영 DB 3종(NAVER_MAIN·CAFE24_MAIN·EXCEL)이 모두 배지로 표시', prod);

/* ---------- 5. 화면 배선: 목록 행과 검수 티켓에 실제로 들어가는지 ---------- */

const { readFileSync } = await import('node:fs');
const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const listFn = appSrc.slice(appSrc.indexOf('function listRowHtml'), appSrc.indexOf('function lastImportText'));
check(listFn.includes('channelBadgeHtml(s)'), '목록 행(수하인 이름 옆)에 배지 HTML');
check(listFn.includes("' ' + chan.label"), '목록 행 aria-label 에도 판매처');
const ticketFn = appSrc.slice(appSrc.indexOf('function renderTicket'), appSrc.indexOf('function renderScanState'));
check(ticketFn.includes('channelBadgeHtml(ship)'), '검수 티켓 상단에 배지 HTML');

console.log(failed ? ('\nFAILED ' + failed) : '\nALL PASS');
process.exit(failed ? 1 : 0);
