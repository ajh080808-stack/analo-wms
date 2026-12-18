/* 아이라벨 880(12×12mm, 280칸) 규격과 exact 라벨 정중앙 배치 규칙 검증 (브라우저 없이)
   공식 도면(label.kr 규격코드 880, 2026-12-18 확인):
   - 용지 210 × 297mm (A4), 14열 × 20행 = 280칸, 칸 12 × 12mm, 모서리 R 1mm
   - 좌우 여백 8mm, 위아래 여백 9.5mm, 좌우·상하 간격 2mm
   8 + 12*14 + 2*13 + 8 = 210 / 9.5 + 12*20 + 2*19 + 9.5 = 297 */

const { LABEL_PRESETS, exactSlotRect, exactSheetSize, exactQrPlan, clampStartSlot, paginateExact } = await import('../assets/lib/labels.js');

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

const byId = (id) => LABEL_PRESETS.find((p) => p.id === id);

/* ---------- 1. 프리셋 ---------- */

const p880 = byId('ilabel-880');
check(!!p880, 'ilabel-880 프리셋이 있다');
check(p880 && p880.kind === 'sheet' && p880.exact === true, '종이 시트 + exact 규격');
check(p880 && p880.label === '아이라벨 880 (12x12mm, 280칸)', '표시 이름', p880 && p880.label);
const want = { w: 210, h: 297, cols: 14, rows: 20, cellW: 12, cellH: 12, padX: 8, padY: 9.5, gapX: 2, gapY: 2, radius: 1 };
for (const k of Object.keys(want)) {
  check(p880 && p880[k] === want[k], '880 ' + k + ' = ' + want[k], p880 && p880[k]);
}
check(!!byId('cl923') && byId('cl923').exact === true && byId('cl923').cols === 10 && byId('cl923').rows === 23,
  '기존 CL923(10열×23행) 규격이 그대로 있다');

/* ---------- 2. 도면이 용지 안에 정확히 닫힌다 ---------- */

const sheet = exactSheetSize(p880);
check(sheet.count === 280, '칸 수 280', sheet.count);
check(sheet.right === 210 - 8, '오른쪽 끝 = 210 - 8 = 202mm', sheet.right);
check(sheet.bottom === 297 - 9.5, '아래쪽 끝 = 297 - 9.5 = 287.5mm', sheet.bottom);

const first = exactSlotRect(p880, 0);
check(first.col === 0 && first.row === 0 && first.left === 8 && first.top === 9.5, '첫 칸 좌상단 (8, 9.5)mm', first);
check(first.left + first.width / 2 === 14 && first.top + first.height / 2 === 15.5, '첫 칸 중심 (14, 15.5)mm');

const lastCol = exactSlotRect(p880, 13);
check(lastCol.left === 8 + 13 * 14 && lastCol.left + 12 === 202, '1행 마지막 칸(0,13) 왼쪽 190 ~ 오른쪽 202mm', lastCol);
const lastRow = exactSlotRect(p880, 13 * 14);
check(lastRow.left === 8 && lastRow.top === 9.5 + 13 * 14, '(13,0) 칸 왼쪽 8 / 위 191.5mm', lastRow);
const last = exactSlotRect(p880, 279);
check(last.col === 13 && last.row === 19 && last.left === 190 && last.top === 275.5, '마지막 칸(19,13) 좌상단 (190, 275.5)mm', last);
check(last.left + 12 === 202 && last.top + 12 === 287.5, '마지막 칸 오른쪽·아래 끝이 도면과 일치');

/* 칸 간격이 모두 같다: 이웃 칸 중심 차이 = 14mm */
let gapsOk = true;
for (let row = 0; row < 20; row++) {
  for (let col = 0; col < 13; col++) {
    const a = exactSlotRect(p880, row * 14 + col);
    const b = exactSlotRect(p880, row * 14 + col + 1);
    if (b.left - a.left !== 14) gapsOk = false;
  }
}
for (let index = 0; index < 280 - 14; index++) {
  const a = exactSlotRect(p880, index);
  const b = exactSlotRect(p880, index + 14);
  if (b.top - a.top !== 14) gapsOk = false;
}
check(gapsOk, '가로·세로 이웃 칸 간격이 전부 14mm(12+2)로 같다');

/* CL923 도면도 그대로 닫힌다 */
const cl = exactSheetSize(byId('cl923'));
check(cl.count === 230 && cl.right === 204 && cl.bottom === 286.5, 'CL923 도면 닫힘(204 / 286.5mm)', cl);

/* ---------- 3. 12×12mm QR·글자 배치 ---------- */

const size880 = { w: 12, h: 12 };
const qrOnly = exactQrPlan(size880, { showSku: false, showName: false });
check(qrOnly.lines.length === 0 && qrOnly.gap === 0, 'QR 단독: 글자 줄 없음');
check(qrOnly.qrMm === 10.2, 'QR 단독: QR 10.2mm(둘레 여백 0.9mm)', qrOnly.qrMm);
check(qrOnly.totalH <= 12 && Math.abs(qrOnly.totalH - 12) < 1e-9, 'QR 단독: 세로가 칸 높이 12mm 안에 꼭 맞는다', qrOnly.totalH);

const qrName = exactQrPlan(size880, { showSku: false, showName: true });
check(qrName.lines.length === 1 && qrName.lines[0].kind === 'name', '상품명만: name 한 줄');
check(qrName.qrMm < qrOnly.qrMm && qrName.qrMm >= 8, '상품명만: QR이 자동으로 줄어든다', qrName.qrMm);
check(qrName.totalH <= 12, '상품명만: 전체 높이가 12mm를 넘지 않는다', qrName.totalH);

const qrSku = exactQrPlan(size880, { showSku: true, showName: false });
check(qrSku.lines.length === 1 && qrSku.lines[0].kind === 'sku', 'SKU만: sku 한 줄');
check(qrSku.qrMm < qrOnly.qrMm && qrSku.qrMm >= 8, 'SKU만: QR이 자동으로 줄어든다', qrSku.qrMm);
check(qrSku.totalH <= 12, 'SKU만: 전체 높이가 12mm를 넘지 않는다', qrSku.totalH);

const qrBoth = exactQrPlan(size880, { showSku: true, showName: true });
check(qrBoth.lines.length === 2 && qrBoth.lines[0].kind === 'sku' && qrBoth.lines[1].kind === 'name', '둘 다: SKU → 상품명 순 두 줄');
check(qrBoth.qrMm < qrName.qrMm && qrBoth.qrMm < qrSku.qrMm && qrBoth.qrMm >= 7.5, '둘 다: QR이 가장 작아진다', qrBoth.qrMm);
check(qrBoth.totalH <= 12, '둘 다: 전체 높이가 12mm를 넘지 않는다', qrBoth.totalH);
check(qrBoth.lines.every((l) => l.fontPt >= 3), '글자 크기는 3pt 이상(아주 작지만 읽을 수 있게)', qrBoth.lines);

/* 글자 줄 높이 계산 = pt → mm × 줄간격 */
const lh = qrSku.lines[0].fontPt * (25.4 / 72) * 1.12;
check(Math.abs(qrSku.lines[0].heightMm - Math.round(lh * 100) / 100) < 1e-9, '줄 높이 = 글자크기(pt) × 0.3528 × 1.12', qrSku.lines[0]);

/* CL923(18×12)에서도 같은 규칙으로 칸 안에 들어간다 */
const clQr = exactQrPlan({ w: 18, h: 12 }, { showSku: true, showName: false });
check(clQr.qrMm > 0 && clQr.totalH <= 12, 'CL923(18×12) 글자 켠 경우에도 12mm 안에 들어간다', clQr);
const clQrOnly = exactQrPlan({ w: 18, h: 12 }, { showSku: false, showName: false });
check(clQrOnly.qrMm <= 10.2 && clQrOnly.qrMm <= 12 - 1.8 + 1e-9, 'CL923 QR 단독도 높이 12mm 안', clQrOnly.qrMm);

/* ---------- 4. 시작 칸(앞 칸 건너뛰기) ---------- */

check(clampStartSlot(96, 280) === 96, '시작 칸 96 -> 96');
check(clampStartSlot(0, 280) === 1 && clampStartSlot(-5, 280) === 1, '시작 칸은 1 미만이면 1');
check(clampStartSlot(999, 280) === 280, '시작 칸은 한 장 칸 수(280)를 넘지 않는다');
check(clampStartSlot('96', 280) === 96 && clampStartSlot('abc', 280) === 1, '문자열·잘못된 값 처리');
check(clampStartSlot(300, 230) === 230, 'CL923은 230칸 기준으로 자른다');

/* 아이라벨 880: 14열×20행 = 280칸, 96번 칸 = 0-based 95 */
const slot96 = exactSlotRect(p880, 95);
check(slot96.col === 11 && slot96.row === 6, '96번 칸은 (6행, 11열)');
check(slot96.left === 8 + 11 * 14 && slot96.top === 9.5 + 6 * 14, '96번 칸 좌상단 (162, 93.5)mm', slot96);
check(slot96.left + 6 === 168 && slot96.top + 6 === 99.5, '96번 칸 중심 (168, 99.5)mm — 도면 좌표 그대로');
const slot95 = exactSlotRect(p880, 94);
check(slot95.col === 10 && slot95.row === 6 && slot95.left === 148, '95번 칸은 같은 행 10열 — 바로 앞 칸');

/* 96번 칸부터 시작: 앞 95칸은 비고, 1쪽에는 280-95=185칸이 들어간다 */
const mk = (n) => Array.from({ length: n }, (_, i) => ({ sku: 'S' + (i + 1) }));
const p20 = paginateExact(mk(20), 280, 95);
check(p20.length === 1 && p20[0].start === 95 && p20[0].items.length === 20, '96번 칸부터 20매 -> 1쪽, 95번 칸에 20개', p20.map((x) => [x.start, x.items.length]));
check(p20[0].items[0].sku === 'S1' && p20[0].items[19].sku === 'S20', '첫 상품이 96번 칸에 그대로 들어간다');
const p185 = paginateExact(mk(185), 280, 95);
check(p185.length === 1 && p185[0].start === 95 && p185[0].items.length === 185, '96번 칸부터 185매 -> 딱 1쪽(95~279번 칸)', p185.map((x) => [x.start, x.items.length]));
const p186 = paginateExact(mk(186), 280, 95);
check(p186.length === 2 && p186[0].items.length === 185 && p186[1].start === 0 && p186[1].items.length === 1, '186매 -> 1쪽 185매 + 2쪽 1번 칸부터 1매', p186.map((x) => [x.start, x.items.length]));
const p200 = paginateExact(mk(200), 280, 95);
check(p200.length === 2 && p200[1].start === 0 && p200[1].items.length === 15 && p200[1].items[0].sku === 'S186', '200매 -> 2쪽은 1번 칸부터 15매(S186~S200)', p200.map((x) => [x.start, x.items.length]));
const p600 = paginateExact(mk(600), 280, 95);
check(p600.length === 3 && p600[0].items.length === 185 && p600[1].items.length === 280 && p600[2].items.length === 135, '600매 -> 185 + 280 + 135 = 3쪽', p600.map((x) => [x.start, x.items.length]));
check(p600.reduce((a, x) => a + x.items.length, 0) === 600, '나눠도 총 매수는 그대로');
const pLast = paginateExact(mk(3), 280, 279);
check(pLast.length === 2 && pLast[0].start === 279 && pLast[0].items.length === 1 && pLast[1].start === 0 && pLast[1].items.length === 2, '마지막 칸(280번)부터 시작하면 1매는 1쪽 끝, 나머지 2매는 2쪽 1번 칸부터', pLast.map((x) => [x.start, x.items.length]));
const pZero = paginateExact(mk(560), 280, 0);
check(pZero.length === 2 && pZero[0].start === 0 && pZero[0].items.length === 280 && pZero[1].items.length === 280, '시작 칸 1이면 기존과 똑같이 280 + 280');
check(paginateExact([], 280, 95).length === 0, '매수가 0이면 쪽도 0');
check(paginateExact(mk(5), 280, 999)[0].start === 279, '시작 칸 범위 초과는 마지막 칸으로 맘');

/* CL923(10열×23행 = 230칸)에서도 같은 규칙 */
const pcl = paginateExact(mk(50), 230, 200);
check(pcl.length === 2 && pcl[0].start === 200 && pcl[0].items.length === 30 && pcl[1].items.length === 20, 'CL923 201번 칸부터 50매 -> 1쪽 30매 + 2쪽 20매', pcl.map((x) => [x.start, x.items.length]));

console.log(failed ? '\nFAILED ' + failed : '\nALL PASS');
if (failed) process.exitCode = 1;
