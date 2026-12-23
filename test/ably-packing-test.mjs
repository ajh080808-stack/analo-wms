/* 에이블리 '포장 대기로 넘기기 (송장 출력 완료)' 검증 (DB 없이)
   - 판정(active.js)
       isAblyPackingWaiting : ABLY% + 송장번호 없음 + awaiting_tracking=true + 출고 전 → 티켓에 버튼
       isAblyPackingReady   : ABLY% + 송장번호 없음 + awaiting_tracking=false + 출고 전 → '송장 대기'가 아니라 '검수 가능'
       needsTracking        : 그 밖의 송장번호 없는 주문만 '송장 대기'
   - 로젠 엑셀(logenexcel.js): 포장 대기로 넘긴 에이블리 주문은 송장번호가 NULL 이어도 대상에서 빠진다
   - 로컬 저장소 E2E
       A) 에이블리 등록 → 로젠 1건 → (송장번호 없이) 포장 대기로 넘기기 → 로젠 0건·재고 그대로
          → 수동 출고 완료 → 이중 차감 없음
       B) 송장번호를 적고 넘기기 → shipments·품목 tracking_no 채움 → 스캔 검수 가능 → 수동 출고 완료(이중 차감 없음)
       C) 중복 송장번호·에이블리 아님·없는 주문·두 번 누르기
   - 클라우드 저장소(가짜 Supabase): RPC wms_mark_ably_tracking_issued 인자(송장번호는 있을 때만), MISSING_RPC 안내
   - 화면 배선: outboundGroups 가 needsTracking 으로 '검수 가능/송장 대기'를 가르는지, 티켓 입력칸·버튼·클릭 처리
   - 마이그레이션 011: 함수·권한·ABLY% 제한, 재고를 건드리지 않음 */

const { readFileSync } = await import('node:fs');
const { createLocalStore, createCloudStore } = await import('../assets/lib/store.js');
const {
  isAblyManualOrder, isAblyPackingReady, isAblyPackingWaiting, isAblyTrackingIssued, needsTracking, isTrackingMissing, splitShipments
} = await import('../assets/lib/active.js');
const { buildLogenRows, isLogenTarget } = await import('../assets/lib/logenexcel.js');

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 판정 ---------- */

const ablyWaiting = { shipment_id: 71, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL', tracking_no: null, awaiting_tracking: true, status: 'pending' };
const ablyReady = { shipment_id: 71, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL', tracking_no: null, awaiting_tracking: false, status: 'pending' };
const ablyReadyDone = { shipment_id: 71, store_id: 'ABLY_MANUAL', tracking_no: null, awaiting_tracking: false, status: 'completed' };
const ablyTracked = { shipment_id: 71, store_id: 'ABLY_MANUAL', tracking_no: '45827123456', awaiting_tracking: false, status: 'pending' };
const naverWaiting = { shipment_id: 80, store_id: 'NAVER_MAIN', tracking_no: null, awaiting_tracking: true, status: 'pending' };
const naverIssued = { shipment_id: 81, store_id: 'NAVER_MAIN', tracking_no: null, awaiting_tracking: false, status: 'pending' };

check(isAblyPackingWaiting(ablyWaiting) === true, '에이블리 송장 대기 → 포장 대기로 넘기기 대상');
check(isAblyPackingWaiting(ablyReady) === false, '이미 포장 대기로 넘긴 주문 → 버튼 없음');
check(isAblyPackingWaiting(ablyReadyDone) === false, '출고 완료된 주문 → 버튼 없음');
check(isAblyPackingWaiting(ablyTracked) === false, '송장번호가 이미 있으면 → 버튼 없음');
check(isAblyPackingWaiting(naverWaiting) === false, '네이버 송장 대기 → 에이블리 전용 기능 아님');
check(isAblyPackingWaiting({ store_id: 'ably_main', tracking_no: '  ', awaiting_tracking: true, status: 'pending' }) === true,
  'store_id 대소문자·공백 송장번호도 에이블리로 판정');

check(isAblyPackingReady(ablyReady) === true, '포장 대기로 넘긴 에이블리 주문 → 검수 가능');
check(isAblyPackingReady(ablyWaiting) === false, '아직 넘기지 않은 주문 → 검수 가능 아님');
check(isAblyPackingReady(ablyReadyDone) === false, '출고 완료 → 검수 가능 아님(완료 목록)');
check(isAblyPackingReady(ablyTracked) === false, '송장번호가 있으면 기존 규칙(검수 가능) 그대로');
check(isAblyPackingReady(naverIssued) === false, '네이버 주문은 이 규칙 대상 아님');

check(isAblyTrackingIssued(ablyReady) === true && isAblyTrackingIssued(ablyReadyDone) === false,
  '송장 출력 완료 판정: 넘긴 에이블리(출고 전) true · 출고 완료 false');
check(isAblyTrackingIssued(ablyWaiting) === false && isAblyTrackingIssued(naverWaiting) === false,
  '송장 출력 완료 판정: 넘기기 전 에이블리·네이버는 false');
check(isAblyTrackingIssued(ablyTracked) === true, '송장번호를 적어 넘긴 에이블리도 송장 출력 완료 상태');
check(isAblyManualOrder(ablyWaiting) === true && isAblyManualOrder(ablyReady) === true,
  '송장번호 자리 에이블리 표시(수동 출고 완료 허용)는 넘기기 전후 모두 유지');
check(needsTracking(ablyWaiting) === true, '넘기기 전 에이블리는 송장 대기');
check(needsTracking(ablyReady) === false, "넘긴 뒤에는 송장번호가 없어도 '송장 대기'가 아니다");
check(needsTracking(naverWaiting) === true, '네이버 송장 대기 → 송장 대기 유지');
check(needsTracking(ablyTracked) === false && isTrackingMissing(ablyTracked) === false, '송장번호 있는 에이블리 → 송장 대기 아님');

/* 일일 목록: 넘긴 에이블리 주문은 오늘 목록에 남는다(날짜가 지나도 사라지지 않는다) */
const split = splitShipments([ablyReady, ablyWaiting, naverWaiting], '2026-12-17');
check(split.todayOpen.length === 3, '세 건 모두 오늘 목록(todayOpen)에 남는다', split.todayOpen.length);

/* ---------- 2. 로젠 엑셀 ---------- */
check(isLogenTarget(ablyWaiting) === true, '넘기기 전 에이블리 → 로젠 엑셀 대상');
check(isLogenTarget(ablyReady) === false, '넘긴 에이블리(송장번호 NULL) → 로젠 엑셀 제외');

/* ---------- 3. 로컬 저장소 E2E ---------- */

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };

async function freshStore() {
  for (const k of Array.from(memory.keys())) memory.delete(k);
  const store = createLocalStore();
  await store.load();
  await store.upsertProduct({ sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', stock: 14, memo: '' });
  await store.upsertProduct({ sku: 'IP-6S-32-SV', name: '아이폰 6S 실버 32GB', stock: 27, memo: '' });
  return store;
}

/* A) 송장번호 없이 넘기기 */
{
  const local = await freshStore();
  const reg = await local.registerManualOrder({
    store_id: 'ABLY_MANUAL', order_no: '900000911', sku: 'IP-XS-256-SV', qty: 1,
    recipient: '테스트A', recipient_phone: '010-0000-0011', recipient_address: '테스트 주소 A', shipping_memo: ''
  });
  check(reg.ok === true, 'A: 에이블리 주문 등록', reg);
  let snap = local.snapshot();
  let ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
  check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 13, 'A: 등록 때 재고 14 → 13');
  check(buildLogenRows(snap.shipments, snap.items, snap.products).length === 1, 'A: 로젠 엑셀 대상 1건');

  let res = await local.markAblyTrackingIssued(ship);
  check(res && res.ok === true, 'A: 포장 대기로 넘기기 성공', res);
  snap = local.snapshot();
  ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
  check(ship.awaiting_tracking === false, 'A: awaiting_tracking false', ship.awaiting_tracking);
  check(ship.tracking_no === null, 'A: tracking_no 는 NULL 유지(화면 계속 에이블리)', ship.tracking_no);
  check(ship.status === 'pending', 'A: 아직 출고 전(pending)', ship.status);
  check(isAblyPackingReady(ship) === true && needsTracking(ship) === false, 'A: 검수 가능으로 분류');
  check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 13, 'A: 재고는 그대로 13(건드리지 않음)');
  check(buildLogenRows(snap.shipments, snap.items, snap.products).length === 0, 'A: 로젠 엑셀 대상에서 빠짐(0건)');

  res = await local.completeShipmentManual(ship);
  check(res && res.ok === true, 'A: 포장 뒤 수동 출고 완료 성공', res);
  snap = local.snapshot();
  ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
  const item = snap.items.find((i) => i.shipment_id === reg.shipment_id);
  check(ship.status === 'completed' && !!ship.completed_at, 'A: status completed', ship.status);
  check(item.scanned_qty === item.required_qty && item.required_qty === 1, 'A: 품목 수량 1/1', item);
  check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 13, 'A: 이중 차감 없음(13 유지)');
  const outs = (await local.getLogs({ type: 'OUT' })).rows.filter((l) => l.sku === 'IP-XS-256-SV');
  check(outs.length === 1 && outs[0].qty_change === -1 && outs[0].stock_after === 13, 'A: OUT -1 · stock_after 13', outs);
}

/* B) 송장번호를 적고 넘기기 */
{
  const local = await freshStore();
  const reg = await local.registerManualOrder({
    store_id: 'ABLY_MANUAL', order_no: '900000912', sku: 'IP-XS-256-SV', qty: 2,
    recipient: '테스트B', recipient_phone: '010-0000-0012', recipient_address: '테스트 주소 B', shipping_memo: '경비실'
  });
  let snap = local.snapshot();
  let ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
  check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 12, 'B: 등록 때 재고 14 → 12(2대)');

  let res = await local.markAblyTrackingIssued(ship, '  45827123456  ');
  check(res && res.ok === true, 'B: 송장번호와 함께 넘기기 성공', res);
  snap = local.snapshot();
  ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
  const items = snap.items.filter((i) => i.shipment_id === reg.shipment_id);
  check(ship.tracking_no === '45827123456', 'B: 송장번호 앞뒤 공백 제거해 저장', ship.tracking_no);
  check(ship.awaiting_tracking === false, 'B: awaiting_tracking false');
  check(items.length === 1 && items[0].tracking_no === '45827123456', 'B: 품목에도 송장번호 채움', items.map((i) => i.tracking_no));
  check(isTrackingMissing(ship) === false && needsTracking(ship) === false, 'B: 이제 송장번호 있는 주문(검수 가능·바코드 스캔 가능)');
  check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 12, 'B: 재고 그대로 12');
  check(buildLogenRows(snap.shipments, snap.items, snap.products).length === 0, 'B: 로젠 엑셀 대상 0건');

  res = await local.completeShipmentManual(ship);
  check(res && res.ok === true, 'B: 수동 출고 완료 성공', res);
  snap = local.snapshot();
  ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
  check(ship.status === 'completed', 'B: status completed');
  check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 12, 'B: 이중 차감 없음(12 유지)');
}

/* C) 오류 처리 */
{
  const local = await freshStore();
  const reg = await local.registerManualOrder({
    store_id: 'ABLY_MANUAL', order_no: '900000913', sku: 'IP-6S-32-SV', qty: 1,
    recipient: '테스트C', recipient_phone: '010-0000-0013', recipient_address: '테스트 주소 C'
  });
  let snap = local.snapshot();
  const ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);

  let res = await local.markAblyTrackingIssued({ shipment_id: 999999 }, null);
  check(res && res.ok === false && res.error === 'unknown_shipment', 'C: 없는 주문 → unknown_shipment', res);

  /* 네이버 주문을 하나 넣고 에이블리 전용 기능이 거절되는지 본다 */
  const seeded = JSON.parse(memory.get('analo.wms.v1'));
  seeded.shipments.push({
    shipment_id: 999001, tracking_no: null, recipient: '네이버수취인', status: 'pending',
    awaiting_tracking: true, store_id: 'NAVER_MAIN', source_mode: 'ORDER_SYNC',
    created_at: new Date().toISOString()
  });
  memory.set('analo.wms.v1', JSON.stringify(seeded));
  const seededStore = createLocalStore();
  await seededStore.load();
  res = await seededStore.markAblyTrackingIssued({ shipment_id: 999001 }, null);
  check(res && res.ok === false && res.error === 'not_ably_order', 'C: 에이블리 아닌 주문 → not_ably_order', res);
  check(seededStore.snapshot().shipments.find((s) => s.shipment_id === 999001).awaiting_tracking === true,
    'C: 거절된 주문은 상태 그대로');

  res = await local.markAblyTrackingIssued(ship, '45827999999');
  check(res && res.ok === true, 'C: 첫 번째는 정상', res);
  /* 같은 송장번호를 다른 주문에 넣으려 하면 막는다 */
  const reg2 = await local.registerManualOrder({
    store_id: 'ABLY_MANUAL', order_no: '900000914', sku: 'IP-6S-32-SV', qty: 1,
    recipient: '테스트D', recipient_phone: '010-0000-0014', recipient_address: '테스트 주소 D'
  });
  snap = local.snapshot();
  const ship2 = snap.shipments.find((s) => s.shipment_id === reg2.shipment_id);
  res = await local.markAblyTrackingIssued(ship2, '45827999999');
  check(res && res.ok === false && res.error === 'duplicate_tracking', 'C: 다른 주문에 같은 송장번호 → duplicate_tracking', res);
  check(local.snapshot().shipments.find((s) => s.shipment_id === reg2.shipment_id).tracking_no === null,
    'C: 막힌 주문은 송장번호·상태 그대로');

  /* 이미 넘긴 주문을 다시 눌러도 결과는 같고 재고·상태는 그대로 */
  const before = JSON.stringify(local.snapshot().products);
  res = await local.markAblyTrackingIssued(ship, null);
  check(res && res.ok === true, 'C: 두 번 눌러도 ok(재호출 안전)', res);
  check(JSON.stringify(local.snapshot().products) === before, 'C: 두 번 눌러도 재고 그대로');

  /* 출고 완료 뒤에는 already_completed */
  const done = await local.completeShipmentManual(local.snapshot().shipments.find((s) => s.shipment_id === reg.shipment_id));
  check(done && done.ok === true, 'C: 수동 출고 완료', done);
  res = await local.markAblyTrackingIssued(local.snapshot().shipments.find((s) => s.shipment_id === reg.shipment_id), null);
  check(res && res.ok === false && res.error === 'already_completed', 'C: 완료된 주문 → already_completed', res);
}

/* ---------- 4. 클라우드 저장소(가짜 Supabase) ---------- */

function makeClient(rows, opts) {
  const o = opts || {};
  const calls = [];
  function chain(table) {
    const q = { table: table, filters: [] };
    const finish = () => {
      let list = (rows[table] || []).slice();
      q.filters.forEach((f) => { list = list.filter((r) => String(r[f.col]) === String(f.val)); });
      return { data: list, error: null };
    };
    q.select = () => q;
    q.order = () => q;
    q.limit = () => q;
    q.eq = (col, val) => { q.filters.push({ col: col, val: val }); return q; };
    q.then = (resolve) => resolve(finish());
    return q;
  }
  return {
    calls: calls,
    from: chain,
    channel: () => ({ on: function () { return this; }, subscribe: () => {} }),
    removeChannel: () => {},
    rpc: (name, args) => {
      calls.push({ op: 'rpc', name: name, args: args });
      if (o.rpc) return Promise.resolve(o.rpc(name, args));
      return Promise.resolve({ data: { ok: true, shipment_id: args.p_shipment_id, awaiting_tracking: false }, error: null });
    }
  };
}

const cloudShip = {
  shipment_id: 71, tracking_no: null, awaiting_tracking: true, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL',
  recipient: '강서율', total_qty: 1, status: 'pending', order_no: '685124133'
};
const rows = {
  products: [{ sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', stock: 13, memo: '' }],
  product_aliases: [],
  shipments: [cloudShip],
  shipment_items: [{ id: 601, shipment_id: 71, tracking_no: null, sku: 'IP-XS-256-SV', required_qty: 1, scanned_qty: 0 }]
};

{
  const client = makeClient(rows);
  const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });
  await cloud.load();

  client.calls.length = 0;
  let res = await cloud.markAblyTrackingIssued(cloudShip, '');
  let calls = client.calls.filter((c) => c.name === 'wms_mark_ably_tracking_issued');
  check(res && res.ok === true, '클라우드: 송장번호 없이 넘기기 성공', res);
  check(calls.length === 1 && JSON.stringify(Object.keys(calls[0].args)) === JSON.stringify(['p_shipment_id'])
    && calls[0].args.p_shipment_id === 71, '클라우드: RPC 인자는 p_shipment_id 하나(송장번호 생략)', calls.map((c) => c.args));

  client.calls.length = 0;
  res = await cloud.markAblyTrackingIssued(cloudShip, ' 45827123456 ');
  calls = client.calls.filter((c) => c.name === 'wms_mark_ably_tracking_issued');
  check(res && res.ok === true, '클라우드: 송장번호와 함께 넘기기 성공', res);
  check(calls.length === 1 && calls[0].args.p_tracking_no === '45827123456' && calls[0].args.p_shipment_id === 71,
    '클라우드: 송장번호는 trim 해서 p_tracking_no 로', calls.map((c) => c.args));

  /* DB 가 돌려준 오류(중복 송장번호)는 화면이 그대로 표시할 수 있게 data 로 온다 */
  const dupClient = makeClient(rows, { rpc: () => ({ data: { ok: false, error: 'duplicate_tracking' }, error: null }) });
  const dupCloud = createCloudStore('https://demo.supabase.co', 'anon', { client: dupClient });
  await dupCloud.load();
  res = await dupCloud.markAblyTrackingIssued(cloudShip, '45827123456');
  check(res && res.ok === false && res.error === 'duplicate_tracking', '클라우드: duplicate_tracking 그대로 전달', res);

  /* 마이그레이션 011 전 DB(PGRST202) → MISSING_RPC 안내 */
  const oldClient = makeClient(rows, {
    rpc: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.wms_mark_ably_tracking_issued(p_shipment_id)' } })
  });
  const oldCloud = createCloudStore('https://demo.supabase.co', 'anon', { client: oldClient });
  await oldCloud.load();
  let errCode = '';
  let errMsg = '';
  try {
    await oldCloud.markAblyTrackingIssued(cloudShip, null);
  } catch (e) { errCode = e.code || ''; errMsg = e.message || ''; }
  check(errCode === 'MISSING_RPC' && /011/.test(errMsg), '클라우드: 011 전 DB → MISSING_RPC(마이그레이션 011 안내)', { errCode, errMsg });
}

/* ---------- 5. 화면·DB 파일 배선 ---------- */

{
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const storeSrc = readFileSync(new URL('../assets/lib/store.js', import.meta.url), 'utf8');
  const activeSrc = readFileSync(new URL('../assets/lib/active.js', import.meta.url), 'utf8');
  const logenSrc = readFileSync(new URL('../assets/lib/logenexcel.js', import.meta.url), 'utf8');
  const idxSrc = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const migSrc = readFileSync(new URL('../supabase/migrations/011_ably_mark_tracking_issued.sql', import.meta.url), 'utf8');

  check(activeSrc.includes('export function isAblyPackingReady') && activeSrc.includes('export function isAblyPackingWaiting')
    && activeSrc.includes('export function isAblyTrackingIssued') && activeSrc.includes('export function needsTracking'),
    'active.js: 새 판정 함수 4개 export');
  check(appSrc.includes('isAblyPackingReady, isAblyPackingWaiting, isAblyTrackingIssued, needsTracking'),
    'app.js: 새 판정 함수 import');
  check(/split\.todayOpen\.forEach\(\(s\) => \{\s*if \(needsTracking\(s\)\) \{ wait\.push\(s\); return; \}/.test(appSrc),
    'app.js: 송장 대기 목록을 needsTracking 으로 가른다');
  check(appSrc.includes('if (needsTracking(s) || closed.has(shipmentKey(s))) return;'),
    'app.js: 이전 미출고 목록도 needsTracking 기준');
  check(appSrc.includes("if (needsTracking(ship)) return '<span class=\"badge neutral\">송장 대기</span>';"),
    'app.js: 티켓 상태 배지도 needsTracking 기준');
  check(appSrc.includes("(isAblyTrackingIssued(ship) ? '검수 가능' : '검수 중')"), "app.js: 송장 출력 완료한 에이블리 티켓 배지는 '검수 가능'");
  check(appSrc.includes('data-ably-tracking') && appSrc.includes('로젠 송장번호 (비워 두면 에이블리 유지)'),
    'app.js: 티켓에 송장번호 입력칸(placeholder)');
  check(appSrc.includes('>포장 대기로 넘기기</button>') && appSrc.includes('data-act="ably-issue"'),
    'app.js: 포장 대기로 넘기기 버튼');
  check(appSrc.includes('(ablyPackingWait && can(\'can_outbound\')'),
    'app.js: 버튼은 넘기기 전 + 출고 권한이 있을 때만');
  check(appSrc.includes("else if (act === 'ably-issue') markAblyTrackingIssued();"), 'app.js: 버튼 클릭 처리');
  check(appSrc.includes('async function markAblyTrackingIssued()'), 'app.js: 실행 함수');
  check(appSrc.includes('ST.store.markAblyTrackingIssued(ship, tracking)'), 'app.js: 저장소 호출');
  check(appSrc.includes('포장이 끝나면 아래 수동 출고 완료 (바코드 없이)를 눌러 마감하세요'),
    'app.js: 포장 대기 안내 문구');
  /* 기존 버튼은 두 목록 어디서나 그대로 */
  check(appSrc.includes("((!noTrack || ablyManual) && can('can_outbound')"), 'app.js: 수동 출고 완료 버튼 조건 유지');

  check(storeSrc.includes('async markAblyTrackingIssued(target, trackingNo)'), 'store.js: 로컬·클라우드 모두 markAblyTrackingIssued');
  check(storeSrc.includes("client.rpc('wms_mark_ably_tracking_issued', args)"), 'store.js: RPC 이름');
  check(storeSrc.includes("args.p_tracking_no = tracking"), 'store.js: 송장번호는 있을 때만 보낸다');
  check(storeSrc.includes("awaiting_tracking = false"), 'store.js(로컬): awaiting_tracking 만 false 로');
  check(logenSrc.includes('if (ship.awaiting_tracking === false) return false;'), 'logenexcel.js: 포장 대기 주문은 로젠 엑셀 제외');

  check(idxSrc.includes('styles.css?v=20261223a') && idxSrc.includes('app.js?v=20261223a'), 'index.html: 캐시 버전 20261223a');
  check(appSrc.includes("active.js?v=20261217l"), 'app.js: lib 캐시 버전 20261217n');

  check(migSrc.includes('create or replace function public.wms_mark_ably_tracking_issued('), '011: 함수 정의');
  check(migSrc.includes('p_shipment_id bigint') && migSrc.includes('p_tracking_no text default null'), '011: 인자 시그니처');
  check(migSrc.includes("not like 'ABLY%'") && migSrc.includes("'not_ably_order'"), '011: 에이블리 주문만 허용');
  check(migSrc.includes("'already_completed'") && migSrc.includes("'duplicate_tracking'"), '011: 완료·중복 송장번호 차단');
  check(migSrc.includes('set awaiting_tracking = false') && migSrc.includes('tracking_no = coalesce(v_tracking, tracking_no)'),
    '011: awaiting_tracking false · 송장번호는 적었을 때만');
  check(migSrc.includes('update public.shipment_items') && migSrc.includes('set tracking_no = v_tracking'),
    '011: 품목에도 송장번호 채움');
  check(!/update\s+public\.products/i.test(migSrc) && !/inventory_balances\s*\n?\s*set/i.test(migSrc) && !/update\s+public\.inventory_balances/i.test(migSrc),
    '011: 재고(products·inventory_balances)를 건드리지 않는다');
  check(/revoke all on function public\.wms_mark_ably_tracking_issued\(bigint, text\) from public/.test(migSrc),
    '011: public 실행권한 회수');
  check(migSrc.includes("array['anon']") && migSrc.includes("to authenticated"), '011: anon 차단·authenticated 허용');
}

console.log('\n' + passed + ' PASS / ' + failed + ' FAIL' + (failed ? '  (FAILED)' : '  ALL PASS'));
process.exit(failed ? 1 : 0);
