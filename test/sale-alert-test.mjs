/* 🎉 팔렸습니다 알림 검증 (DB·브라우저 없이)
   - lib/salealert.js 순수 함수: 새 주문 → 알림, 자동 처리 결과 → 알림, 중복 합치기, 머리글·탭 제목
   - 발송처리 거절(취소·반품·클레임) 판정과 빨간 경고 문구
   - 소스 배선: requireInteraction:true · silent:true · onclick 포커스, document.title, 취소 경고 모달,
     index.html #saleAlert 컨테이너, 캐시 버전
*/

const { readFileSync } = await import('node:fs');
const sa = await import('../assets/lib/salealert.js');

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 새 주문 → 팔렸습니다 알림 ---------- */
const PRODUCTS = [
  { sku: 'IP-6S-64-SG', name: '아이폰 6S 스페이스 그레이 64GB' },
  { sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB' }
];
const SHIPS = [
  {
    shipment_id: 701, recipient: '김민수', order_no: '2026121701234567', total_qty: 2,
    store_id: 'NAVER_MAIN', created_at: '2026-12-17T17:09:00+09:00'
  },
  {
    shipment_id: 702, recipient: '이영희', order_no: 'ORD-702', total_qty: 1,
    store_id: 'CAFE24_MAIN', created_at: '2026-12-17T17:11:00+09:00'
  }
];
const ITEMS = [
  { id: 11, shipment_id: 701, sku: 'IP-6S-64-SG', clean_item_name: '아이폰 6S', required_qty: 2 },
  { id: 12, shipment_id: 702, sku: 'IP-XS-256-SV', clean_item_name: '아이폰 XS', required_qty: 1 }
];

{
  const alerts = sa.shipmentsToAlerts(SHIPS, ITEMS, PRODUCTS);
  check(alerts.length === 2, '새 주문 2건 → 알림 2건', alerts.length);
  check(alerts[0].kind === 'sale' && alerts[0].color === 'sale', '새 주문 알림 kind=sale');
  check(alerts[0].key === 'ship:701' && alerts[1].key === 'ship:702', '알림 key 는 shipment_id 기준', [alerts[0].key, alerts[1].key]);
  check(alerts[0].channelLabel === '네이버' && alerts[1].channelLabel === '카페24', '주문처 배지(네이버·카페24)',
    [alerts[0].channelLabel, alerts[1].channelLabel]);
  check(alerts[0].recipient === '김민수', '수하인 표시', alerts[0].recipient);
  check(alerts[0].orderTail === '34567', '주문번호 끝 5자리', alerts[0].orderTail);
  check(sa.orderTailOf('ORD-702') === 'ORD-702', '짧은 주문번호는 가운데를 자르지 않는다', sa.orderTailOf('ORD-702'));
  check(sa.orderTailOf('2026121799999001') === '99001', '긴 숫자 주문번호는 끝 5자리', sa.orderTailOf('2026121799999001'));
  check(alerts[0].itemLabel === '아이폰 6S 스페이스 그레이 64GB', '상품명 표시', alerts[0].itemLabel);
  check(alerts[0].qty === 2, '수량 합계(품목 기준)', alerts[0].qty);
  check(alerts[0].at === '17:09', '시각 표시(KST 시계)', alerts[0].at);
  check(sa.alertLine(alerts[0]) === '김민수 · 아이폰 6S 스페이스 그레이 64GB · 2개 · 주문 끝자리 34567',
    '한 줄 요약', sa.alertLine(alerts[0]));
}

/* ---------- 2. 머리글·탭 제목 ---------- */
{
  const alerts = sa.shipmentsToAlerts(SHIPS, ITEMS, PRODUCTS);
  const one = sa.alertHeadline([alerts[0]]);
  check(one.title === '🎉 팔렸습니다!', '1건이면 🎉 팔렸습니다!', one.title);
  check(one.sub.includes('확인을 누를 때까지'), '머리글에 확인 안내', one.sub);
  const two = sa.alertHeadline(alerts);
  check(two.title === '🎉 2건 팔렸습니다!', '여러 건이면 N건 팔렸습니다!', two.title);
  check(sa.saleCount(alerts) === 2, 'saleCount 2', sa.saleCount(alerts));

  check(sa.tabTitle([], 'analo 입출고 검수') === 'analo 입출고 검수', '미확인 0건이면 탭 제목 그대로');
  check(sa.tabTitle(alerts, 'analo 입출고 검수') === '[🔔 새 주문 2건!] analo 입출고 검수',
    '미확인 새 주문 N건 → 탭 제목 변경', sa.tabTitle(alerts, 'analo 입출고 검수'));
  const cancelOnly = sa.logsToAlerts([{ id: 1, action_type: 'AUTO_CANCEL', status: 'SUCCESS', order_no: 'ORD-1' }]);
  check(sa.tabTitle(cancelOnly, 'analo 입출고 검수') === '[🔔 확인 필요 1건] analo 입출고 검수',
    '새 주문 없이 취소 결과만 있으면 확인 필요 N건', sa.tabTitle(cancelOnly, 'analo 입출고 검수'));
  const calm = sa.alertHeadline(cancelOnly);
  check(calm.title === '🔔 확인이 필요합니다', '취소 결과만 있으면 머리글은 확인 필요', calm.title);
}

/* ---------- 3. 자동 처리 결과 → 알림(색 구분) ---------- */
{
  const logs = [
    { id: 21, action_type: 'AUTO_CANCEL', status: 'SUCCESS', product_order_id: 'PG-55555', order_no: 'ORD-55555' },
    { id: 22, action_type: 'AUTO_CANCEL_SKIPPED', status: 'SKIPPED', product_order_id: 'PG-77777', order_no: 'ORD-77777',
      message: '이미 출고 완료된 건이라 수동 확인 필요' },
    { id: 23, action_type: 'AUTO_CONFIRM', status: 'FAILED_PERMANENT', product_order_id: 'PG-88888', order_no: 'ORD-88888',
      message: '이미 발주확인된 주문' },
    { id: 24, action_type: 'AUTO_CONFIRM', status: 'IN_PROGRESS', product_order_id: 'PG-99999', order_no: 'ORD-99999' },
    { id: 25, action_type: 'AUTO_CONFIRM', status: 'FAILED', product_order_id: 'PG-10101', order_no: 'ORD-10101' }
  ];
  const alerts = sa.logsToAlerts(logs);
  check(alerts.length === 3, '처리중·재시도 대기는 알리지 않는다', alerts.map((a) => a.kind));
  check(alerts[0].kind === 'cancel' && alerts[0].color === 'cancel', '자동 취소승인 → kind=cancel');
  check(alerts[1].kind === 'skip' && alerts[1].color === 'skip', '취소보류 → kind=skip(색 구분)');
  check(alerts[1].note.includes('수동 확인 필요'), '취소보류 사유 표시', alerts[1].note);
  check(alerts[2].kind === 'failed' && alerts[2].color === 'failed', '영구 실패 → kind=failed');
  check(sa.alertKindLabel('cancel') === '취소승인' && sa.alertKindLabel('skip') === '취소보류',
    '알림 종류 이름');
  check(sa.isSaleKind('cancel') === false && sa.isSaleKind('sale') === true, 'isSaleKind 구분');
}

/* ---------- 4. 쌓기·중복·확인 ---------- */
{
  const a1 = sa.shipmentsToAlerts([SHIPS[0]], ITEMS, PRODUCTS);
  let list = sa.mergeAlerts([], a1);
  check(list.length === 1, '첫 알림 1건');
  list = sa.mergeAlerts(list, sa.shipmentsToAlerts([SHIPS[1]], ITEMS, PRODUCTS));
  check(list.length === 2, '연달아 팔리면 누적(2건)');
  list = sa.mergeAlerts(list, sa.shipmentsToAlerts([SHIPS[0]], ITEMS, PRODUCTS));
  check(list.length === 2, '같은 주문이 다시 들어와도 중복 없음');

  /* 같은 주문의 자동 발주확인은 새 줄을 만들지 않고 표시만 */
  const confirm = sa.logsToAlerts([{ id: 31, action_type: 'AUTO_CONFIRM', status: 'SUCCESS', order_no: '2026121701234567' }]);
  check(confirm[0].kind === 'sale', '자동 발주확인 성공 → 팔렸습니다 계열');
  const merged = sa.mergeAlerts(list, confirm);
  check(merged.length === 2, '같은 주문(끝자리 일치)의 발주확인은 새 줄을 만들지 않는다', merged.length);
  check(merged.find((a) => a.key === 'ship:701').autoConfirmed === true, '기존 줄에 발주확인 완료 표시');

  /* 새 주문이 먼저 안 잡힌 경우(기준선 이전 주문의 자동 발주확인)는 팔렸습니다 1건 */
  const lone = sa.mergeAlerts([], confirm);
  check(lone.length === 1 && lone[0].kind === 'sale', '주문 알림이 없으면 자동 발주확인이 팔렸습니다 알림이 된다');

  const after = sa.ackAlert(merged, 'ship:701');
  check(after.length === 1 && after[0].key === 'ship:702', '확인 누른 1건만 지운다', after.map((a) => a.key));
  check(sa.tabTitle(after, 'base') === '[🔔 새 주문 1건!] base', '확인 뒤에도 남은 알림 수로 제목 갱신');

  const many = [];
  for (let i = 0; i < sa.SALE_ALERT_MAX + 5; i++) many.push({ key: 'k' + i, kind: 'sale', orderTail: 'T' + i });
  const capped = sa.mergeAlerts([], many);
  check(capped.length === sa.SALE_ALERT_MAX, '최대 건수까지만 쌓는다', capped.length);
  check(capped[capped.length - 1].key === 'k' + (sa.SALE_ALERT_MAX + 4), '넘치면 오래된 것부터 버린다(최근 유지)');
  check(sa.unconfirmed([]).length === 0, '빈 목록 안전');
  check(sa.mergeAlerts(null, null).length === 0, 'null 안전');
}

/* ---------- 5. 발송처리 거절(refusal_code) → 경고 등급 (2026-12-19) ---------- */
{
  /* 문자열 매칭 폐지: 판정 함수가 더 이상 없다 */
  check(typeof sa.dispatchRefusalKind === 'undefined', 'dispatchRefusalKind 문자열 판정 폐지');
  /* 빨간 송장 폐기 모달은 진짜 취소·반품일 때만 */
  check(sa.dispatchRefusalGrade('canceled') === 'discard', 'canceled → discard(빨간 폐기)');
  check(sa.dispatchRefusalGrade('returned') === 'discard', 'returned → discard(빨간 폐기)');
  /* 부분 취소 */
  check(sa.dispatchRefusalGrade('partial_canceled') === 'partial', 'partial_canceled → partial(전체 폐기 금지)');
  /* 일반 보류 */
  for (const c of ['payment_waiting', 'not_confirmed', 'exchange', 'claim', 'error']) {
    check(sa.dispatchRefusalGrade(c) === 'hold', c + ' → hold(일반 보류)');
  }
  /* 일반 오류·네트워크 오류·빈 값에는 경고 없음 */
  check(sa.dispatchRefusalGrade('') === '' && sa.dispatchRefusalGrade(null) === '' && sa.dispatchRefusalGrade(undefined) === '', '빈 값 안전');
  check(sa.dispatchRefusalGrade('naver_rejected') === '' && sa.dispatchRefusalGrade('network') === '', '일반 오류·네트워크 오류는 경고 대상 아님');
  check(sa.dispatchRefusalGrade('송장번호는 숫자 8~14자리입니다') === '', '문자열을 코드로 오인하지 않는다');

  const c = sa.refusalWarning('canceled');
  check(c.title === '🚫 이미 취소된 주문입니다!' && c.sub === '포장하지 말고 송장을 폐기하세요', '취소 경고 문구', c.title);
  check(!c.detail.includes('이미 복구'), '취소 경고에 \'재고는 이미 복구\' 단정 문구 없음', c.detail);
  const r = sa.refusalWarning('returned');
  check(r.title.includes('반품') && r.sub.includes('포장하지 말고'), '반품 경고 문구', r.title);

  const p = sa.refusalWarning('partial_canceled');
  check(p.grade === 'partial' && p.sub.includes('전체') && p.detail.includes('전체 송장을 폐기하면'), '부분취소: 전체 폐기 금지 안내', p.sub);
  for (const code of ['payment_waiting', 'not_confirmed', 'exchange', 'claim', 'error']) {
    const w = sa.refusalWarning(code);
    check(w && w.grade === 'hold' && !w.sub.includes('폐기하세요') && w.sub.includes('폐기하지 말고'), code + ': 일반 보류 문구(폐기 금지)', w && w.title);
  }
  check(sa.refusalWarning('') === null && sa.refusalWarning('unknown') === null, '모르는 코드면 모달 없음');
}

/* ---------- 6. 소스 배선 ---------- */
{
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const idxSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const cssSrc = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');

  check(idxSrc.includes('id="saleAlert"') && idxSrc.includes('sale-alert'), 'index.html: #saleAlert 컨테이너');
  check(idxSrc.includes('styles.css?v=20261219a') && idxSrc.includes('app.js?v=20261219a'),
    'index.html: 캐시 버전 20261219a');
  check(appSrc.includes("from './lib/salealert.js?v=20261219a'"), 'app.js: salealert.js import');

  check(appSrc.includes('requireInteraction: true'), 'app.js: PC 알림 requireInteraction:true');
  check(/requireInteraction: true[\s\S]{0,400}catch/.test(appSrc), 'app.js: requireInteraction 미지원 폴백(try/catch)');
  check(appSrc.includes('silent: true'), 'app.js: PC 알림 silent:true 유지');
  check(appSrc.includes('focusFromNotification') && appSrc.includes('window.focus()'),
    'app.js: 알림 클릭 → window.focus() + 화면 이동');
  check(appSrc.includes("Object.assign({ view: 'outbound' }, note)"), 'app.js: 새 주문 알림 → 출고 검수 화면');

  check(appSrc.includes('pushAlerts(shipmentsToAlerts(') && appSrc.includes('pushAlerts(logsToAlerts('),
    'app.js: 새 주문·자동 처리 결과 감지 → 화면 알림');
  check(appSrc.includes('document.title = tabTitle(list, BASE_TITLE)'), 'app.js: document.title 갱신');
  check(appSrc.includes('data-sale-ack') && appSrc.includes('data-sale-ack-all'),
    'app.js: [확인]·[모두 확인] 버튼');
  check(appSrc.includes('acknowledgeAllSaleAlerts') && appSrc.includes('ackAlert('), 'app.js: 확인 처리');
  check(!/setTimeout\([^)]*removeSaleAlert/.test(appSrc), 'app.js: 알림을 자동으로 지우는 타이머 없음');
  check(appSrc.includes('showDispatchRefusal(') && appSrc.includes('dispatchRefusalGrade(refusalCode)')
    && !appSrc.includes('dispatchRefusalKind('),
    'app.js: refusal_code 로만 경고 등급 결정(문자열 판정 없음)');
  check(appSrc.includes("kind: w.kind") && appSrc.includes('refusal_code'),
    'app.js: 서버 refusal_code 사용 · 거절도 확인 전까지 화면 알림에 남김');
  check(appSrc.includes('renderSaleAlerts()') && appSrc.includes('bindSaleAlerts();'),
    'app.js: 시작 시 알림 렌더·클릭 연결');

  check(cssSrc.includes('.sale-alert') && cssSrc.includes('.sale-title') && cssSrc.includes('.refuse-big')
    && cssSrc.includes('.partial-warn') && cssSrc.includes('.hold-warn'),
    'styles.css: 알림·경고 스타일(폐기/부분취소/보류)');
  check(cssSrc.includes('@media (max-width: 640px)') && cssSrc.includes('.sale-alert { top: 6px;'),
    'styles.css: 모바일(390px) 레이아웃');
}

console.log('\n' + (failed ? 'FAILED ' + failed + ' / ' : '') + passed + ' passed');
if (failed) process.exitCode = 1;
