/* 출고 목록 필터 바 레이아웃 회귀 검증 (CSS 규칙 수준, 브라우저 없이)
   2026-12-17 버그: 주문이 30건 넘게 들어오면 '전체/검수 가능/송장 대기/검수 완료/이전 미출고'
   필터 줄이 세로로 눌려 칩 글자가 잘리고 첫 주문 행에 붙었다.
   원인: .ol-chips 는 overflow-x:auto 인 스크롤 컨테이너라 세로 min-height:auto 가 0 으로 풀린다.
        .ol-list 안에서 목록(.ol-rows, flex-basis 0)이 자리를 차지할 때 줄어들 수 있는 항목이
        필터 줄 하나뿐이라, 부족한 높이를 전부 필터 줄이 내주며 납작해졌다.
   그래서 CSS 로 못 박아 둔다:
     - .ol-head / .ol-chips / .ol-foot 은 flex-shrink 0 (절대 줄어들지 않는다)
     - .ol-rows 만 flex:1 + min-height:0 으로 남는 높이를 받아 그 안에서만 스크롤
     - .ol-chips 아래 패딩 + 구분선으로 첫 주문 행과 떨어뜨린다
   이 파일은 스타일시트 텍스트만 읽으므로 DB·브라우저가 필요 없다. */

import { readFileSync } from 'node:fs';

let failed = 0;
function check(cond, label, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra == null ? '' : '  -> ' + JSON.stringify(extra)));
  if (!cond) failed += 1;
}

const css = readFileSync(new URL('../assets/styles.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/* 선택자 하나의 선언 블록 */
function rule(selector) {
  const re = new RegExp('(^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = css.match(re);
  return m ? m[2] : '';
}
function decl(block, prop) {
  const m = block.match(new RegExp('(^|;|\\s)' + prop + '\\s*:\\s*([^;]+);'));
  return m ? m[2].trim() : '';
}
function noShrink(selector) {
  // flex: 0 0 auto  또는 flex-shrink: 0 둘 다 허용
  const b = rule(selector);
  const flex = decl(b, 'flex').replace(/\s+/g, ' ');
  const shrink = decl(b, 'flex-shrink');
  return flex === '0 0 auto' || flex === 'none' || shrink === '0';
}

/* ---------- 1. 필터 줄·머리·발은 줄어들지 않는다 ---------- */
check(noShrink('.ol-chips'), '.ol-chips 는 flex-shrink 0 (목록이 길어도 눌리지 않는다)', rule('.ol-chips'));
check(noShrink('.ol-head'), '.ol-head 는 flex-shrink 0', rule('.ol-head'));
check(noShrink('.ol-foot'), '.ol-foot 는 flex-shrink 0', rule('.ol-foot'));
check(decl(rule('.ol-chips'), 'min-height') !== '', '.ol-chips 에 최소 높이가 잡혀 있다', rule('.ol-chips'));
check(decl(rule('.ol-chips'), 'align-items') === 'center', '.ol-chips 칩은 세로 가운데 정렬', decl(rule('.ol-chips'), 'align-items'));

/* ---------- 2. 스크롤은 목록 영역 하나뿐 ---------- */
const rows = rule('.ol-rows');
check(decl(rows, 'overflow') === 'auto', '.ol-rows 는 스크롤 영역(overflow:auto)', rows);
check(decl(rows, 'flex').replace(/\s+/g, ' ').startsWith('1 1'), '.ol-rows 가 남는 높이를 받는다(flex:1 1 auto)', decl(rows, 'flex'));
check(decl(rows, 'min-height') === '0', '.ol-rows 에 min-height:0 (스크롤 영역이 확실히 줄어든다)', decl(rows, 'min-height'));

/* ---------- 3. 필터 줄과 첫 주문 행 사이 여백·구분선 ---------- */
function padBottom(value) {
  const p = value.split(/\s+/).filter(Boolean).map(parseFloat);
  if (p.length === 1) return p[0];
  if (p.length === 2) return p[0];
  if (p.length === 3) return p[1];
  return p[2];
}
const chipsPad = decl(rule('.ol-chips'), 'padding');
check(padBottom(chipsPad) >= 10, '.ol-chips 아래 패딩 10px 이상 (첫 행과 붙지 않게)', chipsPad);
check(parseFloat(decl(rule('.ol-chips'), 'border-bottom')) >= 1 || parseFloat(decl(rule('.ol-chips'), 'border-bottom-width')) >= 1,
  '.ol-chips 아래 구분선 1px', rule('.ol-chips'));

/* ---------- 4. 패널이 자식을 밖으로 흘리지 않는다 ---------- */
check(decl(rule('.out-list'), 'overflow') === 'hidden', '.out-list 는 넘치는 자식을 감춘다(overflow:hidden)', rule('.out-list'));
check(decl(rule('.out-list'), 'display') === 'flex' && decl(rule('.out-list'), 'flex-direction') === 'column',
  '.out-list 는 세로 flex', rule('.out-list'));

/* ---------- 5. 캐시 버전: index.html 의 CSS·JS 버전이 같다 ---------- */
const cssV = (html.match(/styles\.css\?v=([0-9a-z]+)/) || [])[1] || '';
const jsV = (html.match(/app\.js\?v=([0-9a-z]+)/) || [])[1] || '';
check(/^\d{8}[a-z]$/.test(cssV), 'index.html styles.css 캐시 버전 형식', cssV);
check(cssV === jsV, 'index.html 의 styles.css / app.js 캐시 버전 일치', [cssV, jsV]);
check(css.includes('.ol-chips {') && css.includes('.ol-rows {'), '스타일시트에 출고 목록 규칙이 있다');

/* ---------- 6. 모바일 규칙이 필터 줄을 다시 눌러 버리지 않는다 ---------- */
const mobile = css.slice(css.indexOf('@media (max-width: 900px)'));
const mobileList = mobile.slice(mobile.indexOf('.out-list'), mobile.indexOf('.out-list') + 120);
check(!/flex-shrink\s*:\s*[1-9]/.test(mobileList), '모바일 미디어쿼리가 .out-list 를 다시 줄이지 않는다', mobileList);

console.log(failed ? ('\nFAILED ' + failed) : '\nALL PASS');
process.exit(failed ? 1 : 0);
