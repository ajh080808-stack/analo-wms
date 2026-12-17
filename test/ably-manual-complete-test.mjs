/* 에이블리 수동 주문 송장번호 '에이블리' 표시 · 송장번호 없이 수동 출고 완료 검증 (DB 없이)
   - isAblyManualOrder: store_id ABLY% + tracking_no 없음(awaiting_tracking) → true
     · NAVER/CAFE24 등 다른 송장 대기 주문은 false (기존 규칙 유지)
     · 송장번호가 실제 숫자로 붙으면 false
   - 로컬 저장소 E2E: 에이블리 주문 등록 → 로젠 엑셀 대상 1건 → 수동 출고 완료(바코드 없이)
     → status completed · awaiting_tracking false · scanned_qty = required_qty
     → 재고 이중 차감 없음(등록 때 14→13, 완료 후에도 13) → 로젠 엑셀 대상 0건
   - 클라우드 저장소(가짜 Supabase): 송장 없는 에이블리 주문은 wms_set_item_qty 없이
     wms_complete_shipment({ p_shipment_id }) 한 번만 호출하고 완료. 다른 송장 대기 주문은 기존대로 tracking_missing(호출 0)
   - 화면 배선: 목록 행·상세 티켓의 송장번호 자리 '에이블리', 수동 출고 완료 버튼 노출 조건, 완료 처리 경로 */

const { readFileSync } = await import('node:fs');
const { createLocalStore, createCloudStore } = await import('../assets/lib/store.js');
const { isAblyManualOrder, isTrackingMissing } = await import('../assets/lib/active.js');
const { buildLogenRows } = await import('../assets/lib/logenexcel.js');

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. isAblyManualOrder 판정 ---------- */

check(isAblyManualOrder({ shipment_id: 70, store_id: 'ABLY_MANUAL', tracking_no: null, awaiting_tracking: true, status: 'pending' }) === true,
  'ABLY_MANUAL · tracking null · awaiting true → 에이블리 수동 주문');
check(isAblyManualOrder({ store_id: 'ably_main', tracking_no: null, awaiting_tracking: true }) === true,
  'store_id 대소문자 무관(ably_main) → 에이블리');
check(isAblyManualOrder({ store_id: 'NAVER_MAIN', tracking_no: null, awaiting_tracking: true }) === false,
  'NAVER_MAIN 송장 대기 → 에이블리 아님(기존 규칙)');
check(isAblyManualOrder({ store_id: 'CAFE24_MAIN', tracking_no: null, awaiting_tracking: true }) === false,
  'CAFE24_MAIN 송장 대기 → 에이블리 아님(기존 규칙)');
check(isAblyManualOrder({ store_id: 'ABLY_MANUAL', tracking_no: '45820865591', awaiting_tracking: false }) === false,
  '에이블리라도 송장번호가 붙으면 → 에이블리 수동 주문 아님');
check(isAblyManualOrder({ store_id: '', tracking_no: null, awaiting_tracking: true }) === false,
  'store_id 없음 → 에이블리 아님');
check(isAblyManualOrder({ store_id: 'ABLY_MANUAL', tracking_no: null, awaiting_tracking: false, status: 'completed' }) === true,
  '출고 완료된 에이블리 수동 주문(tracking null 유지)도 송장번호 자리 표시 대상');

/* ---------- 2. 로컬 저장소 E2E ---------- */

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };

const PRODUCTS = [
  { sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', stock: 14, memo: '' },
  { sku: 'IP-6S-32-SV', name: '아이폰 6S 실버 32GB', stock: 27, memo: '' }
];
const local = createLocalStore();
await local.load();
for (const p of PRODUCTS) await local.upsertProduct(p);

const reg = await local.registerManualOrder({
  store_id: 'ABLY_MANUAL', order_no: '900000901', sku: 'IP-XS-256-SV', qty: 1,
  recipient: '테스트수취인', recipient_phone: '010-0000-0001',
  recipient_address: '테스트 주소 1', shipping_memo: '문 앞에 놓아주세요'
});
check(reg && reg.ok === true && reg.shipment_id != null, '로컬: 에이블리 주문 등록', reg);
let snap = local.snapshot();
let ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
check(ship && ship.store_id === 'ABLY_MANUAL' && ship.source_mode === 'MANUAL'
  && ship.tracking_no === null && ship.awaiting_tracking === true && ship.status === 'pending',
  '로컬: 등록 직후 송장 대기(tracking null · awaiting true · pending)', ship);
check(snap.products.find((p) => p.sku === 'IP-XS-256-SV').stock === 13, '로컬: 등록 때 재고 14 → 13');
check(isAblyManualOrder(ship) === true, '로컬: 등록 주문은 에이블리 수동 주문으로 판정');

let logen = buildLogenRows(snap.shipments, snap.items, snap.products);
check(logen.length === 1 && logen[0].recipient === '테스트수취인' && logen[0].item_text === '아이폰 XS 실버 256GB',
  '로컬: 로젠 엑셀 대상 1건에 포함(수취인·품목)', logen);

let res = await local.completeShipmentManual(ship);
check(res && res.ok === true, '로컬: 송장번호 없이 수동 출고 완료 성공', res);
snap = local.snapshot();
ship = snap.shipments.find((s) => s.shipment_id === reg.shipment_id);
let item = snap.items.find((i) => i.shipment_id === reg.shipment_id);
const prod = snap.products.find((p) => p.sku === 'IP-XS-256-SV');
check(ship.status === 'completed' && !!ship.completed_at, '로컬: status completed · completed_at 기록', ship);
check(ship.awaiting_tracking === false, '로컬: awaiting_tracking false', ship.awaiting_tracking);
check(ship.tracking_no === null, '로컬: DB tracking_no 는 여전히 null', ship.tracking_no);
check(item.scanned_qty === item.required_qty && item.required_qty === 1, '로컬: 품목 scanned_qty = required_qty(1)', item);
check(prod.stock === 13, '로컬: 재고 이중 차감 없음(13 유지)', prod.stock);
const outLog = (await local.getLogs({ type: 'OUT' })).rows.filter((l) => l.sku === 'IP-XS-256-SV');
check(outLog.length === 1 && outLog[0].qty_change === -1 && outLog[0].stock_after === 13,
  '로컬: 출고 로그 OUT -1 · stock_after 13', outLog);
logen = buildLogenRows(snap.shipments, snap.items, snap.products);
check(logen.length === 0, '로컬: 출고 완료 후 로젠 엑셀 대상에서 제외(0건)', logen.length);

res = await local.completeShipmentManual(ship);
check(res && res.ok === false && res.error === 'already_completed', '로컬: 두 번 누르면 already_completed', res);
check(local.snapshot().products.find((p) => p.sku === 'IP-XS-256-SV').stock === 13, '로컬: 두 번 눌러도 재고 13 유지');

/* ---------- 3. 클라우드 저장소(가짜 Supabase) ---------- */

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
      if (name === 'wms_complete_shipment') {
        return Promise.resolve({ data: { ok: true, tracking_no: null, shipment_id: args.p_shipment_id, awaiting_tracking: false }, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    }
  };
}

const ablyShip = {
  shipment_id: 70, tracking_no: null, awaiting_tracking: true, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL',
  recipient: '테스트수취인', recipient_phone: '010-0000-0001', recipient_address: '테스트 주소 1',
  shipping_memo: '문 앞에 놓아주세요', total_qty: 1, status: 'pending', order_no: '900000901'
};
const naverUntracked = {
  shipment_id: 71, tracking_no: null, awaiting_tracking: true, store_id: 'NAVER_MAIN', source_mode: 'ORDER_SYNC',
  recipient: '네이버수취인', total_qty: 1, status: 'pending', order_no: 'N-1'
};
const ablyDone = {
  shipment_id: 72, tracking_no: null, awaiting_tracking: false, store_id: 'ABLY_MANUAL', source_mode: 'MANUAL',
  recipient: '완료수취인', total_qty: 1, status: 'completed', order_no: '900000902'
};
const rows = {
  products: [{ sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', stock: 13, memo: '' }],
  product_aliases: [],
  shipments: [ablyShip, naverUntracked, ablyDone],
  shipment_items: [
    { id: 501, shipment_id: 70, tracking_no: null, sku: 'IP-XS-256-SV', required_qty: 1, scanned_qty: 0 },
    { id: 502, shipment_id: 71, tracking_no: null, sku: 'IP-XS-256-SV', required_qty: 1, scanned_qty: 0 }
  ]
};

const client = makeClient(rows);
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });
await cloud.load();

/* 다른 채널 송장 대기 주문은 기존 규칙: tracking_missing · RPC 0건 */
client.calls.length = 0;
res = await cloud.completeShipmentManual(naverUntracked);
check(res && res.ok === false && res.error === 'tracking_missing', '클라우드: 네이버 송장 대기 주문은 tracking_missing(기존 규칙)', res);
check(client.calls.length === 0, '클라우드: 네이버 송장 대기 주문은 RPC 호출 0건', client.calls.length);

/* 이미 완료된 에이블리 주문 */
client.calls.length = 0;
res = await cloud.completeShipmentManual(ablyDone);
check(res && res.ok === false && res.error === 'already_completed', '클라우드: 완료된 에이블리 주문은 already_completed', res);
check(client.calls.length === 0, '클라우드: 완료 주문은 RPC 호출 0건', client.calls.length);

/* 송장번호 없는 에이블리 주문: wms_set_item_qty 없이 wms_complete_shipment({ p_shipment_id }) 한 번 */
client.calls.length = 0;
res = await cloud.completeShipmentManual(ablyShip);
const setQtyCalls = client.calls.filter((c) => c.name === 'wms_set_item_qty');
const completeCalls = client.calls.filter((c) => c.name === 'wms_complete_shipment');
check(res && res.ok === true && res.shipment_id === 70, '클라우드: 송장번호 없이 에이블리 수동 출고 완료 성공', res);
check(setQtyCalls.length === 0, '클라우드: tracking_no 가 없어 wms_set_item_qty 는 부르지 않는다', setQtyCalls.length);
check(completeCalls.length === 1 && completeCalls[0].args.p_shipment_id === 70
  && completeCalls[0].args.p_tracking === undefined, '클라우드: wms_complete_shipment({ p_shipment_id: 70 }) 한 번', completeCalls.map((c) => c.args));
check(JSON.stringify(Object.keys(completeCalls[0].args)) === JSON.stringify(['p_shipment_id']),
  '클라우드: RPC 인자는 p_shipment_id 하나(tracking_no 없이)', completeCalls[0].args);

/* 마이그레이션 010 전 DB(PGRST202) → MISSING_RPC 안내 */
const oldDbClient = makeClient(rows, {
  rpc: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.wms_complete_shipment(p_shipment_id)' } })
});
const oldDb = createCloudStore('https://demo.supabase.co', 'anon', { client: oldDbClient });
await oldDb.load();
let errCode = '';
let errMsg = '';
try {
  await oldDb.completeShipmentManual(ablyShip);
} catch (e) { errCode = e.code || ''; errMsg = e.message || ''; }
check(errCode === 'MISSING_RPC' && /010/.test(errMsg), '클라우드: 010 전 DB → MISSING_RPC(마이그레이션 010 안내)', { errCode: errCode, errMsg: errMsg });

/* ---------- 4. 화면 배선 · 마이그레이션 파일 ---------- */

{
  const appSrc = readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
  const storeSrc = readFileSync(new URL('../assets/lib/store.js', import.meta.url), 'utf8');
  const activeSrc = readFileSync(new URL('../assets/lib/active.js', import.meta.url), 'utf8');
  const migSrc = readFileSync(new URL('../supabase/migrations/010_ably_manual_complete_shipment.sql', import.meta.url), 'utf8');

  check(activeSrc.includes('export function isAblyManualOrder'), 'active.js: isAblyManualOrder export');
  check(activeSrc.includes("startsWith('ably')"), 'active.js: store_id 가 ABLY% 로 시작하는지 검사');
  check(appSrc.includes('isAblyManualOrder') && appSrc.includes("from './lib/active.js"), 'app.js: active.js 의 isAblyManualOrder import');
  check(appSrc.includes('function trackingText(ship)'), 'app.js: trackingText 표시 함수');
  check(appSrc.includes("if (isAblyManualOrder(ship)) return '에이블리';"), "app.js: 에이블리 수동 주문은 송장번호 자리에 '에이블리'");
  check(appSrc.includes("return '<span class=\"olrow-notrack\">' + esc(isAblyManualOrder(s) ? '에이블리' : '송장 미발급') + '</span>';"),
    "app.js: 목록 행 송장번호 자리에 '에이블리' 표시");
  check(appSrc.includes("'<span class=\"tracking mono' + (noTrack ? ' notrack' : '') + '\">' + esc(trackingText(ship)) + '</span>'"),
    'app.js: 상세 티켓 송장번호 자리에 trackingText(에이블리) 표시');
  check(appSrc.includes('const ablyManual = isAblyManualOrder(ship);'), 'app.js: 티켓의 에이블리 수동 주문 판정');
  check(appSrc.includes("((!noTrack || ablyManual) && can('can_outbound')"),
    'app.js: 에이블리 수동 주문은 송장번호 없이도 수동 출고 완료 버튼 노출');
  check(appSrc.includes('if (isTrackingMissing(ship) && !ablyManual)'), 'app.js: 수동 출고 완료 실행 가드(에이블리는 허용)');
  check(appSrc.includes('송장번호 없는 에이블리 수동 주문입니다'), 'app.js: 티켓에 에이블리 수동 주문 안내');
  check(storeSrc.includes("client.rpc('wms_complete_shipment', { p_shipment_id: Number(ship.shipment_id) })"),
    'store.js: 에이블리 수동 주문은 wms_complete_shipment({ p_shipment_id }) 호출');
  check(storeSrc.includes('if (noTracking && !isAblyManualOrder(ship))'), 'store.js(로컬): 에이블리만 송장번호 없이 완료 허용');
  check(storeSrc.includes('if (noTracking && !ablyManual)'), 'store.js(클라우드): 에이블리만 송장번호 없이 완료 허용');

  check(migSrc.includes('p_shipment_id bigint default null'), '010: wms_complete_shipment(p_tracking, p_shipment_id) 시그니처');
  check(migSrc.includes("not like 'ABLY%'"), '010: 송장번호 없이 완료 허용 대상은 store_id ABLY%');
  check(migSrc.includes("set status = 'completed'") && migSrc.includes('awaiting_tracking = false'),
    '010: 완료 시 status completed · awaiting_tracking false');
  check(migSrc.includes('reserved_qty = v_new_res') && migSrc.includes('physical_qty = v_new_phys'),
    '010: 실물·예약 함께 정산(가용 재고 그대로 = 이중 차감 없음)');
  check(migSrc.includes('scanned_qty = greatest(scanned_qty, required_qty)'), '010: 에이블리 수동 주문 품목 수량 채움');
  check(/revoke all on function public\.wms_complete_shipment\(text, bigint\) from public/.test(migSrc),
    '010: public 실행권한 회수');
}

console.log('\n' + passed + ' PASS / ' + failed + ' FAIL' + (failed ? '  (FAILED)' : '  ALL PASS'));
process.exit(failed ? 1 : 0);
