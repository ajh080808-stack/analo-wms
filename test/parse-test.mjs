/* 명세 파서 검증: 실제 로젠 엑셀로 확인 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.XLSX = require('../assets/vendor/xlsx.full.min.js');

const { parseWorkbook, expandItemName } = await import('../assets/lib/import.js');
const { parseItemName, resolveProduct, suggestProduct, norm } = await import('../assets/lib/parse.js');

const file = process.argv[2];
const wb = XLSX.read(fs.readFileSync(file), { type: 'buffer' });
const parsed = parseWorkbook(wb, path.basename(file));

console.log('shipments', parsed.shipments.length);
console.log('stats', parsed.stats);
console.log('warnings', parsed.warnings);

let itemRows = 0, qty = 0;
const names = new Map();
parsed.shipments.forEach((s) => {
  itemRows += s.items.length;
  qty += s.total_qty;
  s.items.forEach((it) => {
    const k = it.tag + '|' + it.clean_item_name;
    names.set(k, (names.get(k) || 0) + it.required_qty);
  });
});
console.log('item rows', itemRows, 'qty', qty);

console.log('\n-- 품목 표기와 정규화 키 --');
for (const [k, n] of names) {
  const raw = k.split('|')[1];
  const p = parseItemName(raw);
  console.log(JSON.stringify(k), '=>', p.key, '|', p.display, '| qty', n);
}

const keys = new Map();
parsed.shipments.forEach((s) => s.items.forEach((it) => {
  const p = parseItemName(it.raw_item_name);
  const k = p.key || 'NAME:' + norm(it.clean_item_name);
  keys.set(k, (keys.get(k) || 0) + it.required_qty);
}));
console.log('\n-- 묶인 상품 그룹', keys.size, '--');
for (const [k, n] of keys) console.log(k, n);

// 상품을 만든 뒤 모든 품목이 매칭되는지
const products = [];
const aliases = [];
for (const [k, n] of keys) {
  const sample = parsed.shipments.flatMap((s) => s.items).find((it) => {
    const p = parseItemName(it.raw_item_name);
    return (p.key || 'NAME:' + norm(it.clean_item_name)) === k;
  });
  const sug = suggestProduct(sample.raw_item_name);
  products.push({ sku: sug.sku || ('AN-' + (products.length + 1)), name: sug.name || sample.clean_item_name, stock: 0 });
}
let bad = 0;
parsed.shipments.forEach((s) => s.items.forEach((it) => {
  const r = resolveProduct(it.raw_item_name, products, aliases);
  if (!r) { bad++; console.log('UNMATCHED', it.raw_item_name); }
}));
console.log('\n매칭 실패', bad, '건 / 상품', products.length, '개');
console.log(products.map((p) => p.sku + ' ' + p.name).join('\n'));

console.log('\n-- 확장 테스트 --');
['아이폰 6S x2', '(교환)아이폰 XS 256GB 실버', '아이폰 6S + 케이스', '아이폰SE 32GB, 스페이스 그레이'].forEach((t) => {
  console.log(t, '=>', JSON.stringify(expandItemName(t)));
});
