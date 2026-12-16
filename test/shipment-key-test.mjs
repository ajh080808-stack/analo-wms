/* 송장 정체 키(shipment_id 우선) 검증 (DB 없이)
   - '송장 대기'(tracking_no null) 주문 2건의 품목이 서로 섞이지 않는다
   - 송장번호가 붙은 옛 행(로컬 모드, shipment_id 없음)은 tracking_no 로 그대로 동작한다
   - 미등록 주문은 스캔·수량 수정·출고 확정 RPC 를 부르지 않고 tracking_missing 을 돌려준다
   - shipment_id 가 생긴 뒤에도 assignItemSku 는 shipment_id 로 품목을 찾는다 */

const { shipmentKey, itemBelongsToShipment, resolveShipment, createCloudStore } = await import('../assets/lib/store.js');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 순수 함수 ---------- */

const pendingA = { shipment_id: 44, tracking_no: null, recipient: '조윤정' };
const pendingB = { shipment_id: 46, tracking_no: null, recipient: '안시우' };
const trackedC = { shipment_id: 47, tracking_no: '45820865999', recipient: '김송장' };
const legacy = { tracking_no: '45790000001', recipient: '옛 행' };

check(shipmentKey(pendingA) === 'id:44' && shipmentKey(pendingB) === 'id:46' && shipmentKey(pendingA) !== shipmentKey(pendingB),
  '미등록 주문 두 건은 shipment_id 로 서로 다른 키', [shipmentKey(pendingA), shipmentKey(pendingB)]);
check(shipmentKey(trackedC) === 'id:47', 'tracking_no 가 있어도 shipment_id 우선 키');
check(shipmentKey(legacy) === 'tr:45790000001', 'shipment_id 없는 옛 행은 tracking_no 키');
check(shipmentKey({ shipment_id: null, tracking_no: null }) === '', '빈 미등록 행은 빈 키');

const items = [
  { id: 201, shipment_id: 44, tracking_no: null, sku: 'IP-SE-64-SV', required_qty: 1, scanned_qty: 0 },
  { id: 202, shipment_id: 46, tracking_no: null, sku: 'IP-6S-32-SV', required_qty: 1, scanned_qty: 0 },
  { id: 203, shipment_id: 47, tracking_no: '45820865999', sku: 'IP-8-256-SG', required_qty: 1, scanned_qty: 0 },
  { id: 204, tracking_no: '45790000001', sku: 'IP-X-64-SV', required_qty: 1, scanned_qty: 0 }
];

const ofA = items.filter((i) => itemBelongsToShipment(i, pendingA));
const ofB = items.filter((i) => itemBelongsToShipment(i, pendingB));
check(ofA.length === 1 && ofA[0].id === 201, '미등록 A 는 자기 품목 1개만', ofA.map((i) => i.id));
check(ofB.length === 1 && ofB[0].id === 202, '미등록 B 는 자기 품목 1개만', ofB.map((i) => i.id));
check(items.filter((i) => itemBelongsToShipment(i, trackedC)).map((i) => i.id).join(',') === '203', '송장번호 있는 행은 shipment_id 로 품목 찾기');
check(items.filter((i) => itemBelongsToShipment(i, legacy)).map((i) => i.id).join(',') === '204', '옛 행은 tracking_no 로 품목 찾기');
check(items.filter((i) => itemBelongsToShipment(i, { shipment_id: null, tracking_no: null })).length === 0,
  'tracking_no 가 둘 다 비면 아무 품목에도 매칭하지 않는다');

const ships = [pendingA, pendingB, trackedC, legacy];
check(resolveShipment(ships, pendingB) === pendingB, '객체로 찾기');
check(resolveShipment(ships, 'id:44') === pendingA, "키 문자열('id:44')로 찾기");
check(resolveShipment(ships, 'tr:45790000001') === legacy, "키 문자열('tr:...')로 찾기");
check(resolveShipment(ships, '45820865999') === trackedC, '옛 호출: tracking_no 문자열로 찾기');
check(resolveShipment(ships, { shipment_id: 44 }) === pendingA, 'shipment_id 만 있는 객체로 찾기');
check(resolveShipment(ships, { shipment_id: null, tracking_no: null }) === null, '빈 미등록 객체는 null');
check(resolveShipment(ships, { shipment_id: 999, tracking_no: '45820865999' }) === null,
  'shipment_id 가 적혀 있으면 다른 송장 tracking_no 로 대체하지 않는다');

/* ---------- 2. 클라우드 저장소 (가짜 Supabase 클라이언트) ---------- */

function makeClient(rows) {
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
    q.update = (patch) => { q.op = 'update'; q.patch = patch; return q; };
    q.insert = (patch) => { q.op = 'insert'; q.patch = patch; return q; };
    q.upsert = (patch) => { q.op = 'upsert'; q.patch = patch; return q; };
    q.delete = () => { q.op = 'delete'; return q; };
    q.then = (resolve) => {
      if (q.op) calls.push({ op: q.op, table: table, filters: q.filters, patch: q.patch });
      resolve(finish());
    };
    return q;
  }
  return {
    calls: calls,
    from: chain,
    channel: () => ({ on: function () { return this; }, subscribe: () => {} }),
    removeChannel: () => {},
    rpc: (name, args) => {
      calls.push({ op: 'rpc', name: name, args: args });
      if (name === 'wms_scan_item') {
        return Promise.resolve({ data: { ok: true, item: { id: args.p_item_id, scanned_qty: 1 }, remaining: 0, completed: true }, error: null });
      }
      if (name === 'wms_complete_shipment') return Promise.resolve({ data: { ok: true, tracking_no: args.p_tracking }, error: null });
      if (name === 'wms_set_item_qty') return Promise.resolve({ data: { ok: true }, error: null });
      return Promise.resolve({ data: { ok: true }, error: null });
    }
  };
}

const rows = {
  products: [{ sku: 'IP-SE-64-SV', name: '아이폰 SE 64GB 실버', stock: 1 }],
  product_aliases: [],
  shipments: [pendingA, pendingB, trackedC, legacy],
  shipment_items: items
};
const client = makeClient(rows);
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });
await cloud.load();

let view = await cloud.getShipment(pendingA);
check(view && view.shipment === pendingA && view.items.length === 1 && view.items[0].id === 201,
  '클라우드: 미등록 A 조회 → A 품목만', view && view.items.map((i) => i.id));
view = await cloud.getShipment('id:46');
check(view && view.shipment === pendingB && view.items.length === 1 && view.items[0].id === 202,
  "클라우드: 'id:46' 조회 → B 품목만", view && view.items.map((i) => i.id));
view = await cloud.getShipment(null);
check(view === null, '클라우드: null 로 조회하면 아무 송장도 열지 않는다');
view = await cloud.getShipment('45820865999');
check(view && view.shipment === trackedC && view.items.length === 1 && view.items[0].id === 203,
  '클라우드: 옛 호출 tracking_no 문자열도 그대로 동작');
view = await cloud.getShipment(legacy);
check(view && view.items.length === 1 && view.items[0].id === 204, '클라우드: shipment_id 없는 옛 행도 tracking_no 로 동작');

client.calls.length = 0;
let res = await cloud.scanItem(pendingA, 201);
check(res && res.ok === false && res.error === 'tracking_missing', '미등록 주문 스캔은 RPC 없이 tracking_missing');
check(client.calls.length === 0, '미등록 주문 스캔은 RPC/DB 호출 0건');

res = await cloud.setItemQty(pendingA, 201, 1);
check(res && res.ok === false && res.error === 'tracking_missing' && client.calls.length === 0, '미등록 주문 수량 수정도 호출 0건');

res = await cloud.completeShipment(pendingA);
check(res && res.ok === false && res.error === 'tracking_missing' && client.calls.length === 0, '미등록 주문 완료 처리도 호출 0건');

res = await cloud.scanItem(trackedC, 203);
const scanCall = client.calls.find((c) => c.op === 'rpc' && c.name === 'wms_scan_item');
check(res && res.ok === true && scanCall && scanCall.args.p_tracking === '45820865999' && scanCall.args.p_item_id === 203,
  '송장번호가 있으면 예전처럼 wms_scan_item(p_tracking) 호출', scanCall && scanCall.args);

client.calls.length = 0;
res = await cloud.assignItemSku(pendingA, 201, 'IP-SE-64-SV');
const upd = client.calls.find((c) => c.op === 'update' && c.table === 'shipment_items');
check(res && res.ok === true && upd && upd.filters.some((f) => f.col === 'id' && f.val === 201)
  && upd.filters.some((f) => f.col === 'shipment_id' && f.val === 44),
  '미등록 주문 품목 SKU 연결은 shipment_id 로 update', upd && upd.filters);

// 미등록 주문에 송장번호가 붙으면(같은 shipment_id) 그때부터 스캔 RPC 가 돈다
rows.shipments = [
  { shipment_id: 44, tracking_no: '45820865591', recipient: '조윤정' },
  pendingB, trackedC, legacy
];
rows.shipment_items = [
  { id: 201, shipment_id: 44, tracking_no: '45820865591', sku: 'IP-SE-64-SV', required_qty: 1, scanned_qty: 0 },
  items[1], items[2], items[3]
];
client.calls.length = 0;
await cloud.load();
res = await cloud.scanItem('id:44', 201);
const scan2 = client.calls.find((c) => c.op === 'rpc' && c.name === 'wms_scan_item');
check(res && res.ok === true && scan2 && scan2.args.p_tracking === '45820865591',
  '송장번호가 붙은 뒤에도 같은 키(id:44)로 조회·스캔된다', scan2 && scan2.args);

console.log(failed ? ('\nFAILED ' + failed) : '\nALL PASS');
process.exit(failed ? 1 : 0);
