/* 재고 탭 기종·색상·용량 필터 검증 (DB·브라우저 없이)
   1. 운영 DB 85개 상품(2026-12-18 스냅샷) 전수 파싱 — 누락·오분류 0
   2. 기종을 고르면 색상·용량 옵션이 그 기종 안에서만 좁혀진다(기종→색상→용량 연동)
   3. 기종·색상·용량·재고 있음만 조건이 모두 함께(AND) 걸린다
   4. 이름만 있는 상품·규칙 밖 SKU·분류 불가 상품(기타)도 빠지지 않는다
   5. 화면 배선: index.html 필터 UI · app.js 처리 · CSS(모바일 390px 2열) · 캐시 버전
*/
import fs from 'node:fs';

const {
  stockFilterParts, stockFilterOptions, pruneStockFilter, filterStockProducts,
  isStockFilterActive, FILTER_ETC, modelLabelOf, formatProductName
} = await import('../assets/lib/stockname.js');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 1. 운영 85개 상품 전수 파싱 ---------- */
const live = JSON.parse(fs.readFileSync(new URL('./fixtures/products-20261218.json', import.meta.url), 'utf8'));
check(live.length === 85, '운영 스냅샷 85개', live.length);

const parsed = live.map((p) => ({ p, parts: stockFilterParts(p) }));
const unparsed = parsed.filter((x) => !x.parts.model || !x.parts.colorCode || !x.parts.capacity);
check(unparsed.length === 0, '85개 모두 기종·색상·용량 추출(누락 0)', unparsed.slice(0, 3).map((x) => x.p.sku));
check(parsed.every((x) => x.parts.model !== FILTER_ETC && x.parts.colorCode !== FILTER_ETC && x.parts.capacity !== FILTER_ETC),
  '85개 중 기타로 떨어지는 상품 0');
check(parsed.every((x) => {
  const sku = x.p.sku.split('-'); // IP-6S-64-SV
  return x.parts.model === sku[1] && x.parts.capacity === sku[2] + 'GB' && x.parts.colorCode === sku[3];
}), '85개 모두 SKU 규칙(IP-기종-용량-색상)과 일치');

const optsAll = stockFilterOptions(live, {});
check(optsAll.models.map((o) => o.value).join(',') === '5S,6,6S,SE,7,8,XS',
  '기종 목록 = 5S→6→6S→SE→7→8→XS', optsAll.models);
check(optsAll.models.map((o) => o.label).join(',') === '아이폰 5S,아이폰 6,아이폰 6S,아이폰 SE,아이폰 7,아이폰 8,아이폰 XS',
  '기종 표시 이름(아이폰 5S … 아이폰 XS)', optsAll.models.map((o) => o.label));
check(optsAll.colors.map((o) => o.value).join(',') === 'SG,SV,RG,GD,JB,MB,RD',
  '전체 색상 순서 = 스페이스 그레이→실버→로즈 골드→골드→제트블랙→매트블랙→레드', optsAll.colors);
check(optsAll.colors.map((o) => o.label).join(',') === '스페이스 그레이,실버,로즈 골드,골드,제트블랙,매트블랙,레드',
  '색상 표시 이름', optsAll.colors.map((o) => o.label));
check(optsAll.capacities.map((o) => o.value).join(',') === '16GB,32GB,64GB,128GB,256GB,512GB',
  '전체 용량 순서 = 숫자 오름차순', optsAll.capacities);

/* ---------- 2. 기종 → 색상 → 용량 연동 ---------- */
const EXPECT = {
  '5S': { colors: 'SG,SV,GD', caps: '16GB,32GB,64GB' },
  '6': { colors: 'SG,SV,GD', caps: '16GB,32GB,64GB' },
  '6S': { colors: 'SG,SV,RG,GD', caps: '16GB,32GB,64GB,128GB' },
  'SE': { colors: 'SG,SV,RG,GD', caps: '16GB,32GB,64GB,128GB' },
  '7': { colors: 'JB,MB,SV,RG,GD,RD', caps: '32GB,128GB,256GB' },
  '8': { colors: 'SG,SV,GD,RD', caps: '64GB,256GB' },
  'XS': { colors: 'SG,SV,GD', caps: '64GB,256GB,512GB' }
};
for (const [model, exp] of Object.entries(EXPECT)) {
  const o = stockFilterOptions(live, { model });
  check(o.colors.map((x) => x.value).join(',') === exp.colors, '기종 ' + model + ' 색상 옵션 연동', o.colors.map((x) => x.value));
  check(o.capacities.map((x) => x.value).join(',') === exp.caps, '기종 ' + model + ' 용량 옵션 연동', o.capacities.map((x) => x.value));
}
/* 색상까지 고르면 그 색상에 있는 용량만 남는다 */
check(stockFilterOptions(live, { model: '8', color: 'RD' }).capacities.map((x) => x.value).join(',') === '64GB,256GB',
  '아이폰 8 레드 용량 = 64·256GB');
check(stockFilterOptions(live, { model: '7', color: 'SV' }).capacities.map((x) => x.value).join(',') === '32GB,128GB,256GB',
  '아이폰 7 실버 용량 = 32·128·256GB');
check(stockFilterOptions(live, { model: 'SE', color: 'RG' }).capacities.map((x) => x.value).join(',') === '16GB,32GB,64GB,128GB',
  '아이폰 SE 로즈 골드 용량 = 16·32·64·128GB');
/* 기종을 바꿀 때 그 기종에 없는 색상·용량은 자동으로 전체('')로 돌아간다 */
const pruned = pruneStockFilter(live, { model: '8', color: 'JB', capacity: '32GB', inStock: true });
check(pruned.model === '8' && pruned.color === '' && pruned.capacity === '' && pruned.inStock === true,
  '아이폰 8 로 바꾸면 없는 제트블랙·32GB 는 전체로 초기화', pruned);
const kept = pruneStockFilter(live, { model: '6S', color: 'SV', capacity: '64GB' });
check(kept.model === '6S' && kept.color === 'SV' && kept.capacity === '64GB', '존재하는 조합은 그대로 유지', kept);
const capPruned = pruneStockFilter(live, { model: '7', color: 'RD', capacity: '512GB' });
check(capPruned.color === 'RD' && capPruned.capacity === '', '아이폰 7 에 없는 512GB 는 용량만 전체로', capPruned);
const badModel = pruneStockFilter(live, { model: '99', color: 'SV', capacity: '64GB' });
check(badModel.model === '' && badModel.color === 'SV', '없는 기종은 전체로, 남은 색상은 유지', badModel);

/* ---------- 3. AND 필터 ---------- */
const skus = (list) => list.map((p) => p.sku);
check(filterStockProducts(live, { model: '7' }).length === 18, '기종 7 = 18개', filterStockProducts(live, { model: '7' }).length);
check(skus(filterStockProducts(live, { model: '7', color: 'JB' })).join(',') === 'IP-7-128-JB,IP-7-256-JB,IP-7-32-JB',
  '기종 7 + 제트블랙 = 3개', skus(filterStockProducts(live, { model: '7', color: 'JB' })));
check(skus(filterStockProducts(live, { model: '7', color: 'SV', capacity: '256GB' })).join(',') === 'IP-7-256-SV',
  '기종 7 + 실버 + 256GB = 1개');
check(filterStockProducts(live, { model: '6S', capacity: '64GB' }).length === 4, '기종 6S + 64GB = 색상 4개');
check(filterStockProducts(live, {}).length === 85, '조건 없음 = 85개 전체');

const inStockRows = live.filter((p) => p.stock > 0).map((p) => p.sku).sort().join(',');
const gotInStock = skus(filterStockProducts(live, { inStock: true })).sort().join(',');
check(gotInStock === inStockRows && gotInStock.split(',').length === 57, '재고 있음만 = 57개(재고 1 이상)', gotInStock.split(',').length);
check(filterStockProducts(live, { model: 'SE', inStock: true }).length === 11, '기종 SE + 재고 있음만 = 11개');
check(filterStockProducts(live, { model: '7', inStock: true }).length === 11, '기종 7 + 재고 있음만 = 11개');
check(skus(filterStockProducts(live, { model: 'XS', capacity: '64GB', inStock: true })).sort().join(',') === 'IP-XS-64-GD,IP-XS-64-SG,IP-XS-64-SV',
  '기종 XS + 64GB + 재고 있음만 = 3개');
const liveCopy = JSON.stringify(live);
filterStockProducts(live, { model: '7', inStock: true });
check(JSON.stringify(live) === liveCopy, '필터는 원본 배열을 바꾸지 않는다');
check(filterStockProducts([{ sku: 'A', name: 'x', stock: 0 }, { sku: 'B', name: 'y', stock: -2 }, { sku: 'C', name: 'z' }], { inStock: true }).length === 0,
  '재고 0·음수·없음은 재고 있음만에서 빠진다');

/* ---------- 4. 예외 상품(이름만 / 규칙 밖 SKU / 기타) ---------- */
const odd = [
  { sku: 'X-1', name: '아이폰 12 미니 128GB 블루', stock: 2 },          // SKU 규칙 밖 → 이름에서 읽음
  { sku: 'IP-7-32-MB', name: '아이폰 7 블랙 32GB', stock: 1 },          // SKU 색상(MB) 우선
  { sku: '', name: '아이폰 6S 64GB 스페이스 그레이', stock: 0 },          // 예전 이름 순서(기종 용량 색상)
  { sku: 'AN-001', name: '내가 지은 이름', stock: 5 }                    // 분류 불가 → 기타
];
const p0 = stockFilterParts(odd[0]);
check(p0.model === '12' && p0.colorCode === 'BL' && p0.capacity === '128GB', '이름만: 12 미니 128GB 블루 → 기종 12', p0);
check(modelLabelOf('8PLUS') === '아이폰 8 PLUS' && modelLabelOf('12MINI') === '아이폰 12 MINI', '모르는 기종 표시 이름', [modelLabelOf('8PLUS'), modelLabelOf('12MINI')]);
const p1 = stockFilterParts(odd[1]);
check(p1.colorCode === 'MB' && p1.model === '7' && p1.capacity === '32GB', 'SKU 색상 코드 우선(이름의 블랙보다)', p1);
const p2 = stockFilterParts({ sku: '', name: formatProductName('아이폰 6S 64GB 스페이스 그레이') });
check(p2.model === '6S' && p2.colorCode === 'SG' && p2.capacity === '64GB', '예전 이름/새 이름 모두 읽는다', p2);
const p3 = stockFilterParts(odd[3]);
check(p3.model === '' && p3.colorCode === '' && p3.capacity === '', '분류 불가 상품은 빈 값');
const oddOpts = stockFilterOptions(odd, {});
check(oddOpts.models.some((o) => o.value === FILTER_ETC && o.label === '기타'), '기타 기종 옵션 존재', oddOpts.models);
check(skus(filterStockProducts(odd, { model: FILTER_ETC })).join(',') === 'AN-001', '기타 기종 = AN-001');
check(skus(filterStockProducts(odd, { model: FILTER_ETC, capacity: FILTER_ETC, color: FILTER_ETC })).join(',') === 'AN-001',
  '기타 + 기타 용량 + 기타 색상 = AN-001');
check(skus(filterStockProducts(odd, { model: '12' })).join(',') === 'X-1', '기종 12 필터 = X-1');
/* SKU 가 비어 이름으로만 읽은 상품도 기종·색상·용량 필터에 그대로 걸린다 */
const onlyName = filterStockProducts(odd, { model: '6S', color: 'SG', capacity: '64GB' });
check(onlyName.length === 1 && onlyName[0] === odd[2], 'SKU 가 비어도 이름에서 읽은 기종·색상·용량으로 걸린다', onlyName);
check(filterStockProducts(odd, { model: '12', color: 'BL', capacity: '128GB' }).length === 1,
  '이름에서 읽은 기종 12·블루·128GB 로도 걸린다');
check(isStockFilterActive({ model: '', color: '', capacity: '', inStock: false }) === false, '조건 없음 → 비활성');
check(isStockFilterActive({ inStock: true }) === true, '재고 있음만 → 활성');

/* ---------- 5. 화면 배선 · 스타일 · 캐시 버전 ---------- */
const app = fs.readFileSync(new URL('../assets/app.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');

for (const id of ['stockFilterModel', 'stockFilterColor', 'stockFilterCapacity', 'stockFilterInStock', 'btnStockFilterReset', 'stockFilterCount']) {
  check(html.includes('id="' + id + '"'), 'index.html 필터 요소 #' + id);
}
check(html.indexOf('id="stockFilterBar"') < html.indexOf('id="stockSearch"'), '필터 줄이 검색·도구줄 위에 있다');
check((html.match(/<option value="">전체 기종<\/option>/g) || []).length === 1 &&
  (html.match(/<option value="">전체 색상<\/option>/g) || []).length === 1 &&
  (html.match(/<option value="">전체 용량<\/option>/g) || []).length === 1, '드롭다운에 전체 옵션');
check(html.includes('재고 있음만'), '재고 있음만 체크박스 라벨');

check(app.includes('stockFilterOptions, pruneStockFilter, filterStockProducts, isStockFilterActive'), 'app.js 가 필터 헬퍼를 가져온다');
check(app.includes("$('#stockFilterModel').addEventListener('change'"), '기종 선택 change 배선');
check(app.includes("$('#stockFilterColor').addEventListener('change'"), '색상 선택 change 배선');
check(app.includes("$('#stockFilterCapacity').addEventListener('change'"), '용량 선택 change 배선');
check(app.includes("$('#stockFilterInStock').addEventListener('change'"), '재고 있음만 change 배선');
check(app.includes("$('#btnStockFilterReset').addEventListener('click', resetStockFilters)"), '초기화 버튼 배선');
check(/function resetStockFilters\(\)[\s\S]*?ST\.stockFilter = \{ model: '', color: '', capacity: '', inStock: false \};[\s\S]*?ST\.stockSearch = '';/.test(app),
  '초기화는 기종·색상·용량·재고 있음만 + 검색어를 모두 지운다');
check(app.includes('ST.stockFilter = pruneStockFilter(ST.products, ST.stockFilter);'), 'renderStock 이 매번 연동 상태를 정리한다');
check(app.includes('const base = filterStockProducts(ST.products, f);'), 'renderStock 이 필터 결과로 목록을 만든다');
check(/let rows = base\.filter\(\(p\) => \{[\s\S]*?aliasesOf\(p\.sku\)/.test(app), '검색어(별칭 포함)는 필터 결과 안에서 AND 로 걸린다');
check(app.includes('function syncStockFilterUi(shownCount)'), '표시 개수·옵션 동기화 함수');
check(app.includes("'개 표시 / 전체 '"), '필터 시 표시 개수 안내');
/* 라벨: 지금 보이는 목록 전체 */
const labelAll = app.slice(app.indexOf("$('#btnLabelAll').addEventListener"), app.indexOf("$('#btnLabelSelected').addEventListener"));
check(labelAll.includes('const list = (ST.stockRows || []).slice();') && !labelAll.includes('ST.products.slice()'),
  '전체 상품 라벨은 지금 화면에 보이는 목록(ST.stockRows)으로 연다');
check(app.includes("ST.stockFilter = { model: '', color: '', capacity: '', inStock: false };\n    ST.stockSort = 'stock';") ||
  /btnStockUnlinked[\s\S]{0,400}ST\.stockFilter = \{ model: '', color: '', capacity: '', inStock: false \}/.test(app),
  '이번에 고칠 곳 보기는 새 필터도 초기화한다');

check(css.includes('.stock-filterbar {') && css.includes('.sf-fields {') && css.includes('.sf-select {'), '필터 줄 스타일 존재');
const mobile520 = css.slice(css.indexOf('@media (max-width: 520px)'));
check(mobile520.includes('.stock-filterbar') && mobile520.includes('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)'),
  '모바일 520px 이하: 필터 2열 그리드');
check(mobile520.includes('.sf-select, #stockFilterColor.sf-select, #stockFilterCapacity.sf-select { width: 100%;'),
  '모바일에서 셀렉트가 칸 너비에 맞춰진다(가로 넘침 방지)');

const cssV = (html.match(/styles\.css\?v=([0-9a-z]+)/) || [])[1] || '';
const jsV = (html.match(/app\.js\?v=([0-9a-z]+)/) || [])[1] || '';
check(cssV === '20261223a' && jsV === '20261223b', 'index.html 캐시 버전 20261223a/20261223b 일치', [cssV, jsV]);
check(app.includes("stockname.js?v=20261218d"), 'app.js 의 stockname.js 캐시 버전 20261218d');

console.log('\n' + (failed ? failed + ' FAIL' : 'ALL PASS'));
process.exit(failed ? 1 : 0);
