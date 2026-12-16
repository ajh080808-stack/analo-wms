/* 재고 일괄 수정의 저장소 배선 검증 (DB 없이)
   - 클라우드: 화면이 어떤 RPC를 어떤 인자로 부르는지, 실패하면 어떻게 대체하는지
   - 로컬: 재고와 조정 로그가 같이 바뀌는지 */
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };

const { createCloudStore, createLocalStore } = await import('../assets/lib/store.js');

function assert(cond, label) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label);
  if (!cond) process.exitCode = 1;
}

/* Supabase 클라이언트 최소 흉내: from() 체인은 빈 결과, rpc() 는 기록 후 응답 */
function makeClient(responder) {
  const calls = [];
  function chain(table) {
    const q = {
      select: () => q,
      order: () => q,
      limit: () => q
    };
    q.then = (resolve) => resolve({ data: [], error: null, count: 0 });
    return q;
  }
  return {
    calls: calls,
    from: chain,
    channel: () => ({ on: function () { return this; }, subscribe: () => {} }),
    removeChannel: () => {},
    rpc: (name, args) => {
      calls.push({ name: name, args: args });
      return Promise.resolve(responder(name, args, calls.length - 1));
    }
  };
}

/* 1. 정상: wms_excel_apply_stock 한 번, 인자 모양 확인 */
const okClient = makeClient(() => ({
  data: { ok: true, changed: 1, unchanged: 0, total_before: 36, total_after: 40, total_delta: 4, items: [] },
  error: null
}));
const cloud = createCloudStore('https://demo.supabase.co', 'anon', { client: okClient });
const res = await cloud.applyStockEdits(
  [{ sku: ' ip-6s-64-sv ', qty: 40, expected: 36 }],
  "'1216.xlsx' 엑셀 일괄 수정"
);
assert(okClient.calls.length === 1, 'RPC 한 번 호출');
assert(okClient.calls[0].name === 'wms_excel_apply_stock', 'RPC 이름: ' + okClient.calls[0].name);
const args = okClient.calls[0].args;
assert(Array.isArray(args.p_items) && args.p_items.length === 1, 'p_items 배열');
assert(args.p_items[0].sku === 'IP-6S-64-SV' && args.p_items[0].qty === 40 && args.p_items[0].expected === 36, 'p_items 내용(sku 정규화/qty/expected)');
assert(args.p_warehouse === 'WH_MAIN', 'p_warehouse 기본값');
assert(args.p_force === true, '미리보기에서 확인했으므로 p_force');
assert(args.p_note === "'1216.xlsx' 엑셀 일괄 수정", 'p_note 는 원장에 남길 메모');
assert(res.ok === true && res.changed === 1 && res.total_delta === 4, '응답을 그대로 돌려줌');

/* 2. 함수가 없는 DB: wms_sync_adjust_physical 로 한 건씩 */
const missing = makeClient((name) => {
  if (name === 'wms_excel_apply_stock') {
    return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.wms_excel_apply_stock' } };
  }
  return { data: { ok: true, physical_qty: 40 }, error: null };
});
const cloud2 = createCloudStore('https://demo.supabase.co', 'anon', { client: missing });
const res2 = await cloud2.applyStockEdits([
  { sku: 'IP-6S-64-SV', qty: 40, expected: 36 },
  { sku: 'IP-7-32-RD', qty: 0, expected: 1 }
]);
assert(missing.calls[0].name === 'wms_excel_apply_stock', '먼저 새 함수를 시도');
assert(missing.calls.filter((c) => c.name === 'wms_sync_adjust_physical').length === 2, '대체 경로로 두 건 호출');
assert(res2.ok === true && res2.changed === 2 && res2.fallback === 'wms_sync_adjust_physical', '대체 반영 결과');
assert(res2.total_before === 37 && res2.total_after === 40, '대체 경로 합계: ' + res2.total_before + ' → ' + res2.total_after);

/* 3. 둘 다 없는 아주 옛 DB: wms_adjust */
const legacy = makeClient((name) => {
  if (name === 'wms_adjust') return { data: { ok: true, stock: 40 }, error: null };
  return { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
});
const cloud3 = createCloudStore('https://demo.supabase.co', 'anon', { client: legacy });
const res3 = await cloud3.applyStockEdits([{ sku: 'IP-6S-64-SV', qty: 40, expected: 36 }]);
assert(res3.ok === true && res3.fallback === 'wms_adjust', '두 번째 대체 경로');
assert(legacy.calls.some((c) => c.name === 'wms_adjust' && c.args.p_new_stock === 40), 'wms_adjust 인자');

/* 4. 권한 없음/검증 실패 응답은 그대로 화면에 전달 */
const denied = makeClient(() => ({ data: { ok: false, error: 'forbidden', need: 'can_adjust_stock' }, error: null }));
const cloud4 = createCloudStore('https://demo.supabase.co', 'anon', { client: denied });
const res4 = await cloud4.applyStockEdits([{ sku: 'IP-6S-64-SV', qty: 40, expected: 36 }]);
assert(res4.ok === false && res4.error === 'forbidden', 'DB 거부 응답 유지');

/* 5. 빈 목록 */
const cloud5 = createCloudStore('https://demo.supabase.co', 'anon', { client: makeClient(() => ({ data: {}, error: null })) });
const res5 = await cloud5.applyStockEdits([]);
assert(res5.ok === false && res5.error === 'empty', '빈 목록은 호출하지 않음');

/* 6. 로컬 모드 */
const local = createLocalStore();
await local.load();
await local.upsertProduct({ sku: 'IP-6S-64-SV', name: '아이폰 6S 64GB 실버', stock: 36 });
await local.upsertProduct({ sku: 'IP-7-32-RD', name: '아이폰 7 32GB 레드', stock: 1 });
const lres = await local.applyStockEdits(
  [{ sku: 'IP-6S-64-SV', qty: 40, expected: 36 }, { sku: 'IP-7-32-RD', qty: 1, expected: 1 }],
  '엑셀 일괄 수정'
);
assert(lres.ok && lres.changed === 1 && lres.unchanged === 1, '로컬: 변경 1건, 변동 없음 1건');
const snap = local.snapshot();
assert(snap.products.find((p) => p.sku === 'IP-6S-64-SV').stock === 40, '로컬: 재고 40');
const logs = await local.getLogs({ type: 'ADJUST' });
assert(logs.rows.length === 1 && logs.rows[0].qty_change === 4 && logs.rows[0].note === '엑셀 일괄 수정', '로컬: 조정 로그 1건');

console.log('\n호출 순서(정상 경로):', okClient.calls.map((c) => c.name).join(', '));
process.exit(process.exitCode || 0);
