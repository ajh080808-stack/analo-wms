/* 수동 출고 완료 (바코드 없이) 검증 (DB 없이)
   - 송장번호가 있는 대기 송장만 대상으로 한다
   - 덜 채워진 품목 수량을 필요 수량까지 채운 뒤 wms_complete_shipment 를 딱 한 번 부른다
   - 이미 채워진 품목은 다시 건드리지 않는다
   - 다른 송장 품목은 건드리지 않는다
   - 미등록(tracking_no null)·완료 송장은 RPC 호출 0건
   - 수량 채우기가 거부(forbidden)되면 완료 RPC 를 부르지 않고 그대로 돌려준다
   - 로컬 모드도 같은 결과(수량 채움 → 재고 차감 → 완료) */

const { createCloudStore, createLocalStore } = await import('../assets/lib/store.js');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 클라우드 모드: 가짜 Supabase ---------- */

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
      if (name === 'wms_set_item_qty') {
        const res = o.setQty ? o.setQty(args) : { ok: true };
        return Promise.resolve({ data: res, error: null });
      }
      if (name === 'wms_complete_shipment') {
        return Promise.resolve({ data: o.complete ? o.complete(args) : { ok: true, tracking_no: args.p_tracking }, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    }
  };
}

const shipA = { shipment_id: 44, tracking_no: '45820865591', recipient: '조윤정', status: 'pending' };
const shipB = { shipment_id: 45, tracking_no: '45820865777', recipient: '다른사람', status: 'pending' };
const untracked = { shipment_id: 46, tracking_no: null, awaiting_tracking: true, recipient: '안시우', status: 'pending' };
const done = { shipment_id: 47, tracking_no: '45820865999', recipient: '끝난사람', status: 'completed' };
const rows = {
  products: [{ sku: 'IP-SE-64-SV', name: '아이폰 SE 64GB 실버', stock: 9 }],
  product_aliases: [],
  shipments: [shipA, shipB, untracked, done],
  shipment_items: [
    { id: 201, shipment_id: 44, tracking_no: '45820865591', sku: 'IP-SE-64-SV', required_qty: 2, scanned_qty: 0 },
    { id: 202, shipment_id: 44, tracking_no: '45820865591', sku: 'IP-SE-64-SV', required_qty: 1, scanned_qty: 1 },
    { id: 203, shipment_id: 45, tracking_no: '45820865777', sku: 'IP-SE-64-SV', required_qty: 5, scanned_qty: 0 }
  ]
};
const client = makeClient(rows);
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });
await cloud.load();

/* 미등록 주문 */
client.calls.length = 0;
let res = await cloud.completeShipmentManual(untracked);
check(res && res.ok === false && res.error === 'tracking_missing', '미등록 주문은 tracking_missing', res);
check(client.calls.length === 0, '미등록 주문은 RPC 호출 0건', client.calls.length);

/* 이미 완료된 송장 */
client.calls.length = 0;
res = await cloud.completeShipmentManual(done);
check(res && res.ok === false && res.error === 'already_completed', '완료 송장은 already_completed', res);
check(client.calls.length === 0, '완료 송장은 RPC 호출 0건', client.calls.length);

/* 정상: 수량 채우기 → 완료 */
client.calls.length = 0;
res = await cloud.completeShipmentManual(shipA);
const qtyCalls = client.calls.filter((c) => c.op === 'rpc' && c.name === 'wms_set_item_qty');
const completeCalls = client.calls.filter((c) => c.op === 'rpc' && c.name === 'wms_complete_shipment');
check(res && res.ok === true, '수동 출고 완료 성공', res);
check(qtyCalls.length === 1, '덜 채워진 품목 1건만 수량 채움', qtyCalls.map((c) => c.args));
check(qtyCalls[0] && qtyCalls[0].args.p_tracking === '45820865591' && qtyCalls[0].args.p_item_id === 201
  && qtyCalls[0].args.p_qty === 2, '필요 수량(2)까지 채운다', qtyCalls[0] && qtyCalls[0].args);
check(completeCalls.length === 1 && completeCalls[0].args.p_tracking === '45820865591',
  'wms_complete_shipment 한 번 호출', completeCalls.map((c) => c.args));
check(client.calls.findIndex((c) => c.name === 'wms_set_item_qty') < client.calls.findIndex((c) => c.name === 'wms_complete_shipment'),
  '수량 채우기가 완료 호출보다 먼저');
check(!qtyCalls.some((c) => c.args.p_item_id === 203), '다른 송장 품목은 건드리지 않는다');
check(!qtyCalls.some((c) => c.args.p_item_id === 202), '이미 채워진 품목은 건드리지 않는다');

/* 수량 채우기가 권한 등으로 거부되면 완료를 부르지 않는다 */
const deniedClient = makeClient(rows, {
  setQty: () => ({ ok: false, error: 'forbidden', need: 'can_outbound' })
});
const denied = createCloudStore('https://demo.supabase.co', 'anon', { client: deniedClient });
await denied.load();
deniedClient.calls.length = 0;
res = await denied.completeShipmentManual(shipA);
check(res && res.ok === false && res.error === 'forbidden', '수량 채우기 거부 시 forbidden 그대로', res);
check(!deniedClient.calls.some((c) => c.name === 'wms_complete_shipment'), '거부되면 완료 RPC 를 부르지 않는다');

/* DB 가 already_completed 를 돌려주면 그대로 전달 */
const staleClient = makeClient(rows, { complete: () => ({ ok: false, error: 'already_completed' }) });
const stale = createCloudStore('https://demo.supabase.co', 'anon', { client: staleClient });
await stale.load();
res = await stale.completeShipmentManual(shipA);
check(res && res.ok === false && res.error === 'already_completed', '다른 기기 선점(already_completed) 그대로 전달', res);

/* ---------- 로컬 모드 ---------- */

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };

const local = createLocalStore();
await local.load();
await local.upsertProduct({ sku: 'IP-SE-64-SV', name: '아이폰 SE 64GB 실버', stock: 9 });
await local.importShipments([
  { tracking_no: '45820865591', recipient: '조윤정', total_qty: 3, created_at: new Date().toISOString(),
    items: [
      { raw_item_name: '아이폰 SE 64GB 실버', clean_item_name: '아이폰 SE 64GB 실버', sku: 'IP-SE-64-SV', required_qty: 2 },
      { raw_item_name: '아이폰 SE 64GB 실버', clean_item_name: '아이폰 SE 64GB 실버', sku: 'IP-SE-64-SV', required_qty: 1 }
    ] }
], '수동 출고 테스트');

let view = await local.getShipment('45820865591');
check(view.items.length === 2 && view.items.every((i) => i.scanned_qty === 0), '로컬: 시작 시 미검수 0', view.items.map((i) => i.scanned_qty));

res = await local.completeShipmentManual(view.shipment);
view = await local.getShipment('45820865591');
const snap = local.snapshot();
const product = snap.products.find((p) => p.sku === 'IP-SE-64-SV');
check(res && res.ok === true, '로컬: 수동 출고 완료 성공', res);
check(view.shipment.status === 'completed' && view.shipment.completed_at, '로컬: 상태 completed');
check(view.items.every((i) => i.scanned_qty === i.required_qty), '로컬: 품목 수량이 필요 수량까지 채워짐', view.items.map((i) => i.scanned_qty + '/' + i.required_qty));
check(product.stock === 6, '로컬: 재고 9 → 6 차감', product.stock);

res = await local.completeShipmentManual(view.shipment);
check(res && res.ok === false && res.error === 'already_completed', '로컬: 두 번 누르면 already_completed', res);
check(local.snapshot().products.find((p) => p.sku === 'IP-SE-64-SV').stock === 6, '로컬: 두 번 눌러도 재고 그대로');

console.log(failed ? ('\nFAILED ' + failed) : '\nALL PASS');
process.exit(failed ? 1 : 0);
