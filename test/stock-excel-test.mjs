/* 재고 엑셀 내보내기/업로드 해석 검증 (DB 없이 순수 함수만)
   - 내보낸 파일을 그대로 다시 올리면 '변동 없음'이어야 한다 (왕복)
   - 예전에 쓰던 '기종 용량 색상 + 수량' 파일도 같은 SKU로 풀려야 한다 */
import fs from 'node:fs';
import vm from 'node:vm';

/* 브라우저의 <script> 로드와 같은 방식으로 벤더 XLSX 를 읽는다
   (package.json type 과 무관하게 동작하도록 require 를 쓰지 않는다) */
function loadXlsx() {
  const src = fs.readFileSync(new URL('../assets/vendor/xlsx.full.min.js', import.meta.url), 'utf8');
  const sandbox = { exports: {}, module: { exports: {} }, console: console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.module.exports && sandbox.module.exports.utils ? sandbox.module.exports : sandbox.exports;
}

globalThis.XLSX = loadXlsx();

const {
  buildStockAoa, buildStockWorkbook, parseStockRows, parseStockWorkbook, buildApplyItems,
  parseSkuParts, detectColorCode
} = await import('../assets/lib/stockexcel.js');

function assert(cond, label) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label);
  if (!cond) process.exitCode = 1;
}

const products = [
  { sku: 'IP-5S-16-SG', name: '아이폰 5S 16GB 스페이스 그레이', stock: 0 },
  { sku: 'IP-6-64-SG', name: '아이폰 6 64GB 스페이스 그레이', stock: 5 },
  { sku: 'IP-6S-64-SV', name: '아이폰 6S 64GB 실버', stock: 36 },
  { sku: 'IP-7-32-MB', name: '아이폰 7 32GB 매트블랙', stock: 9 },
  { sku: 'IP-7-256-RD', name: '아이폰 7 256GB 레드', stock: 2 },
  { sku: 'IP-8-64-SG', name: '아이폰 8 64GB 스페이스 그레이', stock: 1 },
  { sku: 'IP-SE-16-RG', name: '아이폰 SE 16GB 로즈 골드', stock: 28 },
  { sku: 'IP-XS-256-GD', name: '아이폰 XS 256GB 골드', stock: 17 }
];

/* 1. SKU 풀기 */
const parts = parseSkuParts('IP-6S-64-SV');
assert(parts && parts.model === '6S' && parts.capacity === '64GB' && parts.color === 'SV', 'SKU → 기종/용량/색상');
assert(parseSkuParts('AN-001') === null, '규칙 밖 SKU는 null');
assert(detectColorCode('제트블랙') === 'JB' && detectColorCode('매트블랙') === 'MB', '제트/매트블랙을 블랙과 구분');
assert(detectColorCode('스페이스 그레이') === 'SG' && detectColorCode('로즈골드') === 'RG', '스페이스 그레이/로즈골드');

/* 2. 내보내기 열 구성 */
const aoa = buildStockAoa(products);
assert(aoa.length === products.length + 1, '헤더 1행 + 상품 ' + products.length + '행');
assert(aoa[0].join(',') === 'SKU,기종,용량,색상,상품명,현재고', '헤더 열 순서');
const first = aoa.find((r) => r[0] === 'IP-7-32-MB');
assert(first && first[1] === '7' && first[2] === '32GB' && first[3] === '매트블랙' && first[5] === 9, '기종/용량/색상/현재고 값');

/* 3. 왕복: 내보낸 파일을 그대로 다시 올리면 변동 0 */
const back = parseStockRows(aoa, products, '재고');
assert(back.ok, '내보낸 시트를 다시 읽음');
assert(back.headerRow === 1, '머리말 1행');
assert(back.matched.length === 0 && back.unchanged.length === products.length, '왕복 시 변동 0건');
assert(back.totals.before === back.totals.after && back.totals.delta === 0, '왕복 총 재고 동일');

/* 4. 예전 형식: '기종 용량 색상' + '수량' */
const legacy = [
  ['기종 용량 색상', '수량'],
  ['아이폰5S 16GB, 스페이스그레이', 0],
  ['아이폰6S 32GB, 실버', 0],
  ['아이폰6S 64GB, 실버', 40],
  ['아이폰7 32GB, 매트블랙', 9],
  ['아이폰7 256GB, 제트블랙', 3],
  ['아이폰SE 16GB, 로즈골드', 30],
  ['아이폰XS 256GB, 골드', 16],
  ['아이폰8 64GB, 스페이스 그레이', -1],
  ['레트로-IP 6(로즈골드)', 0],
  ['아이폰6 64GB, 스페이스 그레이', ''],
  ['', 7]
];
const r = parseStockRows(legacy, products, 'Sheet1');
assert(r.ok && r.headerRow === 1, '예전 형식 머리말 인식');
const bySku = new Map(r.matched.map((e) => [e.sku, e]));
assert(bySku.get('IP-6S-64-SV') && bySku.get('IP-6S-64-SV').delta === 4, '아이폰6S 64GB 실버 36 → 40 (+4)');
assert(bySku.get('IP-SE-16-RG') && bySku.get('IP-SE-16-RG').after === 30, '로즈골드 표기 인식');
assert(bySku.get('IP-XS-256-GD') && bySku.get('IP-XS-256-GD').delta === -1, 'XS 256 골드 17 → 16 (-1)');
assert(bySku.get('IP-6-64-SG') === undefined, '변동 없는 행은 matched 에 없음');
assert(r.unchanged.some((e) => e.sku === 'IP-7-32-MB'), '변동 없음에 7 32 매트');
assert(r.unmatched.length === 3, '미등록 3건(6S 32GB 실버, 7 256 제트블랙, 레트로)');
assert(r.unmatched.every((u) => /스페이스|제트|레트로|실버/.test(u.label)), '미등록 행은 표기를 그대로 보여 줌');
assert(r.errors.length === 1 && r.errors[0].reason === 'negative', '음수는 오류');
assert(r.blanks === 1, '수량 빈 칸은 건너뜁니다');
assert(r.totals.before === 90 && r.totals.after === 95, '총 재고 90 → 95: ' + r.totals.before + ' → ' + r.totals.after);

/* 5. 적용 본문: 기존 수량을 expected 로 함께 보낸다 */
const items = buildApplyItems(r);
assert(items.length === r.matched.length, '적용 항목 수 = 바뀌는 SKU 수');
const se = items.find((i) => i.sku === 'IP-SE-16-RG');
assert(se && se.qty === 30 && se.expected === 28, 'expected 는 미리보기 때 본 기존 수량');

/* 6. 같은 SKU가 다른 수량으로 두 번 → 오류 */
const dup = parseStockRows([
  ['SKU', '현재고'],
  ['IP-6S-64-SV', 10],
  ['ip-6s-64-sv ', 12]
], products, '재고');
assert(dup.errors.length === 1 && dup.errors[0].reason === 'duplicate', '중복 SKU 다른 수량은 오류');
assert(dup.matched.length === 1 && dup.matched[0].after === 10, '첫 행만 반영 대상');

/* 7. 같은 SKU 같은 수량 두 번 → 조용히 한 번 */
const dupSame = parseStockRows([
  ['SKU', '현재고'],
  ['IP-6S-64-SV', 10],
  ['IP-6S-64-SV', 10]
], products, '재고');
assert(dupSame.errors.length === 0 && dupSame.matched.length === 1, '중복 같으면 1건');

/* 8. 합계 행과 쉼표 숫자 */
const withTotal = parseStockRows([
  ['SKU', '현재고'],
  ['IP-6S-64-SV', '1,024'],
  ['합계', 1024]
], products, '재고');
assert(withTotal.matched.length === 1 && withTotal.matched[0].after === 1024, '쉼표 숫자 읽기');
assert(withTotal.unmatched.length === 0, '합계 행은 건너뜀(미등록 경고 없음)');

/* 9. 상품명으로만 있는 시트 */
const byName = parseStockRows([
  ['상품명', '재고수량'],
  ['아이폰 8 64GB 스페이스 그레이', 4]
], products, '재고');
assert(byName.matched.length === 1 && byName.matched[0].sku === 'IP-8-64-SG', '상품명으로 매칭');

/* 10. 여러 시트 중 재고 표가 있는 시트를 고른다 */
const wb = globalThis.XLSX.utils.book_new();
globalThis.XLSX.utils.book_append_sheet(wb, globalThis.XLSX.utils.aoa_to_sheet([['메모'], ['아무 내용']]), '안내');
globalThis.XLSX.utils.book_append_sheet(wb, globalThis.XLSX.utils.aoa_to_sheet(legacy), '재고');
const picked = parseStockWorkbook(globalThis.XLSX, wb, products);
assert(picked && picked.sheet === '재고', '재고 시트 자동 선택');

/* 11. 엑셀 파일 자체를 만들고 다시 읽기 */
const made = buildStockWorkbook(globalThis.XLSX, products);
const madeSheet = made.Sheets[made.SheetNames[0]];
const madeRows = globalThis.XLSX.utils.sheet_to_json(madeSheet, { header: 1, defval: '' });
const remade = parseStockRows(madeRows, products, made.SheetNames[0]);
assert(remade.ok && remade.unchanged.length === products.length, '만든 워크북 왕복');

console.log('\n마지막 확인: 변동 ' + r.matched.length + '건 / 미등록 ' + r.unmatched.length + '건 / 오류 ' + r.errors.length + '건');
process.exit(process.exitCode || 0);
