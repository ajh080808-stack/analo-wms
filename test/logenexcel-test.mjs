/* 로젠택배 일괄등록 엑셀 검증 (DB 없이 순수 함수)
   핵심: 송장번호가 있는 주문이 섞여 있어도 송장 없는(송장 대기) 주문만 정확히 뽑는다.
   환경변수 LOGEN_TEST_XLSX 를 주면 실제 .xlsx 파일로 저장한다(openpyxl 검증용). */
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
if (!globalThis.localStorage) {
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k)
  };
}

const {
  LOGEN_SHEET_NAME, LOGEN_FARE, LOGEN_FARE_CODE,
  isLogenTarget, logenTargets, buildLogenRows, buildLogenAoa, buildLogenWorkbook, logenFileName,
  formatLogenPhone, pruneLogenSelection
} = await import('../assets/lib/logenexcel.js');

let failures = 0;
function assert(cond, label) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label);
  if (!cond) failures += 1;
}

const products = [
  { sku: 'IP-6S-64-SG', name: '아이폰 6S 스페이스 그레이 64GB', stock: 5 },
  { sku: 'IP-SE-32-SV', name: '아이폰 SE 실버 32GB', stock: 3 },
  { sku: 'IP-XS-256-GD', name: '아이폰 XS 골드 256GB', stock: 0 }
];

/* 송장 있는 주문 + 없는 주문이 섞인 목록 */
const shipments = [
  /* 송장 등록된 주문(숫자 8~14자리) → 절대 내보내면 안 된다 */
  {
    shipment_id: 101, tracking_no: '45824705894', status: 'pending', awaiting_tracking: false,
    recipient: '이승은', recipient_address: '서울 강남구 A로 1', recipient_phone: '010-0001-0001',
    shipping_memo: '송장있음 메모', created_at: '2026-12-17T01:00:00Z'
  },
  /* awaiting_tracking 이 잘못 true 여도 송장번호가 있으면 제외(이중 안전장치) */
  {
    shipment_id: 102, tracking_no: '45824705905', status: 'pending', awaiting_tracking: true,
    recipient: '신다애', recipient_address: '서울 강남구 B로 2', recipient_phone: '010-0001-0002',
    shipping_memo: '', created_at: '2026-12-17T01:05:00Z'
  },
  /* 출고 완료된 미등록 행(이상 데이터)도 제외 */
  {
    shipment_id: 103, tracking_no: null, status: 'completed', awaiting_tracking: true,
    recipient: '완료건', recipient_address: '서울 강남구 C로 3', recipient_phone: '010-0001-0003',
    shipping_memo: '', created_at: '2026-12-17T01:10:00Z'
  },
  /* 송장 대기 1: 품목 2개(한 품목은 수량 2) → 한 행, ' # ' 연결 */
  {
    shipment_id: 201, tracking_no: null, status: 'pending', awaiting_tracking: true,
    recipient: '홍길동', recipient_address: '경기도 고양시 일산동구 고봉로 32-9 831호', recipient_phone: '010-1111-2222',
    shipping_memo: '문 앞에 놓아주세요', created_at: '2026-12-17T02:00:00Z'
  },
  /* 송장 대기 2: 다른 주문 → 반드시 별도 행 */
  {
    shipment_id: 202, tracking_no: '', status: 'pending', awaiting_tracking: true,
    recipient: '김철수', recipient_address: '서울 마포구 월드컵로 1 2층', recipient_phone: '010-3333-4444',
    shipping_memo: '', created_at: '2026-12-17T02:05:00Z'
  },
  /* 송장 대기 3: 공백만 있는 빈 송장 문자열 */
  {
    shipment_id: 203, tracking_no: '   ', status: 'pending', awaiting_tracking: true,
    recipient: '박영희', recipient_address: '부산 해운대구 D로 4', recipient_phone: '010-5555-6666',
    shipping_memo: '경비실', created_at: '2026-12-17T02:10:00Z'
  }
];

const items = [
  /* 송장 있는 주문의 품목(섞여 있어도 나오면 안 된다) */
  { id: 1, shipment_id: 101, order_id: 'O-101', order_item_id: 'P-101', sku: 'IP-XS-256-GD', raw_item_name: '아이폰XS', clean_item_name: '아이폰XS', required_qty: 1, is_canceled: false },
  { id: 2, shipment_id: 102, order_id: 'O-102', order_item_id: 'P-102', sku: 'IP-XS-256-GD', raw_item_name: '아이폰XS', clean_item_name: '아이폰XS', required_qty: 1, is_canceled: false },
  { id: 3, shipment_id: 103, order_id: 'O-103', order_item_id: 'P-103', sku: 'IP-XS-256-GD', raw_item_name: '아이폰XS', clean_item_name: '아이폰XS', required_qty: 1, is_canceled: false },
  /* 201: 같은 주문 품목 2줄 */
  { id: 4, shipment_id: 201, order_id: 'O-201', order_item_id: 'P-201-1', sku: 'IP-6S-64-SG', raw_item_name: '아이폰 6S / 색상: 스페이스 그레이', clean_item_name: '아이폰 6S', required_qty: 2, is_canceled: false },
  { id: 5, shipment_id: 201, order_id: 'O-201', order_item_id: 'P-201-2', sku: 'IP-SE-32-SV', raw_item_name: '아이폰 SE', clean_item_name: '아이폰 SE', required_qty: 1, is_canceled: false },
  /* 202: 품목 1개 */
  { id: 6, shipment_id: 202, order_id: 'O-202', order_item_id: 'P-202', sku: 'IP-XS-256-GD', raw_item_name: '아이폰 XS', clean_item_name: '아이폰 XS', required_qty: 1, is_canceled: false },
  /* 203: 취소된 품목은 빼고 */
  { id: 7, shipment_id: 203, order_id: 'O-203', order_item_id: 'P-203-1', sku: 'IP-SE-32-SV', raw_item_name: '아이폰 SE', clean_item_name: '아이폰 SE', required_qty: 1, is_canceled: true },
  { id: 8, shipment_id: 203, order_id: 'O-203', order_item_id: 'P-203-2', sku: 'IP-SE-32-SV', raw_item_name: '아이폰 SE', clean_item_name: '아이폰 SE', required_qty: 1, is_canceled: false }
];

/* 1. 대상 판정: 송장 있는 주문은 단 1건도 대상이 아니다 */
const targets = logenTargets(shipments);
const targetIds = targets.map((s) => s.shipment_id);
assert(targetIds.join(',') === '201,202,203', '송장 대기 3건만 대상 (실제: ' + targetIds.join(',') + ')');
assert(!targetIds.includes(101) && !targetIds.includes(102) && !targetIds.includes(103), '송장번호 있음·완료 건 제외');
assert(isLogenTarget({ tracking_no: '45824705894', status: 'pending', awaiting_tracking: true }) === false, 'awaiting_tracking=true 여도 송장번호 있으면 제외');
assert(isLogenTarget({ tracking_no: null, status: 'completed', awaiting_tracking: true }) === false, '완료 건 제외');
assert(isLogenTarget({ tracking_no: '', status: 'pending', awaiting_tracking: true }) === true, '송장번호 빈 문자열은 대상');
/* 2026-12-17: '포장 대기로 넘기기(송장 출력 완료)'로 awaiting_tracking=false 가 된 주문은 송장번호가 비어 있어도 제외된다.
   에이블리 수동 주문이 로젠에 두 번 등록되는 것을 막는 핵심 규칙. */
assert(isLogenTarget({ shipment_id: 71, store_id: 'ABLY_MANUAL', tracking_no: null, awaiting_tracking: false, status: 'pending' }) === false,
  '포장 대기로 넘긴 에이블리 주문은 송장번호가 없어도 제외');
assert(isLogenTarget({ shipment_id: 71, store_id: 'ABLY_MANUAL', tracking_no: null, awaiting_tracking: true, status: 'pending' }) === true,
  '포장 대기로 넘기기 전 에이블리 수동 주문은 대상');
assert(isLogenTarget({ shipment_id: 72, store_id: 'NAVER_MAIN', tracking_no: null, awaiting_tracking: false, status: 'pending' }) === false,
  '송장 출력 완료로 표시된 주문은 채널과 상관없이 제외');
assert(isLogenTarget({ shipment_id: 73, tracking_no: null, status: 'pending' }) === true,
  'awaiting_tracking 값이 없는 옛 행은 송장번호 없으면 대상(기존 동작 유지)');

/* 2. 행 만들기: 3건(주문) → 3행. 201의 품목 2개는 한 행으로 묶임 */
const rows = buildLogenRows(shipments, items, products);
assert(rows.length === 3, '송장 대기 3행 (실제 ' + rows.length + ')');
assert(rows.every((r) => r.shipment_id !== 101 && r.shipment_id !== 102 && r.shipment_id !== 103), '송장 있는 주문 행 없음');
const r201 = rows.find((r) => r.shipment_id === 201);
const r202 = rows.find((r) => r.shipment_id === 202);
const r203 = rows.find((r) => r.shipment_id === 203);
assert(r201.recipient === '홍길동' && r201.recipient_address === '경기도 고양시 일산동구 고봉로 32-9 831호', '201 수하인·주소');
assert(r201.recipient_phone === '010-1111-2222' && r201.shipping_memo === '문 앞에 놓아주세요', '201 핸드폰·메모');
assert(r201.item_text === '아이폰 6S 스페이스 그레이 64GB × 2 # 아이폰 SE 실버 32GB', '201 품목명(재고 이름)·# 연결·수량 표기 (실제: ' + r201.item_text + ')');
assert(r202.item_text === '아이폰 XS 골드 256GB', '202 품목명');
assert(r202.recipient_address === '서울 마포구 월드컵로 1 2층' && r202.shipping_memo === '', '202 주소·빈 메모');
assert(r203.item_text === '아이폰 SE 실버 32GB', '203 취소 품목 제외');
assert(r201.missing_address === false && r202.missing_phone === false, '누락 표시 없음');
assert(!r201.order_id.includes('O-202') && r201.order_id !== r202.order_id, '서로 다른 주문은 다른 행·다른 order_id');

/* 서로 다른 주문이 같은 shipment_id 안에 잘못 섞여 있어도 절대 한 행으로 합치지 않는다 */
const mixed = buildLogenRows(
  [{ shipment_id: 301, tracking_no: null, awaiting_tracking: true, status: 'pending', recipient: '합포장', recipient_address: '주소', recipient_phone: '010-9999-9999', shipping_memo: '' }],
  [
    { id: 11, shipment_id: 301, order_id: 'O-A', sku: 'IP-SE-32-SV', required_qty: 1, is_canceled: false },
    { id: 12, shipment_id: 301, order_id: 'O-B', sku: 'IP-XS-256-GD', required_qty: 1, is_canceled: false }
  ],
  products
);
assert(mixed.length === 2, '다른 order_id 2건은 별도 2행 (실제 ' + mixed.length + ')');
assert(mixed[0].order_id === 'O-A' && mixed[1].order_id === 'O-B', 'order_id 별로 분리');
assert(mixed[0].item_text === '아이폰 SE 실버 32GB' && mixed[1].item_text === '아이폰 XS 골드 256GB', '각 행에 자기 주문 품목만');

/* 2-1. 선택 뽑기(선택 건 로젠 엑셀): 체크한 송장만 정확히 뽑는다 */
const sel201 = buildLogenRows(shipments, items, products, new Set(['id:201']));
assert(sel201.length === 1 && sel201[0].recipient === '홍길동', '선택 201만 → 홍길동 1행 (실제 ' + sel201.map((r) => r.recipient).join(',') + ')');
const selArr = buildLogenRows(shipments, items, products, ['id:202', 'id:203']);
assert(selArr.length === 2 && selArr.map((r) => r.recipient).join(',') === '김철수,박영희', '선택 202·203(배열) → 그 두 송장만');
assert(buildLogenRows(shipments, items, products, new Set()).length === 0, '빈 선택(빈 Set) → 0행(전체로 되돌아가지 않음)');
assert(buildLogenRows(shipments, items, products, []).length === 0, '빈 선택(빈 배열) → 0행');
assert(buildLogenRows(shipments, items, products, new Set(['id:101', 'id:102', 'id:103'])).length === 0,
  '송장 있는 주문·완료 건 키만 선택 → 0행(절대 들어가지 않음)');
const selMix = buildLogenRows(shipments, items, products, new Set(['id:101', 'id:203']));
assert(selMix.length === 1 && selMix[0].shipment_id === 203, '비대상 키가 섞여도 대상 키만 뽑힌다');
const selAoa = buildLogenAoa(sel201);
assert(selAoa.length === 1 && selAoa[0].length === 11 && selAoa[0][7] === '010' && selAoa[0][6] === 2800 &&
  selAoa[0][8] === '아이폰 6S 스페이스 그레이 64GB × 2 # 아이폰 SE 실버 32GB', '선택 1행도 같은 11열 규격(운임 2800·010·품목명)');
/* 같은 송장에 주문이 2개면 그 송장을 선택했을 때 두 행이 함께 나온다 */
const mixedSel = buildLogenRows(
  [
    { shipment_id: 301, tracking_no: null, awaiting_tracking: true, status: 'pending', recipient: '합포장', recipient_address: '주소', recipient_phone: '010-9999-9999', shipping_memo: '' },
    { shipment_id: 302, tracking_no: null, awaiting_tracking: true, status: 'pending', recipient: '다른집', recipient_address: '주소2', recipient_phone: '010-8888-8888', shipping_memo: '' }
  ],
  [
    { id: 11, shipment_id: 301, order_id: 'O-A', sku: 'IP-SE-32-SV', required_qty: 1, is_canceled: false },
    { id: 12, shipment_id: 301, order_id: 'O-B', sku: 'IP-XS-256-GD', required_qty: 1, is_canceled: false },
    { id: 13, shipment_id: 302, order_id: 'O-C', sku: 'IP-XS-256-GD', required_qty: 1, is_canceled: false }
  ],
  products,
  new Set(['id:301'])
);
assert(mixedSel.length === 2 && mixedSel.every((r) => r.shipment_id === 301), '301 선택 시 301의 주문 2행만(302 제외)');

/* 2-2. 선택 정리(없어진 건 자동 정리): 아직 송장 대기인 키만 유지 */
const kept = pruneLogenSelection(shipments, ['id:201', 'id:202', 'id:101', 'id:999', 'tr:45824705894']);
assert(kept instanceof Set && kept.size === 2 && kept.has('id:201') && kept.has('id:202'),
  '선택 정리: 송장 대기 키만 유지 (실제 ' + Array.from(kept).join(',') + ')');
assert(!kept.has('id:101') && !kept.has('id:999'), '송장 붙은 키·없는 키 정리');
assert(pruneLogenSelection(shipments, new Set(['id:203'])).has('id:203'), 'Set 입력도 유지');
assert(pruneLogenSelection(shipments, []).size === 0, '빈 선택은 빈 Set');
const withIssued = shipments.concat([
  { shipment_id: 71, store_id: 'ABLY_MANUAL', tracking_no: null, awaiting_tracking: false, status: 'pending',
    recipient: '에이블리', recipient_address: '주소', recipient_phone: '010-0000-0000', shipping_memo: '' }
]);
const keptIssued = pruneLogenSelection(withIssued, ['id:71', 'id:201']);
assert(keptIssued.size === 1 && keptIssued.has('id:201'), 'awaiting_tracking=false(포장 대기로 넘김) 키도 정리');

/* 3. 11열 AOA: 예제 파일과 같은 구조 */
const aoa = buildLogenAoa(rows);
assert(aoa.length === 3 && aoa.every((r) => r.length === 11), '3행 × 11열');
assert(aoa[0][0] === '홍길동' && aoa[0][1] === null && aoa[0][2] === '경기도 고양시 일산동구 고봉로 32-9 831호', 'A 수하인명 · B 빈칸 · C 수하인주소');
assert(aoa[0][3] === null && aoa[0][4] === '010-1111-2222', 'D 빈칸 · E 핸드폰');
assert(aoa[0][5] === 1 && aoa[0][6] === LOGEN_FARE, 'F 택배수량 1 · G 택배운임 2800');
assert(aoa[0][7] === '010' && typeof aoa[0][7] === 'string', "H 운임구분은 문자열 '010'");
assert(aoa[0][8].indexOf(' # ') !== -1 && aoa[0][9] === null && aoa[0][10] === '문 앞에 놓아주세요', 'I 품목명 · J 빈칸 · K 배송메세지');
assert(rows[1].shipping_memo === '' && aoa[1][10] === '', '배송메세지 없으면 빈칸');

/* 3-1. 핸드폰번호 표기: 숫자만 와도 예제와 같은 하이픈 모양으로 E열에 넣는다 */
assert(formatLogenPhone('01012345678') === '010-1234-5678', '숫자만 11자리 → 010-1234-5678');
assert(formatLogenPhone('010-1234-5678') === '010-1234-5678', '이미 하이픈이 있으면 그대로');
assert(formatLogenPhone(' 010 1234 5678 ') === '010-1234-5678', '공백만 있는 번호도 하이픈으로');
assert(formatLogenPhone('050512345678') === '0505-1234-5678', '0505 안심번호 12자리 → 0505-1234-5678');
assert(formatLogenPhone('') === '' && formatLogenPhone(null) === '', '번호 없으면 빈 문자열');
const digitsOnly = buildLogenAoa(
  buildLogenRows(
    [{ shipment_id: 401, tracking_no: null, awaiting_tracking: true, status: 'pending', recipient: '번호만', recipient_address: '서울 중구 1', recipient_phone: '01098765432', shipping_memo: '' }],
    [{ id: 21, shipment_id: 401, order_id: 'O-401', sku: 'IP-SE-32-SV', required_qty: 1, is_canceled: false }],
    products
  )
);
assert(digitsOnly.length === 1 && digitsOnly[0][4] === '010-9876-5432', 'E열에 전체 번호(하이픈) 들어감 (실제: ' + (digitsOnly[0] && digitsOnly[0][4]) + ')');
assert(typeof digitsOnly[0][4] === 'string', 'E열은 문자열 셀(앞자리 0 보존)');

/* 4. 실제 워크북으로 만들어 읽어 본다: 시트 이름 · '010' 문자열 타입 · 숫자 타입 */
const wb = buildLogenWorkbook(XLSX, rows);
assert(wb.SheetNames.length === 1 && wb.SheetNames[0] === LOGEN_SHEET_NAME, '시트 이름이 예제 첫 시트와 같다');
const ws = wb.Sheets[LOGEN_SHEET_NAME];
assert(XLSX.utils.decode_range(ws['!ref']).e.c === 10, '시트 범위가 K열(11열)까지');
assert(ws['A1'].v === '홍길동' && ws['C1'].v === '경기도 고양시 일산동구 고봉로 32-9 831호', 'A1·C1 값');
assert(ws['F1'].v === 1 && ws['F1'].t === 'n', 'F1 숫자 1');
assert(ws['G1'].v === 2800 && ws['G1'].t === 'n', 'G1 숫자 2800');
assert(ws['H1'].v === '010' && ws['H1'].t === 's', "H1 문자열 '010' (앞자리 0 보존)");
assert(ws['K1'].v === '문 앞에 놓아주세요', 'K1 배송메세지');
assert(ws['B1'] === undefined && ws['D1'] === undefined && ws['J1'] === undefined, 'B·D·J 빈칸');

/* 메모리에서 읽기 왕복 */
const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
const wb2 = XLSX.read(buf, { type: 'buffer' });
const ws2 = wb2.Sheets[LOGEN_SHEET_NAME];
assert(ws2 && ws2['H1'] && ws2['H1'].v === '010' && ws2['H1'].t === 's', "다시 읽어도 H1 이 문자열 '010'");
assert(ws2['G1'].v === 2800 && ws2['G1'].t === 'n', '다시 읽어도 G1 이 숫자 2800');
assert(XLSX.utils.sheet_to_json(ws2, { header: 1, defval: null }).length === 3, '다시 읽은 행 수 3');

/* 5. 대상 0건이면 행 0개(빈 파일을 만들지 않는다는 판단은 화면이 한다) */assert(buildLogenRows(shipments.filter((s) => s.tracking_no === '45824705894' || s.tracking_no === '45824705905'), items, products).length === 0, '송장 있는 주문만 있으면 0행');
assert(buildLogenAoa([]).length === 0, '빈 목록 → 빈 AOA');

/* 6. 파일 이름 */
assert(logenFileName(new Date(2026, 11, 17, 9, 30)) === '로젠_일괄등록_2026-12-17.xlsx', '파일 이름');

/* 7. 요청 시 실제 xlsx 파일 저장(openpyxl 검증용) */
if (process.env.LOGEN_TEST_XLSX) {
  fs.writeFileSync(process.env.LOGEN_TEST_XLSX, buf);
  console.log('WROTE ' + process.env.LOGEN_TEST_XLSX);
}

console.log(failures ? ('FAILED ' + failures) : 'ALL PASS');
if (failures) process.exitCode = 1;
