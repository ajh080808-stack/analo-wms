/* analo 바코드 라벨
   SKU를 Code128(1D) 또는 QR(2D)로 찍어 A4 라벨지나 열전사 라벨 프린터로 인쇄한다.
   인쇄는 window.print() 한 번으로 끝나고, @media print 에서 라벨 외 화면은 모두 숨긴다.
   아이라벨 CL923(18 × 12mm, 230칸)·880(12 × 12mm, 280칸)처럼 칸 위치가 정해진 라벨지는
   exact 규격으로 찍는다. exact 규격은 CSS 그리드에 맡기지 않고 칸마다 도면 좌표(mm)로
   절대 배치해 누적 오차 없이 칸 정중앙에 코드를 앉히고, 화면에는 빈 칸까지 전체 칼선 도면을 보여 준다. */

import { formatProductName } from './stockname.js?v=20261216j';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PX_PER_MM = 96 / 25.4;
const MAX_LABELS = 800;
const SET_KEY = 'analo.label.v1';
const OFF_KEY = 'analo.label.offset.v1';

const PRESETS = [
  /* 아이라벨 CL923: A4 한 장에 18 × 12mm 스티커 230칸(10열 23행).
     여백과 간격이 규격으로 정해져 있어 계산하지 않고 도면 수치를 그대로 쓴다.
     6 + 18*10 + 2*9 + 6 = 210mm, 10.5 + 12*23 + 0*22 + 10.5 = 297mm */
  {
    id: 'cl923', kind: 'sheet', exact: true, label: '아이라벨 CL923 (18x12mm, 230칸)',
    w: 210, h: 297, cols: 10, rows: 23,
    cellW: 18, cellH: 12, padX: 6, padY: 10.5, gapX: 2, gapY: 0
  },
  /* 아이라벨 880: A4 한 장에 12 × 12mm 스티커 280칸(14열 20행), 모서리 R 1mm.
     8 + 12*14 + 2*13 + 8 = 210mm, 9.5 + 12*20 + 2*19 + 9.5 = 297mm */
  {
    id: 'ilabel-880', kind: 'sheet', exact: true, radius: 1, label: '아이라벨 880 (12x12mm, 280칸)',
    w: 210, h: 297, cols: 14, rows: 20,
    cellW: 12, cellH: 12, padX: 8, padY: 9.5, gapX: 2, gapY: 2
  },
  { id: 'a4-3x8', kind: 'sheet', label: 'A4 3열 × 8행', w: 210, h: 297, cols: 3, rows: 8 },
  { id: 'a4-2x6', kind: 'sheet', label: 'A4 2열 × 6행', w: 210, h: 297, cols: 2, rows: 6 },
  { id: 'a4-4x10', kind: 'sheet', label: 'A4 4열 × 10행', w: 210, h: 297, cols: 4, rows: 10 },
  { id: 'roll-50x30', kind: 'roll', label: '열전사 50 × 30mm', w: 50, h: 30 },
  { id: 'roll-40x20', kind: 'roll', label: '열전사 40 × 20mm', w: 40, h: 20 },
  { id: 'roll-60x40', kind: 'roll', label: '열전사 60 × 40mm', w: 60, h: 40 }
];

const DEFAULT_SET = {
  format: 'code128',
  preset: 'a4-3x8',
  margin: 10,
  gap: 0,
  showName: true,
  showSku: true,
  cutline: true,
  offX: 0,
  offY: 0,
  startSlot: 1
};

const ICON_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const ICON_TAG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 8 12 3.5 20.5 8v8L12 20.5 3.5 16V8Z"/><path d="M7.5 9.5v5M10 9.5v5M12.5 9.5v5M15 9.5v5"/></svg>';

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function num(v, fallback) {
  const n = Number(v);
  return isFinite(n) ? n : fallback;
}

function floor1(v) { return Math.floor(v * 10) / 10; }

function clampOff(v) { return Math.max(-5, Math.min(5, num(v, 0))); }

/* exact 규격의 칸 좌상단(mm). 칸 번호는 왼쪽 위부터 오른쪽으로, 다음 줄로 내려간다. */
export function exactSlotRect(p, index) {
  const col = index % p.cols;
  const row = Math.floor(index / p.cols);
  return {
    col: col,
    row: row,
    left: p.padX + col * (p.cellW + p.gapX),
    top: p.padY + row * (p.cellH + p.gapY),
    width: p.cellW,
    height: p.cellH
  };
}

/* 도면 수치가 용지 안에 정확히 닫히는지 확인하는 값(오른쪽 끝·아래쪽 끝, 칸 수). */
export function exactSheetSize(p) {
  return {
    count: p.cols * p.rows,
    right: p.padX + p.cols * p.cellW + (p.cols - 1) * p.gapX,
    bottom: p.padY + p.rows * p.cellH + (p.rows - 1) * p.gapY
  };
}

/* 시작 칸(1-based)을 도면 칸 수 안으로 맞춘다. 아이라벨 880은 1~280, CL923은 1~230. */
export function clampStartSlot(slot, count) {
  const max = Math.max(1, Math.floor(num(count, 1)));
  const n = Math.floor(num(slot, 1));
  if (!(n >= 1)) return 1;
  return Math.min(max, n);
}

/* exact 규격에서 시작 칸(0-based)을 반영해 라벨을 쪽별로 나눈다.
   이미 쓴 앞 칸을 건너뛰고 1쪽은 start 칸부터 채우며, 2쪽부터는 0번 칸부터 채운다.
   반환: [{ start: 이 쪽 채우기 시작 칸(0-based), items: [상품, ...] }, ...] */
export function paginateExact(seq, perPage, startIndex) {
  const per = Math.max(1, Math.floor(num(perPage, 1)));
  const start = Math.max(0, Math.min(per - 1, Math.floor(num(startIndex, 0))));
  const out = [];
  if (!seq || !seq.length) return out;
  const head = seq.slice(0, per - start);
  out.push({ start: start, items: head });
  for (let i = head.length; i < seq.length; i += per) out.push({ start: 0, items: seq.slice(i, i + per) });
  return out;
}

/* exact 규격 QR: 글자 유무에 따라 QR 크기와 아주 작은 글자 줄을 정한다(mm).
   - 글자 없음: 칸 정중앙에 QR만 크게(둘레 여백 유지)
   - 글자 있음: 칸 위아래 가장자리 여백을 줄이고 QR을 줄여 그 아래 글자 줄을 넣는다. */
export function exactQrPlan(size, opts) {
  const small = Math.min(size.w, size.h) <= 13;
  const showSku = !!(opts && opts.showSku);
  const showName = !!(opts && opts.showName);
  const both = showSku && showName;
  const lines = [];
  if (showSku) lines.push({ kind: 'sku', fontPt: small ? (both ? 3.6 : 4.3) : (both ? 4.6 : 5.4) });
  if (showName) lines.push({ kind: 'name', fontPt: small ? (both ? 3.2 : 3.7) : (both ? 4.2 : 5.0) });
  const PT_MM = 25.4 / 72;
  const LINE_H = 1.12;
  const gapLines = 0.05;
  let textH = 0;
  lines.forEach((l, i) => {
    l.heightMm = Math.round(l.fontPt * PT_MM * LINE_H * 100) / 100;
    textH += l.heightMm + (i ? gapLines : 0);
  });
  const edge = lines.length ? 0.3 : 0.9;
  const gap = lines.length ? 0.2 : 0;
  const maxQr = Math.min(size.w - 1.8, size.h - 1.8, 10.2);
  let fit = size.h - edge * 2 - gap - textH;
  if (lines.length) fit -= 0.1;
  const qrMm = Math.max(5, Math.floor(Math.min(maxQr, fit) * 20) / 20);
  const totalH = edge * 2 + qrMm + gap + textH;
  return {
    qrMm: qrMm,
    gap: gap,
    edge: edge,
    lines: lines,
    textH: Math.round(textH * 100) / 100,
    totalH: Math.round(totalH * 100) / 100
  };
}

export const LABEL_PRESETS = PRESETS;

function readSet() {
  try {
    const raw = localStorage.getItem(SET_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    return Object.assign({}, DEFAULT_SET, saved || {});
  } catch (e) {
    return Object.assign({}, DEFAULT_SET);
  }
}

function saveSet(s) {
  try { localStorage.setItem(SET_KEY, JSON.stringify(s)); } catch (e) {}
}

function safeFileName(v) {
  return String(v || 'label').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60);
}

/* 라벨 한 장의 실제 크기(mm). A4 는 여백과 간격을 빼고 열/행으로 나눈다. */
function labelSize(preset, margin, gap) {
  if (preset.exact) return { w: preset.cellW, h: preset.cellH };
  if (preset.kind === 'roll') {
    // 용지 크기와 라벨을 같게 두면 반올림 때문에 빈 페이지가 끼어든다. 0.4mm 만 줄인다.
    return { w: floor1(preset.w - 0.4), h: floor1(preset.h - 0.4) };
  }
  const cw = preset.w - margin * 2;
  const ch = preset.h - margin * 2;
  const w = (cw - gap * (preset.cols - 1)) / preset.cols;
  const h = (ch - gap * (preset.rows - 1)) / preset.rows;
  return { w: floor1(w) - 0.1, h: floor1(h) - 0.1 };
}

export function createLabelPrinter(deps) {
  const toast = (deps && deps.toast) || function () {};
  const doc = document;

  let root = null;
  let paper = null;
  let measure = null;
  let printStyle = null;
  let state = Object.assign({}, DEFAULT_SET);
  let offsets = {};
  let rows = [];
  let pageCss = '';
  let cache = new Map();
  let qtyTimer = 0;
  let resizeBound = false;

  const preset = () => PRESETS.find((p) => p.id === state.preset) || PRESETS[0];

  /* 위치 보정은 규격(스티커지)마다 따로 기억한다. 다른 규격의 보정값이 묻어가지 않게. */
  function readOffsets() {
    try {
      const raw = localStorage.getItem(OFF_KEY);
      const saved = raw ? JSON.parse(raw) : {};
      offsets = saved && typeof saved === 'object' ? saved : {};
    } catch (e) {
      offsets = {};
    }
  }

  function saveOffsets() {
    try { localStorage.setItem(OFF_KEY, JSON.stringify(offsets)); } catch (e) {}
  }

  function offFor(id) {
    const o = offsets[id];
    return { x: o ? clampOff(o.x) : 0, y: o ? clampOff(o.y) : 0 };
  }

  function setOffFor(id, x, y) {
    offsets[id] = { x: clampOff(x), y: clampOff(y) };
    saveOffsets();
  }

  /* ---------- 마크업 ---------- */

  function sideHtml() {
    const opts = PRESETS.map((p) => '<option value="' + p.id + '">' + esc(p.label) + '</option>').join('');
    return '' +
      '<div class="lv-group">' +
        '<div class="lv-label">코드 형식</div>' +
        '<div class="seg" id="lvFormat">' +
          '<button type="button" data-format="code128">Code128</button>' +
          '<button type="button" data-format="qr">QR</button>' +
        '</div>' +
        '<div class="lv-hint">Code128은 1D 스캐너, QR은 2D 스캐너와 휴대폰 카메라에서 읽힙니다.</div>' +
      '</div>' +
      '<div class="lv-group">' +
        '<div class="lv-label">라벨 규격</div>' +
        '<select class="select lv-select" id="lvPreset">' + opts + '</select>' +
        '<div class="lv-hint" id="lvSizeHint"></div>' +
        '<div class="lv-spec" id="lvSpec" hidden></div>' +
      '</div>' +
      '<div class="lv-group" id="lvExactOpts" hidden>' +
        '<div class="lv-row">' +
          '<div class="lv-label">위치 미세 보정 (mm)</div>' +
          '<button class="btn small ghost" type="button" id="lvOffReset">0으로</button>' +
        '</div>' +
        '<div class="lv-grid2">' +
          '<label class="field"><span>가로 (mm)</span>' +
            '<input class="input mono" id="lvOffX" type="number" step="0.2" min="-5" max="5" value="0" />' +
          '</label>' +
          '<label class="field"><span>세로 (mm)</span>' +
            '<input class="input mono" id="lvOffY" type="number" step="0.2" min="-5" max="5" value="0" />' +
          '</label>' +
        '</div>' +
        '<div class="lv-hint">프린터가 종이를 조금 밀어 넣을 때만 쓰세요. 양수면 오른쪽, 아래로 밀립니다. 보정은 QR·글자에만 적용되고 도면 칼선은 규격 위치 그대로입니다. 인쇄에도 그대로 반영됩니다.</div>' +
      '</div>' +
      '<div class="lv-group" id="lvStartOpts" hidden>' +
        '<div class="lv-row">' +
          '<div class="lv-label">시작 칸 (앞 칸 건너뛰기)</div>' +
          '<button class="btn small ghost" type="button" id="lvStartReset">1번 칸으로</button>' +
        '</div>' +
        '<label class="field"><span>시작 칸 번호</span>' +
          '<input class="input mono" id="lvStartSlot" type="number" step="1" min="1" max="280" value="1" />' +
        '</label>' +
        '<div class="lv-start-note" id="lvStartNote"></div>' +
        '<div class="lv-hint">이미 인쇄해 쓴 칸은 건너뛰고 이 칸부터 새로 찍습니다. 도면 미리보기에서 칸을 직접 눌러도 시작 칸이 바뀝니다. 건너뛴 앞 칸에는 아무것도 찍히지 않고, 다음 쪽부터는 1번 칸부터 채웁니다.</div>' +
      '</div>' +
      '<div class="lv-group" id="lvSheetOpts">' +
        '<div class="lv-grid2">' +
          '<label class="field"><span>페이지 여백</span>' +
            '<select class="select" id="lvMargin">' +
              '<option value="0">0 mm</option><option value="5">5 mm</option>' +
              '<option value="10">10 mm</option><option value="15">15 mm</option>' +
            '</select>' +
          '</label>' +
          '<label class="field"><span>라벨 간격</span>' +
            '<select class="select" id="lvGap">' +
              '<option value="0">0 mm</option><option value="1">1 mm</option>' +
              '<option value="2">2 mm</option><option value="3">3 mm</option>' +
            '</select>' +
          '</label>' +
        '</div>' +
        '<div class="lv-hint">라벨지에 맞춰 여백을 줄이거나 늘리세요. 인쇄 대화상자에서는 여백을 기본, 배율을 100%로 둡니다.</div>' +
      '</div>' +
      '<div class="lv-group">' +
        '<label class="lv-check"><input type="checkbox" id="lvShowName" /> 상품명 표시</label>' +
        '<label class="lv-check"><input type="checkbox" id="lvShowSku" /> SKU 텍스트 표시</label>' +
        '<label class="lv-check"><input type="checkbox" id="lvCutline" /> 재단선 (라벨 테두리·칼선)</label>' +
      '</div>' +
      '<div class="lv-group">' +
        '<div class="lv-row">' +
          '<div class="lv-label">출력 매수</div>' +
          '<div class="lv-mini">' +
            '<button class="btn small" type="button" id="lvQtyStock">현재고만큼</button>' +
            '<button class="btn small" type="button" id="lvQtyOne">1매씩</button>' +
            '<button class="btn small ghost" type="button" id="lvQtyZero">0으로</button>' +
          '</div>' +
        '</div>' +
        '<div class="lv-list" id="lvList"></div>' +
        '<div class="lv-total" id="lvTotal"></div>' +
      '</div>';
  }

  function build() {
    root = doc.createElement('section');
    root.className = 'label-view';
    root.id = 'labelView';
    root.setAttribute('aria-label', '바코드 라벨 출력');
    root.innerHTML =
      '<div class="lv-bar">' +
        '<div class="lv-head">' +
          '<span class="lv-icon">' + ICON_TAG + '</span>' +
          '<b>바코드 라벨</b>' +
          '<span class="lv-count" id="lvCount"></span>' +
        '</div>' +
        '<div class="lv-actions">' +
          '<button class="btn primary" type="button" id="lvPrint">인쇄 / PDF 저장</button>' +
          '<button class="btn ghost on-dark icon-only" type="button" id="lvClose" aria-label="닫기">' + ICON_X + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="lv-body">' +
        '<aside class="lv-side">' + sideHtml() + '</aside>' +
        '<div class="lv-stage" id="lvStage"><div class="lv-paper" id="lvPaper"></div></div>' +
      '</div>' +
      '<div class="lv-measure" id="lvMeasure" aria-hidden="true"></div>';
    doc.body.appendChild(root);

    paper = root.querySelector('#lvPaper');
    measure = root.querySelector('#lvMeasure');
    wire();
  }

  function wire() {
    const $ = (sel) => root.querySelector(sel);

    $('#lvPreset').addEventListener('change', (e) => {
      state.preset = e.target.value;
      state.startSlot = 1;
      if (preset().exact) {
        /* 칸이 작은 규격은 QR만 가운데에 찍는 쪽이 깔끔하다. 글자는 옵션으로 다시 켤 수 있다. */
        state.format = 'qr';
        state.showName = false;
        state.showSku = false;
        state.cutline = false;
        cache = new Map();
      }
      saveSet(state);
      syncSeg();
      render();
      applyPageCss();
    });

    ['lvOffX', 'lvOffY'].forEach((id) => {
      $('#' + id).addEventListener('input', (e) => {
        const cur = offFor(state.preset);
        const v = clampOff(num(e.target.value, 0));
        if (id === 'lvOffX') setOffFor(state.preset, v, cur.y);
        else setOffFor(state.preset, cur.x, v);
        render();
      });
    });

    $('#lvOffReset').addEventListener('click', () => {
      setOffFor(state.preset, 0, 0);
      const ox = $('#lvOffX'), oy = $('#lvOffY');
      if (ox) ox.value = '0';
      if (oy) oy.value = '0';
      render();
    });

    $('#lvStartSlot').addEventListener('input', (e) => {
      const p = preset();
      if (!p.exact) return;
      state.startSlot = clampStartSlot(num(e.target.value, 1), p.cols * p.rows);
      render();
    });
    $('#lvStartSlot').addEventListener('change', (e) => {
      const p = preset();
      if (!p.exact) return;
      state.startSlot = clampStartSlot(num(e.target.value, 1), p.cols * p.rows);
      e.target.value = String(state.startSlot);
      render();
    });
    $('#lvStartReset').addEventListener('click', () => {
      state.startSlot = 1;
      const si = $('#lvStartSlot');
      if (si) si.value = '1';
      render();
    });
    /* 도면 칸 클릭 = 그 칸을 시작 칸으로. 1쪽(도면 첫 장)의 칸만 고른다. */
    paper.addEventListener('click', (e) => {
      const p = preset();
      if (!p || !p.exact) return;
      const slot = e.target.closest('.label-slot');
      if (!slot) return;
      const pageEl = slot.closest('.label-page');
      if (!pageEl || pageEl.dataset.page !== '1') return;
      const idx = num(slot.dataset.cell, -1);
      if (idx < 0) return;
      const next = clampStartSlot(idx + 1, p.cols * p.rows);
      if (next === clampStartSlot(state.startSlot, p.cols * p.rows)) return;
      state.startSlot = next;
      render();
      toast(next + '번 칸부터 인쇄합니다', 'ok', 1600);
    });

    $('#lvMargin').addEventListener('change', (e) => {
      state.margin = num(e.target.value, 10);
      saveSet(state);
      render();
      applyPageCss();
    });
    $('#lvGap').addEventListener('change', (e) => {
      state.gap = num(e.target.value, 0);
      saveSet(state);
      render();
    });

    ['lvShowName', 'lvShowSku', 'lvCutline'].forEach((id) => {
      $('#' + id).addEventListener('change', (e) => {
        const key = id === 'lvShowName' ? 'showName' : id === 'lvShowSku' ? 'showSku' : 'cutline';
        state[key] = e.target.checked;
        saveSet(state);
        cache = new Map();
        render();
      });
    });

    $('#lvQtyStock').addEventListener('click', () => {
      rows.forEach((r) => { r.qty = Math.max(0, Math.min(999, r.stock)); });
      syncQtyInputs();
      render();
      if (!hasLabels()) toast('현재고가 0인 상품뿐입니다. 매수를 직접 입력하세요', 'err', 3200);
    });
    $('#lvQtyOne').addEventListener('click', () => {
      rows.forEach((r) => { r.qty = 1; });
      syncQtyInputs();
      render();
    });
    $('#lvQtyZero').addEventListener('click', () => {
      rows.forEach((r) => { r.qty = 0; });
      syncQtyInputs();
      render();
    });

    $('#lvList').addEventListener('input', (e) => {
      const input = e.target.closest('[data-qty]');
      if (!input) return;
      const sku = input.dataset.qty;
      const row = rows.find((r) => r.sku === sku);
      if (!row) return;
      const v = Math.max(0, Math.min(999, Math.floor(num(input.value, 0))));
      row.qty = v;
      clearTimeout(qtyTimer);
      qtyTimer = setTimeout(render, 220);
    });

    $('#lvList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-png]');
      if (!btn) return;
      const row = rows.find((r) => r.sku === btn.dataset.png);
      if (row) downloadPng(row);
    });

    $('#lvPrint').addEventListener('click', () => {
      if (!hasLabels()) { toast('출력할 매수를 입력하세요', 'err'); return; }
      applyPageCss();
      const run = () => { try { window.print(); } catch (e) {} };
      if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(run).catch(run);
      else setTimeout(run, 30);
    });

    $('#lvClose').addEventListener('click', close);

    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });

    root.querySelector('#lvFormat').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-format]');
      if (b) setFormat(b.dataset.format);
    });

    if (!resizeBound) {
      resizeBound = true;
      window.addEventListener('resize', () => { if (root) fitPaper(); });
    }
  }

  function setFormat(f) {
    if (state.format === f) return;
    state.format = f;
    saveSet(state);
    cache = new Map();
    syncSeg();
    render();
  }

  /* ---------- 코드 이미지 ---------- */

  function codeMarkup(sku, size, barsMm, padMm) {
    const key = 'c|' + sku + '|' + size.w.toFixed(1) + 'x' + size.h.toFixed(1) + '|' + barsMm.toFixed(1);
    if (cache.has(key)) return cache.get(key);
    let out = '';
    const availMm = size.w - padMm * 2;
    try {
      const svg = doc.createElementNS(SVG_NS, 'svg');
      measure.appendChild(svg);
      JsBarcode(svg, sku, { format: 'CODE128', displayValue: false, margin: 0, width: 1, height: 20 });
      const natural = svg.getBBox().width || 1;
      const moduleW = Math.max(0.42, (availMm * PX_PER_MM) / natural);
      JsBarcode(svg, sku, {
        format: 'CODE128',
        displayValue: false,
        margin: 0,
        width: moduleW,
        height: Math.max(10, barsMm * PX_PER_MM)
      });
      const w = parseFloat(svg.getAttribute('width')) || natural * moduleW;
      const h = parseFloat(svg.getAttribute('height')) || barsMm * PX_PER_MM;
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('style', 'display:block;height:100%;width:auto;max-width:100%;stroke:none');
      out = new XMLSerializer().serializeToString(svg);
      measure.removeChild(svg);
    } catch (e) {
      out = '<span class="lbl-nocode">' + esc(sku) + '</span>';
    }
    cache.set(key, out);
    return out;
  }

  function qrMarkup(sku, compact) {
    const key = 'q' + (compact ? 'c' : '') + '|' + sku;
    if (cache.has(key)) return cache.get(key);
    let out = '';
    try {
      const qr = qrcode(0, 'M');
      qr.addData(sku);
      qr.make();
      /* 작은 스티커는 스티커 자체가 흰 여백이라 조용영역을 2모듈로 줄여 QR을 키운다.
         qrcode-generator 기본 정렬(xMinYMin)은 칸이 조금만 어긋나도 왼쪽 위로 붙으므로
         가운데 정렬(xMidYMid)로 바꿔 상자 정중앙에 앉힌다. */
      out = qr.createSvgTag({ cellSize: 4, margin: compact ? 8 : 16, scalable: true })
        .replace('preserveAspectRatio="xMinYMin meet"', 'preserveAspectRatio="xMidYMid meet"')
        .replace('<svg ', '<svg style="display:block;width:100%;height:100%;stroke:none" ');
    } catch (e) {
      out = '<span class="lbl-nocode">' + esc(sku) + '</span>';
    }
    cache.set(key, out);
    return out;
  }

  /* ---------- 라벨 ---------- */

  /* 칸 위치가 정해진 규격: 코드를 칸 한가운데에 정확히 앉히고, 글자를 켜면 코드를 조금 줄여
     아래쪽 띠에 넣는다. 글자(상품명·SKU)는 각각 따로 켜고 끌 수 있고 둘 다 켜면 두 줄로 들어간다.
     위치는 left/top 이 아니라 transform:translate 로 잡는다. Chromium 인쇄는 layout offset 을
     정수 px 로 반올림해서(1px = 0.265mm) left/top 이면 칸마다 최대 0.13mm 씩 밀리는데,
     transform 은 소수 px 그대로 찍혀 100% 배율 PDF·인쇄에서도 중심이 정확히 맞는다.
     위치 보정(offX/offY)은 칼선 도면이 아니라 이 내용에만 적용한다. */
  function exactLabelHtml(r, size) {
    const off = offFor(state.preset);
    const ox = off.x.toFixed(2) + 'mm';
    const oy = off.y.toFixed(2) + 'mm';
    const plan = exactQrPlan(size, {
      showSku: state.showSku && !!r.sku,
      showName: state.showName && !!(r.name || '')
    });
    let tiny = '';
    plan.lines.forEach((l) => {
      const text = l.kind === 'sku' ? r.sku : (r.name || '');
      tiny += '<div class="lbl-tiny ' + (l.kind === 'sku' ? 'lbl-tiny-sku mono' : 'lbl-tiny-name') + '" style="font-size:' + l.fontPt + 'pt">' + esc(text) + '</div>';
    });
    const cls = 'label exact ' + (state.format === 'qr' ? 'exact-qr' : 'exact-code');

    if (state.format === 'qr') {
      const totalH = plan.qrMm + plan.gap + plan.textH;
      const topEdge = (size.h - totalH) / 2;
      const qrCy = topEdge + plan.qrMm / 2;
      const qrMove = 'transform:translate(calc(' + (size.w / 2).toFixed(2) + 'mm - 50% + ' + ox + '),calc(' + qrCy.toFixed(2) + 'mm - 50% + ' + oy + '))';
      const textTop = topEdge + plan.qrMm + plan.gap;
      return '<div class="' + cls + '">' +
        '<div class="lbl-qr-box" style="width:' + plan.qrMm.toFixed(2) + 'mm;height:' + plan.qrMm.toFixed(2) + 'mm;' + qrMove + '">' +
          qrMarkup(r.sku, true) +
        '</div>' +
        (tiny ? '<div class="lbl-texts" style="transform:translate(' + ox + ',' + (textTop + off.y).toFixed(2) + 'mm)">' + tiny + '</div>' : '') +
      '</div>';
    }

    const padMm = 0.6;
    const availW = size.w - padMm * 2;
    const bars = Math.max(3.5, size.h - 0.8 - (plan.lines.length ? plan.textH + 0.2 : 0));
    const totalH = bars + (plan.lines.length ? plan.gap + plan.textH : 0);
    const topEdge = (size.h - totalH) / 2;
    const codeMove = 'transform:translate(calc(' + padMm.toFixed(2) + 'mm + ' + ox + '),calc(' + topEdge.toFixed(2) + 'mm + ' + oy + '))';
    const textTop = topEdge + bars + plan.gap;
    return '<div class="' + cls + '">' +
      '<div class="lbl-code" style="width:' + availW.toFixed(2) + 'mm;height:' + bars.toFixed(2) + 'mm;' + codeMove + '">' +
        codeMarkup(r.sku, { w: availW, h: bars }, bars, 0) +
      '</div>' +
      (tiny ? '<div class="lbl-texts" style="transform:translate(' + ox + ',' + (textTop + off.y).toFixed(2) + 'mm)">' + tiny + '</div>' : '') +
    '</div>';
  }

  function labelHtml(r, size, p) {
    if (p && p.exact) return exactLabelHtml(r, size);
    const padMm = size.w >= 55 ? 2.6 : size.w >= 45 ? 2 : 1.3;
    const fsSku = size.w >= 55 ? 3.2 : size.w >= 45 ? 2.9 : 2.5;
    const fsName = fsSku * 0.86;
    const lines = size.h >= 27 ? 2 : 1;
    const box = 'width:' + size.w + 'mm;height:' + size.h + 'mm;padding:' + padMm + 'mm';
    const cls = 'label ' + (state.cutline ? '' : 'no-cut');
    const texts =
      '<div class="lbl-text" style="--fs-sku:' + fsSku.toFixed(2) + 'mm;--fs-name:' + fsName.toFixed(2) + 'mm">' +
        (state.showSku ? '<div class="lbl-sku">' + esc(r.sku) + '</div>' : '') +
        (state.showName ? '<div class="lbl-name" style="--lines:' + lines + '">' + esc(r.name || '-') + '</div>' : '') +
      '</div>';

    if (state.format === 'qr') {
      const wide = size.w / size.h >= 1.45 && size.w >= 48;
      const qrMm = wide
        ? Math.min(size.h - padMm * 2, size.w * 0.46)
        : Math.min(size.w - padMm * 2, size.h * ((state.showName || state.showSku) ? 0.58 : 0.86));
      return '<div class="' + cls + ' lbl-qr' + (wide ? ' wide' : '') + '" style="' + box + '">' +
        '<div class="lbl-qr-box" style="width:' + Math.max(6, qrMm).toFixed(2) + 'mm;height:' + Math.max(6, qrMm).toFixed(2) + 'mm">' +
          qrMarkup(r.sku) +
        '</div>' + texts +
      '</div>';
    }

    let bars = size.h - padMm * 2 - 1.2;
    if (state.showSku) bars -= fsSku * 1.35;
    if (state.showName) bars -= fsName * 1.25 * lines;
    bars = Math.max(5, Math.min(bars, size.h * 0.62));

    return '<div class="' + cls + ' lbl-code128" style="' + box + '">' +
      '<div class="lbl-code" style="height:' + bars.toFixed(2) + 'mm">' + codeMarkup(r.sku, size, bars, padMm) + '</div>' +
      texts +
    '</div>';
  }

  /* exact 규격 한 쪽: 빈 칸까지 칸 수만큼 슬롯을 도면 좌표(mm)로 절대 배치한다.
     화면에서는 빈 칸까지 칼선 도면이 보이고, 인쇄에서는 '재단선'을 켠 경우에만 슬롯 칼선이 찍힌다.
     pg = { start: 채우기 시작 칸(0-based), items: [상품, ...] }.
     1쪽은 start 앞 칸을 건너뛴 칸(skipped)으로 두고(인쇄에는 아무것도 찍지 않음),
     도면의 칸을 누르면 그 칸이 바로 시작 칸이 된다. 2쪽부터는 start 가 항상 0 이다. */
  function exactPageHtml(pg, p, size, pageCls, pageStyle, pageIndex, pageCount) {
    const count = p.cols * p.rows;
    const pickable = pageIndex === 0;
    const slots = [];
    for (let idx = 0; idx < count; idx++) {
      const pos = exactSlotRect(p, idx);
      const style = 'transform:translate(' + pos.left.toFixed(2) + 'mm,' + pos.top.toFixed(2) + 'mm);width:' + pos.width + 'mm;height:' + pos.height + 'mm' +
        (p.radius ? ';--cell-r:' + p.radius + 'mm' : '');
      const skipped = pickable && idx < pg.start;
      const r = idx >= pg.start ? pg.items[idx - pg.start] : null;
      let cls = 'label-slot ' + (skipped ? 'skipped' : r ? 'filled' : 'empty');
      if (pickable && idx === pg.start) cls += ' start';
      slots.push(r
        ? '<div class="' + cls + '" data-cell="' + idx + '" style="' + style + '">' + labelHtml(r, size, p) + '</div>'
        : '<div class="' + cls + '" data-cell="' + idx + '" style="' + style + '"></div>');
    }
    return '<div class="' + pageCls + (pickable ? ' pickable' : '') + '" data-page="' + (pageIndex + 1) + '" style="' + pageStyle + '">' +
      '<span class="page-tag">' + (pageIndex + 1) + ' / ' + pageCount + '쪽' + (pickable && pg.start ? ' · ' + (pg.start + 1) + '번 칸부터' : '') + '</span>' + slots.join('') + '</div>';
  }

  function hasLabels() {
    return rows.some((r) => r.qty > 0);
  }

  function totalLabels() {
    return rows.reduce((a, r) => a + Math.max(0, Math.floor(num(r.qty, 0))), 0);
  }

  function render() {
    if (!root) return;
    const p = preset();
    const size = labelSize(p, state.margin, state.gap);
    const perPage = p.kind === 'roll' ? 1 : p.cols * p.rows;

    const seq = [];
    rows.forEach((r) => {
      const n = Math.max(0, Math.min(999, Math.floor(num(r.qty, 0))));
      for (let i = 0; i < n && seq.length < MAX_LABELS; i++) seq.push(r);
    });
    const cut = seq.length < totalLabels();
    const startIdx = p.exact ? clampStartSlot(state.startSlot, perPage) - 1 : 0;
    let pages;
    if (p.exact) {
      pages = paginateExact(seq, perPage, startIdx);
    } else {
      pages = [];
      for (let i = 0; i < seq.length; i += perPage) pages.push(seq.slice(i, i + perPage));
    }

    const pageStyle = p.kind === 'roll'
      ? 'width:' + p.w + 'mm;height:' + p.h + 'mm;padding:0;gap:0'
      : p.exact
        ? 'width:' + p.w + 'mm;height:' + p.h + 'mm;padding:0;position:relative'
        : 'width:' + p.w + 'mm;height:' + p.h + 'mm;padding:' + state.margin + 'mm;gap:' + state.gap + 'mm';
    const pageCls = 'label-page' + (p.exact ? ' exact' + (state.cutline ? ' cut' : '') : '');

    if (pages.length) {
      paper.innerHTML = pages.map((page, i) => {
        if (p.exact) return exactPageHtml(page, p, size, pageCls, pageStyle, i, pages.length);
        return '<div class="' + pageCls + '" style="' + pageStyle + '">' +
          '<span class="page-tag">' + (i + 1) + ' / ' + pages.length + '쪽</span>' +
          page.map((r) => labelHtml(r, size, p)).join('') +
        '</div>';
      }).join('');
    } else {
      paper.innerHTML = '<div class="lv-empty">출력 매수를 1 이상으로 입력하세요</div>';
    }

    const total = seq.length;
    const count = total + '매' + (pages.length ? ' · ' + pages.length + '쪽' : '') +
      (p.exact && pages.length && startIdx ? ' · ' + (startIdx + 1) + '번 칸부터' : '');
    const countEl = root.querySelector('#lvCount');
    if (countEl) countEl.textContent = count;
    const sizeEl = root.querySelector('#lvSizeHint');
    if (sizeEl) {
      sizeEl.textContent = p.kind === 'roll'
        ? '한 장에 한 매씩 인쇄합니다. 인쇄 대화상자에서 용지 ' + p.w + ' × ' + p.h + 'mm, 여백 없음, 배율 100%로 맞추세요.'
        : p.exact
          ? '스티커 ' + p.cellW + ' × ' + p.cellH + 'mm' + (p.radius ? ' (모서리 R' + p.radius + 'mm)' : '') +
            ', A4 한 장에 ' + p.cols + '열 × ' + p.rows + '행 = ' + (p.cols * p.rows) + '칸. 인쇄 대화상자에서 용지 A4, 배율 100%(실제 크기), 여백 없음으로 맞추세요.' +
            (state.format === 'qr' ? ''
              : p.cellW <= 13 ? ' 이 크기에서는 Code128 막대가 너무 촘촘해 스캔이 안 되니 QR을 쓰세요.'
              : ' 이 폭에서는 Code128 막대가 촘촘해져 스캔이 어려울 수 있으니 QR을 권장합니다.')
          : '라벨 ' + size.w.toFixed(1) + ' × ' + size.h.toFixed(1) + 'mm · A4 한 장에 ' + (p.cols * p.rows) + '매';
    }
    const specEl = root.querySelector('#lvSpec');
    if (specEl) {
      if (p.exact) {
        specEl.hidden = false;
        specEl.innerHTML =
          '<div class="lv-spec-title">도면 규격 <span>점선 = 실제 칼선 위치(미리보기 전용)</span></div>' +
          '<dl class="lv-spec-list">' +
            '<div><dt>용지</dt><dd>' + p.w + ' × ' + p.h + 'mm (A4)</dd></div>' +
            '<div><dt>라벨</dt><dd>' + p.cellW + ' × ' + p.cellH + 'mm' + (p.radius ? ' · 모서리 R' + p.radius + 'mm' : '') + '</dd></div>' +
            '<div><dt>배열</dt><dd>' + p.cols + '열 × ' + p.rows + '행 = ' + (p.cols * p.rows) + '칸</dd></div>' +
            '<div><dt>여백</dt><dd>좌·우 ' + p.padX + 'mm · 위·아래 ' + p.padY + 'mm</dd></div>' +
            '<div><dt>간격</dt><dd>좌·우 ' + p.gapX + 'mm · 위·아래 ' + p.gapY + 'mm</dd></div>' +
            '<div><dt>칸 중심</dt><dd>첫 칸 (' + (p.padX + p.cellW / 2) + ', ' + (p.padY + p.cellH / 2) + ')mm · 칸 간격 ' + (p.cellW + p.gapX) + ' × ' + (p.cellH + p.gapY) + 'mm</dd></div>' +
          '</dl>';
      } else {
        specEl.hidden = true;
        specEl.innerHTML = '';
      }
    }
    const totalEl = root.querySelector('#lvTotal');
    if (totalEl) {
      totalEl.innerHTML = '총 <b>' + total + '</b>매' +
        (cut ? ' <span class="lv-warn">(최대 ' + MAX_LABELS + '매까지만 미리보기)</span>' : '');
    }
    const startInput = root.querySelector('#lvStartSlot');
    if (startInput) {
      startInput.max = String(perPage);
      if (doc.activeElement !== startInput) startInput.value = String(startIdx + 1);
    }
    const startNote = root.querySelector('#lvStartNote');
    if (startNote) {
      if (p.exact && pages.length) {
        const firstCount = pages[0].items.length;
        let txt = startIdx
          ? '<b>' + startIdx + '</b>칸 비움 · <b>' + (startIdx + 1) + '</b>번 칸부터 <b>' + (startIdx + firstCount) + '</b>번 칸까지 <b>' + firstCount + '</b>매'
          : '<b>1</b>번 칸부터 <b>' + firstCount + '</b>매';
        if (pages.length > 1) txt += ' · ' + (pages.length === 2 ? '2쪽' : '2~' + pages.length + '쪽') + '(1번 칸부터) <b>' + (total - firstCount) + '</b>매';
        startNote.innerHTML = txt;
      } else {
        startNote.innerHTML = '';
      }
    }
    fitPaper();
  }

  /* 종이를 화면 폭에 맞춰 줄여 보여준다. 인쇄에는 영향이 없다. */
  function fitPaper() {
    if (!paper) return;
    const stage = root.querySelector('#lvStage');
    if (!stage) return;
    const pagePx = preset().w * PX_PER_MM + 2;
    const avail = stage.clientWidth - 34;
    const z = pagePx > avail ? Math.max(0.32, avail / pagePx) : 1;
    paper.style.setProperty('--paper-zoom', z === 1 ? '1' : z.toFixed(3));
  }

  function syncSeg() {
    if (!root) return;
    root.querySelectorAll('#lvFormat button').forEach((b) => {
      b.classList.toggle('on', b.dataset.format === state.format);
    });
    root.querySelector('#lvPreset').value = state.preset;
    root.querySelector('#lvMargin').value = String(state.margin);
    root.querySelector('#lvGap').value = String(state.gap);
    root.querySelector('#lvShowName').checked = !!state.showName;
    root.querySelector('#lvShowSku').checked = !!state.showSku;
    root.querySelector('#lvCutline').checked = !!state.cutline;
    const p = preset();
    const sheet = p.kind === 'sheet';
    const sheetOpts = root.querySelector('#lvSheetOpts');
    if (sheetOpts) sheetOpts.hidden = !sheet || !!p.exact;
    const exactOpts = root.querySelector('#lvExactOpts');
    if (exactOpts) exactOpts.hidden = !p.exact;
    const startOpts = root.querySelector('#lvStartOpts');
    if (startOpts) startOpts.hidden = !p.exact;
    if (p.exact) {
      const startInput = root.querySelector('#lvStartSlot');
      if (startInput) {
        const cellCount = p.cols * p.rows;
        startInput.max = String(cellCount);
        if (doc.activeElement !== startInput) startInput.value = String(clampStartSlot(state.startSlot, cellCount));
      }
    }
    const off = p.exact ? offFor(p.id) : { x: 0, y: 0 };
    const offX = root.querySelector('#lvOffX');
    const offY = root.querySelector('#lvOffY');
    if (offX && doc.activeElement !== offX) offX.value = String(off.x);
    if (offY && doc.activeElement !== offY) offY.value = String(off.y);
  }

  function listHtml() {
    return rows.map((r) =>
      '<div class="lv-item" data-sku="' + esc(r.sku) + '">' +
        '<div class="lv-item-main">' +
          '<div class="lv-item-sku mono">' + esc(r.sku) + '</div>' +
          '<div class="lv-item-name">' + esc(r.name || '-') + '</div>' +
          '<div class="lv-item-meta">현재고 ' + r.stock + '</div>' +
        '</div>' +
        '<div class="lv-item-side">' +
          '<input class="input mono lv-qty" type="number" min="0" max="999" step="1" data-qty="' + esc(r.sku) + '" value="' + r.qty + '" aria-label="출력 매수" />' +
          '<button class="btn small ghost" type="button" data-png="' + esc(r.sku) + '" title="이 상품 라벨을 PNG로 저장">PNG</button>' +
        '</div>' +
      '</div>'
    ).join('');
  }

  function syncQtyInputs() {
    if (!root) return;
    root.querySelectorAll('[data-qty]').forEach((input) => {
      const row = rows.find((r) => r.sku === input.dataset.qty);
      if (row && input.value !== String(row.qty)) input.value = String(row.qty);
    });
  }

  /* ---------- 인쇄 규칙 ---------- */

  function applyPageCss() {
    const p = preset();
    pageCss = p.kind === 'roll'
      ? '@page { size: ' + p.w + 'mm ' + p.h + 'mm; margin: 0; }'
      : p.exact
        ? '@page { size: ' + p.w + 'mm ' + p.h + 'mm; margin: 0; }'
        : '@page { size: A4 portrait; margin: ' + state.margin + 'mm; }';
    if (!printStyle) {
      printStyle = doc.getElementById('labelPageCss');
      if (!printStyle) {
        printStyle = doc.createElement('style');
        printStyle.id = 'labelPageCss';
        doc.head.appendChild(printStyle);
      }
    }
    printStyle.textContent = pageCss;
  }

  function clearPageCss() {
    if (printStyle && printStyle.parentNode) printStyle.parentNode.removeChild(printStyle);
    printStyle = null;
  }

  /* ---------- PNG ---------- */

  function downloadPng(r) {
    const W = 1600;
    const H = 960;
    const canvas = doc.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    try {
      if (state.format === 'qr') {
        const qr = qrcode(0, 'M');
        qr.addData(r.sku);
        qr.make();
        const src = qr.createDataURL(8, 16);
        const img = new Image();
        img.onload = () => {
          ctx.drawImage(img, 90, 200, 560, 560);
          drawPngText(ctx, r, 700, 380, 'left');
          save();
        };
        img.onerror = () => { drawPngText(ctx, r, W / 2, H / 2, 'center'); save(); };
        img.src = src;
        return;
      }

      const bar = doc.createElement('canvas');
      JsBarcode(bar, r.sku, {
        format: 'CODE128', displayValue: false, margin: 0, width: 1, height: 1, background: '#ffffff'
      });
      const modules = bar.width || 1;
      const barH = 330;
      JsBarcode(bar, r.sku, {
        format: 'CODE128',
        displayValue: false,
        margin: 0,
        width: Math.max(1, 1380 / modules),
        height: barH,
        background: '#ffffff',
        lineColor: '#000000'
      });
      ctx.drawImage(bar, Math.round((W - bar.width) / 2), 120);
      drawPngText(ctx, r, W / 2, 610, 'center');
      save();
    } catch (e) {
      drawPngText(ctx, r, W / 2, H / 2, 'center');
      save();
    }

    function save() {
      canvas.toBlob((blob) => {
        if (!blob) { toast('PNG를 만들지 못했습니다', 'err'); return; }
        const url = URL.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url;
        a.download = 'analo-label-' + safeFileName(r.sku) + '.png';
        doc.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        toast('PNG를 저장했습니다', 'ok');
      }, 'image/png');
    }
  }

  function drawPngText(ctx, r, x, y, align) {
    ctx.textAlign = align;
    ctx.fillStyle = '#0f151b';
    ctx.font = '700 86px "JetBrains Mono", ui-monospace, Menlo, Consolas, monospace';
    ctx.fillText(r.sku, x, y);
    ctx.font = '600 54px "Pretendard Variable", Pretendard, "Malgun Gothic", system-ui, sans-serif';
    const name = String(r.name || '-');
    let line = name;
    const limit = align === 'center' ? 1300 : 820;
    if (ctx.measureText(line).width > limit) {
      while (line.length > 1 && ctx.measureText(line + '…').width > limit) line = line.slice(0, -1);
      line += '…';
    }
    ctx.fillText(line, x, y + 88);
  }

  /* ---------- 열기 / 닫기 ---------- */

  function close() {
    clearTimeout(qtyTimer);
    clearPageCss();
    cache = new Map();
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    paper = null;
    measure = null;
    doc.body.classList.remove('label-open');
  }

  function open(products, opt) {
    const list = (products || []).filter((p) => p && p.sku);
    if (!list.length) { toast('출력할 상품이 없습니다', 'err'); return; }
    close();
    state = readSet();
    state.startSlot = 1;
    readOffsets();
    if (!PRESETS.some((p) => p.id === state.preset)) state.preset = DEFAULT_SET.preset;
    /* 예전 버전(보정값을 규격 구분 없이 저장)에서 올라온 값은 exact 규격에만 그대로 이어받는다. */
    if (preset().exact && !offsets[state.preset] && (num(state.offX, 0) || num(state.offY, 0))) {
      offsets[state.preset] = { x: clampOff(state.offX), y: clampOff(state.offY) };
    }
    if (opt && opt.format) state.format = opt.format;
    rows = list.map((p) => ({ sku: p.sku, name: formatProductName(p) || '', stock: Math.max(0, Math.floor(num(p.stock, 0))), qty: 1 }));
    build();
    syncSeg();
    root.querySelector('#lvList').innerHTML = listHtml();
    applyPageCss();
    render();
    doc.body.classList.add('label-open');
    requestAnimationFrame(fitPaper);
    try { root.querySelector('#lvPrint').focus({ preventScroll: true }); } catch (e) {}
  }

  return { open, close };
}
