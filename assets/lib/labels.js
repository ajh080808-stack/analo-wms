/* analo 바코드 라벨
   SKU를 Code128(1D) 또는 QR(2D)로 찍어 A4 라벨지나 열전사 라벨 프린터로 인쇄한다.
   인쇄는 window.print() 한 번으로 끝나고, @media print 에서 라벨 외 화면은 모두 숨긴다.
   아이라벨 CL923(18 × 12mm, 230칸)처럼 칸 위치가 정해진 라벨지는 exact 규격으로 찍는다. */

import { formatProductName } from './stockname.js?v=20261216j';

const SVG_NS = 'http://www.w3.org/2000/svg';
const PX_PER_MM = 96 / 25.4;
const MAX_LABELS = 800;
const SET_KEY = 'analo.label.v1';

const PRESETS = [
  /* 아이라벨 CL923: A4 한 장에 18 × 12mm 스티커 230칸(10열 23행).
     여백과 간격이 규격으로 정해져 있어 계산하지 않고 도면 수치를 그대로 쓴다.
     6 + 18*10 + 2*9 + 6 = 210mm, 10.5 + 12*23 + 0*22 + 10.5 = 297mm */
  {
    id: 'cl923', kind: 'sheet', exact: true, label: '아이라벨 CL923 (18x12mm, 230칸)',
    w: 210, h: 297, cols: 10, rows: 23,
    cellW: 18, cellH: 12, padX: 6, padY: 10.5, gapX: 2, gapY: 0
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
  offY: 0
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
  let rows = [];
  let pageCss = '';
  let cache = new Map();
  let qtyTimer = 0;
  let resizeBound = false;

  const preset = () => PRESETS.find((p) => p.id === state.preset) || PRESETS[0];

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
      '</div>' +
      '<div class="lv-group" id="lvExactOpts" hidden>' +
        '<div class="lv-label">위치 미세 보정</div>' +
        '<div class="lv-grid2">' +
          '<label class="field"><span>가로 (mm)</span>' +
            '<input class="input mono" id="lvOffX" type="number" step="0.5" min="-5" max="5" value="0" />' +
          '</label>' +
          '<label class="field"><span>세로 (mm)</span>' +
            '<input class="input mono" id="lvOffY" type="number" step="0.5" min="-5" max="5" value="0" />' +
          '</label>' +
        '</div>' +
        '<div class="lv-hint">프린터가 종이를 조금 밀어 넣을 때만 쓰세요. 양수면 오른쪽, 아래로 밀립니다. 보정값은 인쇄에 그대로 반영됩니다.</div>' +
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
        '<label class="lv-check"><input type="checkbox" id="lvCutline" /> 재단선(라벨 테두리)</label>' +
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
        const key = id === 'lvOffX' ? 'offX' : 'offY';
        state[key] = Math.max(-5, Math.min(5, num(e.target.value, 0)));
        saveSet(state);
        render();
      });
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
      /* 작은 스티커는 스티커 자체가 흰 여백이라 조용영역을 2모듈로 줄여 QR을 키운다. */
      out = qr.createSvgTag({ cellSize: 4, margin: compact ? 8 : 16, scalable: true })
        .replace('<svg ', '<svg style="display:block;width:100%;height:100%;stroke:none" ');
    } catch (e) {
      out = '<span class="lbl-nocode">' + esc(sku) + '</span>';
    }
    cache.set(key, out);
    return out;
  }

  /* ---------- 라벨 ---------- */

  /* 칸 위치가 정해진 규격: 코드를 칸 한가운데에 정확히 앉히고, 글자를 켜면 코드를 조금 줄여
     아래쪽 띠에 넣는다. 코드 중심은 글자를 켜든 끄든 칸 중심 그대로다. */
  function exactLabelHtml(r, size) {
    const text = state.showSku ? r.sku : (state.showName ? (r.name || '') : '');
    const box = 'width:' + size.w + 'mm;height:' + size.h + 'mm';
    const cls = 'label exact' +
      (state.format === 'qr' ? ' exact-qr' : ' exact-code') +
      (state.cutline ? '' : ' no-cut');
    const tiny = text ? '<div class="lbl-tiny mono">' + esc(text) + '</div>' : '';

    if (state.format === 'qr') {
      const qrMm = Math.max(5, Math.min(size.h - 2.4, size.w - 2.4, text ? 8.6 : 9.5));
      return '<div class="' + cls + '" style="' + box + '">' +
        '<div class="lbl-qr-box" style="width:' + qrMm.toFixed(2) + 'mm;height:' + qrMm.toFixed(2) + 'mm">' +
          qrMarkup(r.sku, true) +
        '</div>' + tiny +
      '</div>';
    }

    const padMm = 0.7;
    const availW = size.w - padMm * 2;
    const bars = Math.max(4, size.h - (text ? 3.4 : 2.2));
    return '<div class="' + cls + '" style="' + box + '">' +
      '<div class="lbl-code" style="width:' + availW.toFixed(2) + 'mm;height:' + bars.toFixed(2) + 'mm">' +
        codeMarkup(r.sku, { w: availW, h: bars }, bars, 0) +
      '</div>' + tiny +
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
    const pages = [];
    for (let i = 0; i < seq.length; i += perPage) pages.push(seq.slice(i, i + perPage));

    const offX = p.exact ? Math.max(-5, Math.min(5, num(state.offX, 0))) : 0;
    const offY = p.exact ? Math.max(-5, Math.min(5, num(state.offY, 0))) : 0;
    const pageStyle = p.kind === 'roll'
      ? 'width:' + p.w + 'mm;height:' + p.h + 'mm;padding:0;gap:0'
      : p.exact
        ? 'width:' + p.w + 'mm;height:' + p.h + 'mm;padding:' + (p.padY + offY).toFixed(2) + 'mm ' + (p.padX + offX).toFixed(2) + 'mm' +
          ';display:grid;grid-template-columns:repeat(' + p.cols + ',' + p.cellW + 'mm);grid-auto-rows:' + p.cellH + 'mm' +
          ';column-gap:' + p.gapX + 'mm;row-gap:' + p.gapY + 'mm;align-content:start'
        : 'width:' + p.w + 'mm;height:' + p.h + 'mm;padding:' + state.margin + 'mm;gap:' + state.gap + 'mm';
    const pageCls = 'label-page' + (p.exact ? ' exact' : '');

    paper.innerHTML = pages.length
      ? pages.map((page, i) =>
          '<div class="' + pageCls + '" style="' + pageStyle + '">' +
            '<span class="page-tag">' + (i + 1) + ' / ' + pages.length + '쪽</span>' +
            page.map((r) => labelHtml(r, size, p)).join('') +
          '</div>'
        ).join('')
      : '<div class="lv-empty">출력 매수를 1 이상으로 입력하세요</div>';

    const total = seq.length;
    const count = total + '매' + (pages.length ? ' · ' + pages.length + '쪽' : '');
    const countEl = root.querySelector('#lvCount');
    if (countEl) countEl.textContent = count;
    const sizeEl = root.querySelector('#lvSizeHint');
    if (sizeEl) {
      sizeEl.textContent = p.kind === 'roll'
        ? '한 장에 한 매씩 인쇄합니다. 인쇄 대화상자에서 용지 ' + p.w + ' × ' + p.h + 'mm, 여백 없음, 배율 100%로 맞추세요.'
        : p.exact
          ? '스티커 ' + p.cellW + ' × ' + p.cellH + 'mm, A4 한 장에 ' + (p.cols * p.rows) + '칸. 인쇄 대화상자에서 용지 A4, 배율 100%(실제 크기), 여백 없음으로 맞추세요.' +
            (state.format === 'qr' ? '' : ' 이 폭에서는 Code128 막대가 촘촘해져 스캔이 어려울 수 있으니 QR을 권장합니다.')
          : '라벨 ' + size.w.toFixed(1) + ' × ' + size.h.toFixed(1) + 'mm · A4 한 장에 ' + (p.cols * p.rows) + '매';
    }
    const totalEl = root.querySelector('#lvTotal');
    if (totalEl) {
      totalEl.innerHTML = '총 <b>' + total + '</b>매' +
        (cut ? ' <span class="lv-warn">(최대 ' + MAX_LABELS + '매까지만 미리보기)</span>' : '');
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
    const offX = root.querySelector('#lvOffX');
    const offY = root.querySelector('#lvOffY');
    if (offX && doc.activeElement !== offX) offX.value = String(num(state.offX, 0));
    if (offY && doc.activeElement !== offY) offY.value = String(num(state.offY, 0));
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
    if (!PRESETS.some((p) => p.id === state.preset)) state.preset = DEFAULT_SET.preset;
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
