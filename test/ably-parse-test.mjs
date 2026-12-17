/* 에이블리 주문 붙여넣기 파서 검증 (DB 없이)
   - 2026-12-17 사용자가 준 실제 에이블리 복사 예시 그대로
   - 라벨과 값이 공백 없이 붙어 나오는 복사본(text) 변형들
   - 기종(5S/6/6S/SE/7/8/XS) 구분, 색상(매트블랙·제트블랙 포함)·용량(16~512)
   - 수량 2, 옵션 순서/공백 변형, 050 안심번호, 숫자만 온 번호
   - 배송 메모 '-' → 빈칸, 없음/문구는 유지
   - 잘못된 텍스트 오류 처리
   - 운영 재고 85개 픽스처(test/fixtures/products-20261216.json)로 SKU 자동 매칭 */

const {
  parseAblyOrderText, parseAblyOrder, parseAblyOption, matchAblyProduct,
  normalizeAblyMemo, detectAblyColor, ablyStorageNumber, ablyProductSpec,
  ABLY_STORE_ID, ABLY_SOURCE_MODE
} = await import('../assets/lib/ably.js');

const { readFileSync } = await import('node:fs');
const PRODUCTS = JSON.parse(readFileSync(new URL('./fixtures/products-20261216.json', import.meta.url), 'utf8'));

let failed = 0;
let passed = 0;
function check(cond, label, extra) {
  if (cond) passed += 1;
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

/* ---------- 0. 실제 예시 원문 ---------- */

const REAL_TEXT = `상품주문정보 조회 [685124133]
주문상세정보
상품명 [당일출고] 아이폰XS 최상급 공기계 세컨폰 배터리성능 100%
주문상태상품 준비중주문접수일2026-12-17 14:07
결제일2026-12-17 14:07
주문자명 mayynight주문자 연락처010-7237-7754
아이디mayynight@naver.com개인통관고유부호
통관 일회용 인증번호-
수량1결제 금액419,641원
옵션정보실버/256G

결제상세정보
결제수단 에이블리페이(계좌결제)
상품 판매가449,000원 회원 할인0원 쿠폰 할인29,359원
상품 결제 금액419,641원
배송정보
예상출고일2026-12-17~2026-12-17
상품준비시작일2026-12-17 14:14

배송지정보
수취인명강서율수취인 연락처010-7237-7754
배송지 주소경기 부천시 원미구 신흥로 22 스카이파크 605호
배송 메모현관 앞, 공동현관번호 없음`;

/* ---------- 1. 실제 예시 파싱 ---------- */

{
  const p = parseAblyOrderText(REAL_TEXT);
  check(p.ok === true, '실제 예시: ok', p);
  check(p.orderNo === '685124133', '주문번호 685124133', p.orderNo);
  check(p.productName === '[당일출고] 아이폰XS 최상급 공기계 세컨폰 배터리성능 100%', '상품명 통째로 보존', p.productName);
  check(p.optionRaw === '실버/256G', '옵션정보 실버/256G', p.optionRaw);
  check(p.qty === 1, '수량 1 (수량1결제 금액)', p.qty);
  check(p.model === 'XS', '기종 XS (아이폰XS 붙은 표기)', p.model);
  check(p.storage === 256, '용량 256', p.storage);
  check(p.color === 'SV' && p.colorLabel === '실버', '색상 실버(SV)', { c: p.color, l: p.colorLabel });
  check(p.recipient === '강서율', '수취인명 강서율', p.recipient);
  check(p.recipientPhone === '010-7237-7754', '수취인 연락처 010-7237-7754', p.recipientPhone);
  check(p.address === '경기 부천시 원미구 신흥로 22 스카이파크 605호', '배송지 주소', p.address);
  check(p.memo === '현관 앞, 공동현관번호 없음', '배송 메모 문구 그대로', p.memo);
  check(Array.isArray(p.warnings) && p.warnings.length === 0, '실제 예시는 경고 없음', p.warnings);
}

{
  const p = parseAblyOrder(REAL_TEXT, PRODUCTS);
  check(p.ok === true, '실제 예시 + 재고 85개: ok', p.error);
  check(p.sku === 'IP-XS-256-SV', '자동 매칭 SKU = IP-XS-256-SV (아이폰 XS 실버 256GB)', p.sku);
  check(p.matchType === 'exact', '매칭 신뢰도 exact', p.matchType);
  check(p.warnings.length === 0, '매칭 경고 없음', p.warnings);
  const prod = PRODUCTS.find((x) => x.sku === p.sku);
  check(prod && /XS/.test(prod.name) && /256/.test(prod.name) && /실버/.test(prod.name), '매칭된 상품 이름이 아이폰 XS 실버 256GB', prod);
}

/* ---------- 2. 수량·옵션 변형 ---------- */

{
  const t = REAL_TEXT.replace('수량1결제 금액419,641원', '수량2결제 금액839,282원');
  const p = parseAblyOrder(t, PRODUCTS);
  check(p.qty === 2, '수량 2', p.qty);
  check(p.sku === 'IP-XS-256-SV', '수량 2도 같은 SKU', p.sku);
}

const optionCases = [
  ['실버/256G', 'SV', 256],
  ['256G/실버', 'SV', 256],
  ['실버 / 256G', 'SV', 256],
  ['  실버  /  256GB ', 'SV', 256],
  ['색상: 실버 / 용량: 256G', 'SV', 256],
  ['색상 실버, 용량 256GB', 'SV', 256],
  ['스그/64G', 'SG', 64],
  ['스페이스 그레이/128G', 'SG', 128],
  ['로즈골드/32G', 'RG', 32],
  ['로즈 골드 / 64GB', 'RG', 64],
  ['골드/16G', 'GD', 16],
  ['레드/128G', 'RD', 128],
  ['매트블랙/128G', 'MB', 128],
  ['제트블랙/256G', 'JB', 256],
  ['블랙/64G', 'BK', 64],
  ['용량:512G 색상:실버', 'SV', 512]
];
for (const [opt, code, storage] of optionCases) {
  const o = parseAblyOption(opt);
  check(o.color === code && o.storage === storage, '옵션 "' + opt + '" → ' + code + ' / ' + storage + 'G', o);
}

check(normalizeAblyMemo('-') === '', "배송 메모 '-' 단독은 빈칸");
check(normalizeAblyMemo(' - ') === '', "배송 메모 ' - ' 공백 포함도 빈칸");
check(normalizeAblyMemo('없음') === '없음', "'없음'은 문구이므로 그대로");
check(normalizeAblyMemo('문 앞에 놓아주세요') === '문 앞에 놓아주세요', '일반 문구 유지');
check(normalizeAblyMemo('') === '', '빈 메모는 빈칸');

/* ---------- 3. 메모 변형 (라벨 붙은 텍스트 전체) ---------- */

{
  const t1 = REAL_TEXT.replace('배송 메모현관 앞, 공동현관번호 없음', '배송 메모-');
  check(parseAblyOrderText(t1).memo === '', "배송 메모 '-' → 빈칸", parseAblyOrderText(t1).memo);
  const t2 = REAL_TEXT.replace('배송 메모현관 앞, 공동현관번호 없음', '배송 메모없음');
  check(parseAblyOrderText(t2).memo === '없음', "배송 메모 '없음' → 그대로", parseAblyOrderText(t2).memo);
  const t3 = REAL_TEXT.replace('\n배송 메모현관 앞, 공동현관번호 없음', '');
  check(parseAblyOrderText(t3).memo === '', '배송 메모 줄이 없으면 빈칸', parseAblyOrderText(t3).memo);
  const t4 = REAL_TEXT.replace('배송 메모현관 앞, 공동현관번호 없음', '배송 메모문 앞에 놓고 문자 주세요 010-1111-2222');
  check(parseAblyOrderText(t4).memo === '문 앞에 놓고 문자 주세요 010-1111-2222', '배송 메모 안의 전화번호·문구 그대로', parseAblyOrderText(t4).memo);
}

/* ---------- 4. 기종 구분: 6 과 6S, XS 와 X, SE, 7, 8, 5S ---------- */

function orderWithName(name, opt) {
  return `상품주문정보 조회 [900000001]
주문상세정보
상품명 ${name}
수량1결제 금액100,000원
옵션정보${opt}
배송지정보
수취인명홍길동수취인 연락처010-1111-2222
배송지 주소서울시 강남구 테헤란로 1
배송 메모-`;
}

const modelCases = [
  ['[당일출고] 아이폰 6S 공기계 64GB', '실버/64G', '6S', 'IP-6S-64-SV'],
  ['아이폰6 공기계 배터리성능 100%', '실버/64G', '6', 'IP-6-64-SV'],
  ['아이폰 6 플러스 32GB', '골드/32G', '6PLUS', null],
  ['아이폰 XS 맥스 64GB', '실버/64G', 'XSMAX', null],
  ['아이폰 XS 최상급 공기계', '실버/256G', 'XS', 'IP-XS-256-SV'],
  ['아이폰 X 공기계 64GB', '실버/64G', 'X', null],
  ['아이폰 SE 공기계', '실버/16G', 'SE', 'IP-SE-16-SV'],
  ['아이폰 7 공기계', '매트블랙/128G', '7', 'IP-7-128-MB'],
  ['아이폰 7 공기계', '제트블랙/128G', '7', 'IP-7-128-JB'],
  ['아이폰 8 공기계', '레드/256G', '8', 'IP-8-256-RD'],
  ['아이폰 5S 공기계', '스그/16G', '5S', 'IP-5S-16-SG'],
  ['아이폰6S 공기계', '스그/32G', '6S', 'IP-6S-32-SG'],
  ['아이폰 6S 실버 128GB 공기계', '실버/128G', '6S', 'IP-6S-128-SV'],
  ['아이폰 6 스페이스 그레이 128GB', '스페이스 그레이/128G', '6', null]
];
for (const [name, opt, model, sku] of modelCases) {
  const p = parseAblyOrder(orderWithName(name, opt), PRODUCTS);
  check(p.model === model, '기종 "' + name + '" → ' + model, p.model);
  if (sku) check(p.sku === sku && p.matchType === 'exact', '  매칭 ' + sku, { sku: p.sku, t: p.matchType, w: p.warnings });
  else check(p.matchType === 'none' || p.matchType === 'partial', '  재고 없는 기종/용량은 자동 확정하지 않음', { sku: p.sku, t: p.matchType });
}

/* 6S 와 6 이 서로 섞이지 않는다 */
{
  const a = parseAblyOrderText(orderWithName('아이폰 6S 실버', '실버/64G'));
  const b = parseAblyOrderText(orderWithName('아이폰 6 실버', '실버/64G'));
  check(a.model === '6S' && b.model === '6', '6S 와 6 구분', { a: a.model, b: b.model });
  const c = parseAblyOrderText(orderWithName('아이폰 XS 실버', '실버/64G'));
  const d = parseAblyOrderText(orderWithName('아이폰 X 실버', '실버/64G'));
  check(c.model === 'XS' && d.model === 'X', 'XS 와 X 구분', { c: c.model, d: d.model });
  const e = parseAblyOrderText(orderWithName('아이폰 XS MAX 실버', '실버/64G'));
  check(e.model === 'XSMAX', 'XS MAX 구분', e.model);
}

/* ---------- 5. 연락처 변형 (050 안심번호, 숫자만) ---------- */

const phoneCases = [
  ['010-7237-7754', '010-7237-7754'],
  ['01072377754', '010-7237-7754'],
  ['0505-1234-5678', '0505-1234-5678'],
  ['050512345678', '0505-1234-5678'],
  ['050-1234-5678', '050-1234-5678'],
  ['05012345678', '050-1234-5678'],
  ['02-1234-5678', '02-1234-5678'],
  ['010 1234 5678', '010-1234-5678']
];
for (const [raw, want] of phoneCases) {
  const t = REAL_TEXT.replace('수취인 연락처010-7237-7754', '수취인 연락처' + raw);
  const p = parseAblyOrderText(t);
  check(p.recipientPhone === want, '연락처 "' + raw + '" → ' + want, p.recipientPhone);
}

/* ---------- 6. 줄바꿈 없이 한 줄로 붙은 복사본도 읽는다 ---------- */

{
  const oneLine = REAL_TEXT.replace(/\n+/g, ' ');
  const p = parseAblyOrder(oneLine, PRODUCTS);
  check(p.ok === true, '한 줄로 합쳐진 텍스트도 ok', p.error);
  check(p.orderNo === '685124133', '한 줄: 주문번호', p.orderNo);
  check(p.recipient === '강서율', '한 줄: 수취인', p.recipient);
  check(p.recipientPhone === '010-7237-7754', '한 줄: 연락처', p.recipientPhone);
  check(p.address === '경기 부천시 원미구 신흥로 22 스카이파크 605호', '한 줄: 주소', p.address);
  check(p.memo === '현관 앞, 공동현관번호 없음', '한 줄: 메모', p.memo);
  check(p.qty === 1 && p.storage === 256 && p.color === 'SV', '한 줄: 수량·옵션', { q: p.qty, s: p.storage, c: p.color });
  check(p.sku === 'IP-XS-256-SV', '한 줄: SKU 매칭', p.sku);
}

/* ---------- 7. 옵션에 없는 색상 → partial + 경고, 사용자가 바꿀 수 있게 ---------- */

{
  const t = REAL_TEXT.replace('옵션정보실버/256G', '옵션정보블랙/256G');
  const p = parseAblyOrder(t, PRODUCTS);
  check(p.ok === true, '옵션 블랙/256G: 파싱은 ok', p.error);
  check(p.color === 'BK', '색상 BK 로 읽음', p.color);
  check(p.matchType === 'partial', '정확 매칭 없어 partial', p.matchType);
  check(/^IP-XS-256-/.test(p.sku), '같은 기종·용량 중 하나를 후보로 고름', p.sku);
  check(p.warnings.some((w) => w.indexOf('정확히 맞는') !== -1), '확인 필요 경고', p.warnings);
  check(p.candidates.slice(0, 3).join(',') === 'IP-XS-256-GD,IP-XS-256-SG,IP-XS-256-SV',
    '후보 앞에 XS 256GB 3개(골드/스그/실버)가 온다', p.candidates);
}

{
  /* 옵션이 아예 없고 상품명에 용량·색상이 적힌 경우 */
  const t = orderWithName('아이폰 XS 실버 256GB 공기계', '');
  const p = parseAblyOrder(t, PRODUCTS);
  check(p.storage === 256 && p.color === 'SV', '옵션 없이 상품명에서 용량·색상 추출', { s: p.storage, c: p.color });
  check(p.sku === 'IP-XS-256-SV' && p.matchType === 'exact', '옵션 없어도 SKU 매칭', { sku: p.sku, t: p.matchType });
}

{
  /* 재고 목록이 비어 있으면 매칭 없이 파싱만 */
  const p = parseAblyOrder(REAL_TEXT, []);
  check(p.ok === true && p.sku === '' && p.matchType === 'none', '재고 목록 없으면 파싱만 하고 매칭 없음', { ok: p.ok, sku: p.sku });
}

/* ---------- 8. 잘못된 텍스트 오류 처리 ---------- */

{
  const e1 = parseAblyOrder('', PRODUCTS);
  check(e1.ok === false && e1.error === 'empty', '빈 텍스트 → empty', e1.error);
  const e2 = parseAblyOrder('   \n  ', PRODUCTS);
  check(e2.ok === false && e2.error === 'empty', '공백만 → empty', e2.error);
  const e3 = parseAblyOrder('안녕하세요 오늘 날씨 좋네요', PRODUCTS);
  check(e3.ok === false && e3.error === 'not_ably_order', '에이블리 주문서가 아닌 글 → not_ably_order', e3.error);
  const e4 = parseAblyOrder('상품주문정보 조회 [685124133]\n주문상세정보\n상품명 아이폰 XS', PRODUCTS);
  check(e4.ok === false && e4.error === 'recipient_missing', '수취인명이 없으면 recipient_missing', e4.error);
  const e5 = parseAblyOrder('배송지정보\n수취인명강서율수취인 연락처010-7237-7754\n배송지 주소경기 부천시', PRODUCTS);
  check(e5.ok === false && e5.error === 'order_no_missing', '주문번호가 없으면 order_no_missing', e5.error);
  const e6 = parseAblyOrder(null, PRODUCTS);
  check(e6.ok === false && e6.error === 'empty', 'null → empty', e6.error);
}

/* ---------- 9. 상수·보조 함수 ---------- */

check(ABLY_STORE_ID === 'ABLY_MANUAL', "store_id = 'ABLY_MANUAL' (channel.js 가 에이블리 핑크 배지로 판정)");
check(ABLY_SOURCE_MODE === 'MANUAL', "source_mode = 'MANUAL'");
check(detectAblyColor('제트블랙') && detectAblyColor('제트블랙').code === 'JB', '제트블랙은 블랙(BK)보다 먼저 JB 로');
check(detectAblyColor('매트 블랙') && detectAblyColor('매트 블랙').code === 'MB', '매트 블랙 → MB');
check(ablyStorageNumber('256G') === 256, "ablyStorageNumber('256G') = 256");
check(ablyStorageNumber('용량 128') === 128, "ablyStorageNumber('용량 128') = 128");
check(ablyStorageNumber('배터리성능 100%') === null, "ablyStorageNumber('배터리성능 100%') = null");
const spec = ablyProductSpec({ sku: 'IP-XS-256-SV', name: '아이폰 XS 실버 256GB', stock: 14 });
check(spec && spec.model === 'XS' && spec.storage === 256 && spec.color === 'SV', 'ablyProductSpec: IP-XS-256-SV', spec);
const specMB = ablyProductSpec({ sku: 'IP-7-128-MB', name: '아이폰 7 매트블랙 128GB', stock: 0 });
check(specMB && specMB.model === '7' && specMB.storage === 128 && specMB.color === 'MB', 'ablyProductSpec: IP-7-128-MB', specMB);

/* 매칭 함수 직접: 모르는 기종이면 none */
const none = matchAblyProduct({ model: 'XR', storage: 64, color: 'SV' }, PRODUCTS);
check(none.sku === '' && none.matchType === 'none' && none.warnings.length > 0, '모르는 기종(XR)은 none + 안내', none);

console.log('\n' + passed + ' PASS / ' + failed + ' FAIL' + (failed ? '  (FAILED)' : '  ALL PASS'));
process.exit(failed ? 1 : 0);
