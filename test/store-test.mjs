/* 로컬 저장소 동작 검증: 업로드 -> 스캔 -> 출고 확정 -> 재고/로그 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.XLSX = require('../assets/vendor/xlsx.full.min.js');

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k)
};
globalThis.window = { addEventListener() {} };

const { parseWorkbook } = await import('../assets/lib/import.js');
const { parseItemName, resolveProduct, suggestProduct, norm } = await import('../assets/lib/parse.js');
const { createLocalStore } = await import('../assets/lib/store.js');

const wb = XLSX.read(fs.readFileSync(process.argv[2]), { type: 'buffer' });
const parsed = parseWorkbook(wb, 'test.xlsx');
const store = createLocalStore();
await store.load();

function assert(cond, label) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label);
  if (!cond) process.exitCode = 1;
}

// 1. 상품 자동 생성 (제안 SKU)
const skus = new Map();
for (const ship of parsed.shipments) {
  for (const it of ship.items) {
    const p = parseItemName(it.raw_item_name);
    const key = p.key || 'NAME:' + norm(it.clean_item_name);
    if (!skus.has(key)) {
      const sug = suggestProduct(it.raw_item_name);
      const sku = sug.sku || 'AN-' + (skus.size + 1);
      await store.upsertProduct({ sku, name: sug.name || it.clean_item_name, stock: 0 });
      skus.set(key, sku);
    }
    it.sku = skus.get(key);
  }
}
assert(store.snapshot().products.length === 18, '상품 18개 생성');

// 2. 명세 등록
const result = await store.importShipments(parsed.shipments, '12-11 테스트');
assert(result.imported === 31, '송장 31건 등록');
let snap = store.snapshot();
assert(snap.shipments.length === 31 && snap.items.length === 31, '송장/품목 수');

// 3. 첫 송장 스캔
const ship = parsed.shipments[0];
const view = await store.getShipment(ship.tracking_no);
assert(view.items.length === 1 && view.shipment.status === 'pending', '대기 송장 조회');

const item = view.items[0];
const scan1 = await store.scanItem(ship.tracking_no, item.id);
assert(scan1.ok && scan1.completed === true, '한 품목 스캔 후 완료 판정');

const scan2 = await store.scanItem(ship.tracking_no, item.id);
assert(!scan2.ok && scan2.error === 'over_qty', '수량 초과 차단');

// 4. 출고 확정
const done = await store.completeShipment(ship.tracking_no);
assert(done.ok, '출고 확정');
snap = store.snapshot();
const completed = snap.shipments.find((s) => s.tracking_no === ship.tracking_no);
assert(completed.status === 'completed' && !!completed.completed_at, '상태 completed');
const prod = snap.products.find((p) => p.sku === item.sku);
assert(prod.stock === -1, '재고 차감 (-1): ' + prod.stock);

const logs = await store.getLogs({ type: 'OUT' });
assert(logs.rows.length === 1 && logs.rows[0].qty_change === -1 && logs.rows[0].stock_after === -1, 'OUT 로그 기록');

const again = await store.completeShipment(ship.tracking_no);
assert(!again.ok && again.error === 'already_completed', '중복 확정 차단');

// 5. 같은 송장 재업로드 시 건너뜀
const reimport = await store.importShipments([parsed.shipments[0]], '12-11 테스트');
assert(reimport.skipped === 1, '완료 송장 재업로드 건너뜀');

// 6. 입고와 조정
const recv = await store.receive(prod.sku, 5, '입고 테스트');
assert(recv.ok && recv.stock === 4, '입고 +5 (재고 4)');
const adj = await store.adjust(prod.sku, 10, '실사');
assert(adj.ok && adj.stock === 10, '실사 조정 10');
const allLogs = await store.getLogs({});
assert(allLogs.rows.length === 3, '로그 3건 (OUT, IN, ADJUST)');

// 7. 별칭 해석
await store.addAlias('아이폰XS 256GB 골드', 'IP-XS-256-GD');
const resolved = resolveProduct('아이폰XS 256GB 골드', store.snapshot().products, store.snapshot().aliases);
assert(resolved && resolved.product.sku === 'IP-XS-256-GD', '별칭으로 상품 해석');

// 8. 초기화
await store.reset('data');
snap = store.snapshot();
assert(snap.shipments.length === 0 && snap.products.every((p) => p.stock === 0), '초기화 후 송장 0, 재고 0');

console.log('\n남은 상품:', store.snapshot().products.length, '/ 로그:', (await store.getLogs({})).total);

process.exit(process.exitCode || 0);
