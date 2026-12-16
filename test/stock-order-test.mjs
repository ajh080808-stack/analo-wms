/* 재고 정렬 순서와 상품명 표시 형식 검증 (DB 없이 순수 함수만)
   - 표시 형식: 기종 → 색상 → 용량  ('아이폰 6S 64GB 스페이스 그레이' → '아이폰 6S 스페이스 그레이 64GB')
   - 정렬: 기종(5S → 6 → 6S → SE → 7 → 8 → XS → 기타)
           → 색상(기본: 스페이스 그레이 → 실버 → 로즈 골드 → 골드 → 기타)
                  (아이폰 7만: 제트블랙 → 매트블랙 → 실버 → 로즈 골드 → 골드 → 레드 → 기타)
           → 용량(숫자 오름차순)
   - 재고 엑셀 내보내기도 화면과 같은 순서·같은 이름을 쓴다 */
import fs from 'node:fs';
import vm from 'node:vm';

function loadXlsx() {
  const src = fs.readFileSync(new URL('../assets/vendor/xlsx.full.min.js', import.meta.url), 'utf8');
  const sandbox = { exports: {}, module: { exports: {} }, console: console };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.module.exports && sandbox.module.exports.utils ? sandbox.module.exports : sandbox.exports;
}
globalThis.XLSX = loadXlsx();

const { formatProductName, compareStockOrder, sortStockItems, stockSortParts } =
  await import('../assets/lib/stockname.js');
const { buildStockAoa, buildStockWorkbook, parseStockRows } = await import('../assets/lib/stockexcel.js');
const { parseItemName } = await import('../assets/lib/parse.js');

let failed = 0;
function assert(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* 1. 이름 표시 형식: 기종 → 색상 → 용량 */
assert(formatProductName('아이폰 6S 64GB 스페이스 그레이') === '아이폰 6S 스페이스 그레이 64GB',
  '기종 용량 색상 → 기종 색상 용량');
assert(formatProductName({ sku: 'IP-7-32-MB', name: '아이폰 7 32GB 매트블랙' }) === '아이폰 7 매트블랙 32GB',
  '매트블랙 (SKU 색상 코드 유지)');
assert(formatProductName('아이폰 7 128GB 제트블랙') === '아이폰 7 제트블랙 128GB', '제트블랙');
assert(formatProductName('아이폰 SE 16GB 로즈 골드') === '아이폰 SE 로즈 골드 16GB', '로즈 골드');
assert(formatProductName('아이폰 XS 256GB 스페이스 그레이') === '아이폰 XS 스페이스 그레이 256GB', 'XS 스페이스 그레이');
assert(formatProductName('아이폰 6S 스페이스 그레이 64GB') === '아이폰 6S 스페이스 그레이 64GB',
  '이미 새 형식이면 그대로 (멱등)');
assert(formatProductName('내가 지은 이름') === '내가 지은 이름', '기종·용량·색상을 못 읽는 이름은 그대로');
assert(formatProductName('아이폰 12 미니 128GB 블루') === '아이폰 12 미니 128GB 블루',
  '기종 일부를 못 읽는 이름(12 미니)은 줄이지 않고 그대로');

/* 2. 운영 85개 상품명(2026-12-16 스냅샷)이 모두 새 형식으로 바뀌고, 두 번 적용해도 같다 */
const rows = JSON.parse(fs.readFileSync(new URL('./fixtures/products-20261216.json', import.meta.url), 'utf8'));
assert(rows.length === 85, 'fixture 85개');
const formatted = rows.map((p) => formatProductName(p));
assert(formatted.every((n) => /^아이폰 \S+ .+ \d+GB$/.test(n)), '운영 85개 상품명 모두 새 형식');
assert(formatted.every((n, i) => n !== rows[i].name && formatProductName(n) === n), '85개 모두 순서가 바뀌고 멱등');
assert(rows.every((p) => parseItemName(formatProductName(p)).key === parseItemName(p.name).key),
  '이름 순서를 바꿔도 매칭 키(기종|용량|색상)는 그대로');

/* 3. 정렬: 기종 → 색상 → 용량 */
const P = [
  { sku: 'IP-XS-512-SG', name: '아이폰 XS 512GB 스페이스 그레이', stock: 2 },
  { sku: 'IP-XS-64-SV', name: '아이폰 XS 64GB 실버', stock: 1 },
  { sku: 'IP-8-256-GD', name: '아이폰 8 256GB 골드', stock: 3 },
  { sku: 'IP-7-32-MB', name: '아이폰 7 32GB 매트블랙', stock: 9 },
  { sku: 'IP-7-32-JB', name: '아이폰 7 32GB 제트블랙', stock: 0 },
  { sku: 'IP-7-32-GD', name: '아이폰 7 32GB 골드', stock: 2 },
  { sku: 'IP-7-256-RD', name: '아이폰 7 256GB 레드', stock: 2 },
  { sku: 'IP-7-128-RG', name: '아이폰 7 128GB 로즈 골드', stock: 1 },
  { sku: 'IP-7-128-SV', name: '아이폰 7 128GB 실버', stock: 0 },
  { sku: 'IP-7-128-SG', name: '아이폰 7 128GB 스페이스 그레이', stock: 0 },
  { sku: 'IP-SE-16-RG', name: '아이폰 SE 16GB 로즈 골드', stock: 28 },
  { sku: 'IP-SE-16-SV', name: '아이폰 SE 16GB 실버', stock: 57 },
  { sku: 'IP-SE-16-SG', name: '아이폰 SE 16GB 스페이스 그레이', stock: 0 },
  { sku: 'IP-6S-128-SG', name: '아이폰 6S 128GB 스페이스 그레이', stock: 2 },
  { sku: 'IP-6S-64-SG', name: '아이폰 6S 64GB 스페이스 그레이', stock: 2 },
  { sku: 'IP-6S-16-GD', name: '아이폰 6S 16GB 골드', stock: 0 },
  { sku: 'IP-6S-64-RD', name: '아이폰 6S 64GB 레드', stock: 0 },
  { sku: 'IP-6-64-SG', name: '아이폰 6 64GB 스페이스 그레이', stock: 5 },
  { sku: 'IP-6-32-SV', name: '아이폰 6 32GB 실버', stock: 3 },
  { sku: 'IP-5S-64-GD', name: '아이폰 5S 64GB 골드', stock: 0 },
  { sku: 'IP-5S-16-SG', name: '아이폰 5S 16GB 스페이스 그레이', stock: 0 },
  { sku: 'IP-5S-32-SV', name: '아이폰 5S 32GB 실버', stock: 0 },
  { sku: 'AN-001', name: '아이폰 12 미니 128GB 블루', stock: 0 }
];
const expected = [
  'IP-5S-16-SG', 'IP-5S-32-SV', 'IP-5S-64-GD',
  'IP-6-64-SG', 'IP-6-32-SV',
  'IP-6S-64-SG', 'IP-6S-128-SG', 'IP-6S-16-GD', 'IP-6S-64-RD',
  'IP-SE-16-SG', 'IP-SE-16-SV', 'IP-SE-16-RG',
  'IP-7-32-JB', 'IP-7-32-MB', 'IP-7-128-SV', 'IP-7-128-RG', 'IP-7-32-GD', 'IP-7-256-RD', 'IP-7-128-SG',
  'IP-8-256-GD',
  'IP-XS-512-SG', 'IP-XS-64-SV',
  'AN-001'
];
const got = sortStockItems(P).map((p) => p.sku);
assert(got.join(',') === expected.join(','), '기종 → 색상 → 용량 → 기타 기종 순', got);
assert(P.map((p) => p.sku).join(',') !== got.join(','), '원본 배열은 바꾸지 않는다');

/* 기타 색상은 골드 뒤, 용량은 숫자 오름차순 (64 가 128 보다 앞) */
const iSg64 = got.indexOf('IP-6S-64-SG');
const iSg128 = got.indexOf('IP-6S-128-SG');
const iGd = got.indexOf('IP-6S-16-GD');
assert(iSg64 < iSg128 && iSg128 < iGd, '64 → 128 → (색상) 골드는 맨 뒤');
/* 아이폰 7만 색상 순서가 다르다: 제트블랙 → 매트블랙 → 실버 → 로즈 골드 → 골드 → 레드 → 기타(스페이스 그레이) */
const seven = got.filter((sku) => sku.indexOf('IP-7-') === 0);
assert(seven.join(',') === 'IP-7-32-JB,IP-7-32-MB,IP-7-128-SV,IP-7-128-RG,IP-7-32-GD,IP-7-256-RD,IP-7-128-SG',
  '아이폰 7 색상 순서: 제트블랙 → 매트블랙 → 실버 → 로즈 골드 → 골드 → 레드 → 기타', seven);
assert(got.indexOf('IP-7-128-RG') < got.indexOf('IP-7-32-GD') && got.indexOf('IP-7-32-GD') < got.indexOf('IP-7-256-RD'),
  '아이폰 7: 로즈 골드 → 골드 → 레드');
assert(got.indexOf('IP-7-32-MB') < got.indexOf('IP-7-128-SV') && got.indexOf('IP-7-256-RD') < got.indexOf('IP-7-128-SG'),
  '아이폰 7: 매트블랙이 실버보다 앞, 스페이스 그레이는 맨 뒤');
/* 같은 색 안에서는 용량 오름차순 */
const sevenSv = got.filter((sku) => sku.indexOf('IP-7-') === 0 && sku.endsWith('-SV'));
assert(sevenSv.join(',') === 'IP-7-128-SV', '아이폰 7 실버 용량순', sevenSv);
/* 다른 기종은 기존 순서 그대로 (레드는 기타 색상 → 골드 뒤) */
assert(got.indexOf('IP-6S-16-GD') < got.indexOf('IP-6S-64-RD'), '아이폰 6S는 기존 순서(골드 → 기타 색상 레드)');
assert(got.indexOf('IP-XS-512-SG') < got.indexOf('IP-XS-64-SV'), '아이폰 XS는 기존 순서(스페이스 그레이 → 실버)');
assert(compareStockOrder(P[0], P[1]) < 0 && compareStockOrder(P[1], P[0]) > 0, '비교 함수는 대칭 (같은 기종이면 스페이스 그레이가 실버보다 앞)');

/* 4. 재고 엑셀 내보내기: 같은 정렬 + 같은 이름 형식 */
const aoa = buildStockAoa(P);
assert(aoa[0].join(',') === 'SKU,기종,용량,색상,상품명,현재고', '헤더 열 순서 유지');
const skuOrder = aoa.slice(1).map((r) => r[0]);
assert(skuOrder.join(',') === expected.join(','), '엑셀 행 순서도 기종 → 색상 → 용량 → 기타', skuOrder);
const row7 = aoa.find((r) => r[0] === 'IP-7-32-MB');
assert(row7 && row7[1] === '7' && row7[2] === '32GB' && row7[3] === '매트블랙', '기종/용량/색상 열 값 유지');
assert(row7 && row7[4] === '아이폰 7 매트블랙 32GB' && row7[5] === 9, '엑셀 상품명은 기종 색상 용량, 수량 그대로');
assert(aoa.slice(1).every((r, i) => r[4] === formatProductName(P.find((p) => p.sku === r[0]))), '엑셀 모든 행 상품명이 새 형식');
assert(aoa.slice(1).reduce((a, r) => a + r[5], 0) === P.reduce((a, p) => a + p.stock, 0), '엑셀 총 수량 동일');
assert(aoa.slice(1).map((r) => r[0]).slice().sort().join(',') === P.map((p) => p.sku).slice().sort().join(','), 'SKU 집합 유지');

/* 5. 왕복: 새 이름이 붙은 상품 목록에 내보낸 파일을 그대로 올려도 변동 0 */
const Pnew = P.map((p) => ({ ...p, name: formatProductName(p) }));
const back = parseStockRows(aoa, Pnew, '재고');
assert(back.ok && back.matched.length === 0 && back.unmatched.length === 0 && back.errors.length === 0, '새 이름 왕복: 오류 없음');
assert(back.unchanged.length === P.length, '새 이름 왕복: 변동 0건', back.unchanged.length);

/* 6. 워크북으로 만들어도 같은 순서 */
const wb = buildStockWorkbook(globalThis.XLSX, P);
const ws = wb.Sheets[wb.SheetNames[0]];
const made = globalThis.XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
assert(made[0].join(',') === 'SKU,기종,용량,색상,상품명,현재고' && made[1][0] === 'IP-5S-16-SG' && made[made.length - 1][0] === 'AN-001',
  '만든 워크북도 같은 순서');
assert(made.length - 1 === P.length, '만든 워크북 행 수 동일', made.length - 1);

console.log('\n' + (failed ? failed + ' FAIL' : 'ALL PASS'));
process.exit(failed ? 1 : 0);
