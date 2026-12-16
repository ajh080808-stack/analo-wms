/* 반품 완료 확인 대기 배선 검증 (DB 없이)
   - 운영 DB(return_review_queue)에서 '대기(pending)'만 화면 목록으로 올린다
   - 표가 아직 없는 DB(마이그레이션 전)에서는 화면이 깨지지 않고 빈 목록
   - 양품/폐기 선택은 wms_resolve_return(p_id, p_action) 한 번으로 보낸다
   - 잘못된 동작 값은 RPC 를 부르지 않는다
   - 로컬 모드에는 반품 대기가 없다(cloud_only) */

const { createCloudStore, createLocalStore } = await import('../assets/lib/store.js');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 가짜 Supabase ---------- */
function makeClient(rows, opts) {
  const o = opts || {};
  const calls = [];
  function chain(table) {
    const q = { table: table };
    const finish = () => {
      if (o.tableError && o.tableError[table]) return { data: null, error: o.tableError[table], count: 0 };
      return { data: (rows[table] || []).slice(), error: null, count: (rows[table] || []).length };
    };
    q.select = () => q;
    q.order = () => q;
    q.limit = () => q;
    q.eq = () => q;
    q.then = (resolve) => resolve(finish());
    return q;
  }
  return {
    calls: calls,
    from: chain,
    channel: () => ({ on: function () { return this; }, subscribe: () => {} }),
    removeChannel: () => {},
    rpc: (name, args) => {
      calls.push({ name: name, args: args });
      if (name === 'wms_resolve_return') {
        const res = o.resolve ? o.resolve(args) : { ok: true, action: args.p_action, physical_delta: 1 };
        return Promise.resolve({ data: res, error: null });
      }
      return Promise.resolve({ data: { ok: true }, error: null });
    }
  };
}

const RET_PENDING = {
  id: 7, store_id: 'NAVER_MAIN', platform: 'NAVER', order_id: '2026121667831221',
  order_item_id: 'P-44', sku: 'IP-SE-64-SV', product_name: '아이폰 SE 64GB 실버',
  buyer_name: '조윤정', qty: 1, returned_at: '2026-12-16T09:20:00+00:00',
  auto_released_qty: 0, shipped_recorded_qty: 1, status: 'pending'
};
const RET_DONE = {
  id: 3, store_id: 'CAFE24_MAIN', platform: 'CAFE24', order_id: '20261216-0000011',
  order_item_id: 'ITEM-1', sku: 'IP-SE-64-SG', product_name: '아이폰 SE 64GB 실버',
  buyer_name: '박서영', qty: 1, returned_at: '2026-12-15T05:00:00+00:00',
  auto_released_qty: 0, shipped_recorded_qty: 1, status: 'restocked'
};

const base = { products: [{ sku: 'IP-SE-64-SV', name: '아이폰 SE 64GB 실버', stock: 61 }], product_aliases: [], shipments: [], shipment_items: [] };

/* 1. 대기 건만 목록에 올린다 */
const client = makeClient(Object.assign({}, base, { return_review_queue: [RET_PENDING, RET_DONE] }));
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: client });
const snap = await cloud.load();
check(Array.isArray(snap.returns), 'snapshot 에 returns 배열');
check(snap.returns.length === 1, 'pending 1건만 올린다', snap.returns.map((r) => r.id));
check(snap.returns[0].id === 7 && snap.returns[0].sku === 'IP-SE-64-SV', '대기 건 내용', snap.returns[0]);
check(snap.returns[0].buyer_name === '조윤정' && snap.returns[0].qty === 1, '주문자·수량 전달');

/* 2. 양품 → restock RPC 1회 */
client.calls.length = 0;
let res = await cloud.resolveReturn(7, 'restock');
const rpc1 = client.calls.filter((c) => c.name === 'wms_resolve_return');
check(res && res.ok === true, '양품 처리 응답', res);
check(rpc1.length === 1, 'wms_resolve_return 한 번', client.calls);
check(rpc1[0] && rpc1[0].args.p_id === 7 && rpc1[0].args.p_action === 'restock', 'RPC 인자(id/action)', rpc1[0] && rpc1[0].args);

/* 3. 폐기 → discard */
client.calls.length = 0;
res = await cloud.resolveReturn(7, 'discard');
const rpc2 = client.calls.filter((c) => c.name === 'wms_resolve_return');
check(rpc2.length === 1 && rpc2[0].args.p_action === 'discard', '폐기는 discard 로 보낸다', rpc2.map((c) => c.args));

/* 4. 잘못된 동작 값은 RPC 0건 */
client.calls.length = 0;
res = await cloud.resolveReturn(7, 'delete');
check(res && res.ok === false && res.error === 'bad_action', '이상한 동작 값은 bad_action', res);
check(client.calls.length === 0, '잘못된 값은 RPC 호출 0건', client.calls.length);

/* 5. DB 가 거부(이미 처리됨)하면 그대로 전달 */
const staleClient = makeClient(Object.assign({}, base, { return_review_queue: [RET_PENDING] }), {
  resolve: () => ({ ok: false, error: 'already_resolved', status: 'restocked' })
});
const stale = createCloudStore('https://demo.supabase.co', 'anon', { client: staleClient });
await stale.load();
res = await stale.resolveReturn(7, 'restock');
check(res && res.ok === false && res.error === 'already_resolved', 'already_resolved 그대로 전달', res);

/* 6. 표가 없으면(마이그레이션 전) 빈 목록으로 두고 화면은 살아 있다 */
const oldClient = makeClient(base, {
  tableError: {
    return_review_queue: { code: 'PGRST205', message: "Could not find the table 'public.return_review_queue' in the schema cache" }
  }
});
const oldStore = createCloudStore('https://demo.supabase.co', 'anon', { client: oldClient });
let oldSnap = null;
let threw = null;
try { oldSnap = await oldStore.load(); } catch (e) { threw = e; }
check(threw === null, '표가 없어도 새로고침이 죽지 않는다', threw && threw.message);
check(oldSnap && Array.isArray(oldSnap.returns) && oldSnap.returns.length === 0, '표가 없으면 빈 목록', oldSnap && oldSnap.returns);
check(oldSnap && oldSnap.products.length === 1, '표가 없어도 다른 데이터는 그대로 온다');

/* 6-1. 조회 권한이 없어도(42501) 화면은 살아 있다 */
const deniedClient = makeClient(base, {
  tableError: {
    return_review_queue: { code: '42501', message: 'permission denied for table return_review_queue' }
  }
});
const deniedStore = createCloudStore('https://demo.supabase.co', 'anon', { client: deniedClient });
const deniedSnap = await deniedStore.load();
check(deniedSnap.returns.length === 0, '권한 없으면 반품 목록은 빈 값', deniedSnap.returns);
check(deniedSnap.products.length === 1, '권한 없어도 다른 데이터는 온다');

/* 7. 로컬 모드 */
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };
const local = createLocalStore();
const localSnap = await local.load();
check(Array.isArray(localSnap.returns) && localSnap.returns.length === 0, '로컬 모드는 반품 대기 없음');
res = await local.resolveReturn(7, 'restock');
check(res && res.ok === false && res.error === 'cloud_only', '로컬 모드는 cloud_only', res);

console.log(failed ? ('\nFAILED ' + failed) : '\nALL PASS');
process.exit(failed ? 1 : 0);
