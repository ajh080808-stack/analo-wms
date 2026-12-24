/* analo 입출고 검수
   화면 코드. 데이터는 store.js, 명세 해석은 import.js, 매칭은 parse.js. */

import { createLocalStore, createCloudStore, localDateKey, shipmentKey, itemBelongsToShipment, resolveShipment } from './lib/store.js?v=20261224a';
import { parseItemName, splitTag, norm, resolveProduct, resolveProductScan, scanCandidates, hasHangul, suggestProduct, skuKey, COLORS } from './lib/parse.js?v=20261217l';
import { readFile } from './lib/import.js?v=20261217l';
import { createLabelPrinter } from './lib/labels.js?v=20261218d';
import { kstDateKey, splitShipments, dayState, isActiveToday, isTrackingMissing, isAblyManualOrder, isAblyPackingReady, isAblyPackingWaiting, isAblyTrackingIssued, needsTracking } from './lib/active.js?v=20261217l';
import { dayCloseInfo, closeDay as markDayClosed, openDay as markDayOpen } from './lib/dayclose.js?v=20261217l';
import {
  buildStockWorkbook, parseStockWorkbook, buildApplyItems
} from './lib/stockexcel.js?v=20261217l';
import {
  formatProductName, compareStockOrder,
  stockFilterOptions, pruneStockFilter, filterStockProducts, isStockFilterActive
} from './lib/stockname.js?v=20261218d';
import { channelBadge, channelBadgeHtml } from './lib/channel.js?v=20261217l';
import {
  canDispatch, dispatchChannelLabel, dispatchPlatform, isValidTracking, normalizeTrackingInput
} from './lib/dispatch.js?v=20261219a';
import { buildLogenRows, buildLogenWorkbook, logenFileName, logenTargets, pruneLogenSelection, isLogenTarget } from './lib/logenexcel.js?v=20261217l';
import { parseAblyOrder, ablyProductOptionLabel, ABLY_STORE_ID } from './lib/ably.js?v=20261217l';
import {
  PERMISSION_KEYS, PERMISSION_LABELS, LOCAL_PERMISSIONS,
  createWmsClient, fetchPermissions, loginErrorMessage, forbiddenMessage
} from './lib/auth.js?v=20261217l';
import {
  botSettingsWithDefaults, botActionLabel, botResultLabel, botResultKind, botOrderTail,
  botSummary, countTodayBotActions, sortBotLogsDesc, maxBotLogId, maxShipmentId,
  pickFreshBotLogs, pickFreshShipments, buildBotNotifications, buildShipmentNotification
} from './lib/bot.js?v=20261217l';
import {
  shipmentsToAlerts, logsToAlerts, mergeAlerts, ackAlert, alertHeadline, tabTitle, alertLine,
  alertKindLabel, isSaleKind, saleCount, dispatchRefusalGrade, refusalWarning
} from './lib/salealert.js?v=20261219a';
import {
  intentLabel, riskLabel, draftText, draftBadge, shippingChip, simulate
} from './lib/talktalk.js?v=20261218b';
import {
  syncBlockItems, syncBlockChannelKey, syncBlockChannelLabel, syncBlockShiftText,
  syncBlockConfirmTitle, syncBlockBatchDetail, syncBlockProductName, syncBlockSubline
} from './lib/syncblock.js?v=20261223a';
import {
  FORECAST_STATUS_CHIPS, flagLabel, forecastErrorMessage, fetchForecast, forecastFilterOptions,
  filterForecast, sortForecast, countForecast, dailyChartSvg, stockVsSalesRows, gaugeRows,
  gaugeTone, forecastOrderText, forecastCsv, forecastCsvFileName
} from './lib/forecast.js?v=20261218e';

/* ---------------- 유틸 ---------------- */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}
function pad(n) { return String(n).padStart(2, '0'); }

/* 송장번호가 아직 없는(미등록) 행의 표시값.
   서버가 내려 주는 display_key 가 있으면 그것, 없으면 '미등록-{shipment_id}', 마지막으로 송장번호.
   실제 송장번호가 붙으면 display_key 도 그 송장번호다.
   화면 안에서 송장을 구분하는 키는 shipment_id 우선(shipmentKey)이고,
   스캔·완료 RPC 에는 지금처럼 실제 송장번호(tracking_no)를 넘긴다. */
function shipLabel(ship) {
  if (!ship) return '';
  return ship.display_key || ship.tracking_no
    || (ship.shipment_id != null ? '미등록-' + ship.shipment_id : '');
}
/* 송장번호 자리에 보여 줄 이름.
   송장번호가 아직 없는 에이블리 수동 주문(store_id ABLY%)은 '송장 미발급' 대신 '에이블리' 로 표시한다.
   그 밖의 송장 대기 주문은 기존처럼 '송장 미발급', 송장번호가 있으면 그 번호. */
function trackingText(ship) {
  if (!ship) return '';
  if (isAblyManualOrder(ship)) return '에이블리';
  if (isTrackingMissing(ship)) return '송장 미발급';
  return shipLabel(ship);
}
function todayKey() { return localDateKey(new Date()); }
function fmtTime(v) {
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function fmtDateTime(v) {
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '.' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function fmtFull(v) {
  const d = new Date(v);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}
function isTouch() {
  try { return window.matchMedia('(pointer: coarse)').matches; } catch (e) { return false; }
}
function debounce(fn, ms) {
  let t = null;
  return function () {
    const args = arguments;
    clearTimeout(t);
    t = setTimeout(() => fn.apply(null, args), ms);
  };
}

const ICON = {
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  box: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 8 12 3.5 20.5 8v8L12 20.5 3.5 16V8Z"/><path d="M3.5 8 12 12.6 20.5 8M12 12.6v7.9"/></svg>',
  scan: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7V5.5A1.5 1.5 0 0 1 5.5 4H7M17 4h1.5A1.5 1.5 0 0 1 20 5.5V7M20 17v1.5a1.5 1.5 0 0 1-1.5 1.5H17M7 20H5.5A1.5 1.5 0 0 1 4 18.5V17"/><path d="M7.5 8v8M10.5 8v8M13.5 8v8M16.5 8v8"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11"/></svg>',
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 22 20H2L12 3.5Z"/><path d="M12 9.5v5M12 17.6v.2"/></svg>'
};

/* ---------------- 설정 ---------------- */

const CFG_KEY = 'analo.cfg.v1';
const SET_KEY = 'analo.set.v1';
const META_KEY = 'analo.meta.v1';
const LOGEN_PICK_KEY = 'analo.logen.pick.v1';
const PC_NOTIFY_KEY = 'analo.pcNotify.v1';
const LAST_NOTIFIED_BOT_KEY = 'analo.lastNotified.botLogId';
const LAST_NOTIFIED_SHIP_KEY = 'analo.lastNotified.shipmentId';

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (e) { return fallback; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
}

let cfg = (() => {
  /* 서버 주소와 anon 키는 assets/config.js 고정값만 씁니다.
     예전 버전이 브라우저에 저장해 둔 값은 읽지 않고 한 번 지웁니다. */
  try { localStorage.removeItem(CFG_KEY); } catch (e) {}
  const builtin = window.ANALO_CONFIG || {};
  return {
    url: builtin.url || '',
    key: builtin.key || '',
    batch: builtin.batch || '',
    /* 송장 등록 및 발송처리 API 서버(analo-sync). 비어 있으면 로컬 모드로만 동작한다. */
    syncUrl: builtin.syncUrl || ''
  };
})();
const defaultSettings = {
  sound: true,
  volume: 0.7,
  autoFocus: !isTouch(),
  vibrate: true,
  autoNext: false
};
let settings = Object.assign({}, defaultSettings, readJson(SET_KEY, {}));
function saveSettings() { writeJson(SET_KEY, settings); }

/* ---------------- 상태 ---------------- */

const ST = {
  view: 'outbound',
  store: null,
  storeError: null,
  client: null,
  user: null,
  perms: null,
  accounts: [],
  accountsBusy: false,
  products: [],
  aliases: [],
  shipments: [],
  items: [],
  returns: [],            // 반품 완료 확인 대기( pending ) — 마이그레이션 005
  returnsBusy: null,      // 처리 중인 반품 id (버튼 중복 클릭 방지)
  syncBlocked: [],        // 재고 동기화 급락 보류(BLOCKED) — 마이그레이션 024 (배너·모달)
  syncBlockBusy: false,   // 보류 승인 요청 중
  syncBlockModal: null,   // 열려 있는 보류 내역 모달
  current: null,
  lastScan: null,
  listFilter: 'all',      // all | ready | wait | done | past
  listQuery: '',
  listSort: 'old',
  logenPicked: new Set((() => { const v = readJson(LOGEN_PICK_KEY, []); return Array.isArray(v) ? v : []; })()),   // 로젠 엑셀에 선택한 송장 키(shipmentKey)
  scanMiss: null,         // 목록에 없는 송장을 스캔했을 때의 인라인 안내
  dispatchBusy: false,    // 송장 등록 및 발송처리 진행 중
  dispatchError: '',      // 발송처리 실패 사유(티켓 안 빨간 안내)
  dispatchValue: '',      // 입력 중인 송장번호(재렌더에도 유지)
  day: kstDateKey(),       // 출고 목록 기준일 (한국 시간)
  batch: '',
  stockSearch: '',
  stockSort: 'stockOrder',
  /* 재고 필터: 기종(model) / 색상(color 코드) / 용량(capacity) / 재고 있음만. '' = 전체 */
  stockFilter: { model: '', color: '', capacity: '', inStock: false },
  stockRows: [],
  picked: new Set(),
  expandedSku: null,
  logs: { rows: [], total: 0, page: 0, from: todayKey(), to: todayKey(), type: '', q: '' },
  logsLoading: false,
  recentIn: [],
  importing: false,
  alerts: []              // 🎉 팔렸습니다 알림 — [확인]을 누르기 전까지 지우지 않는다
};

/* 자동 발주·취소 탭과 PC 데스크톱 알림 상태(마이그레이션 012) */
ST.bot = { settings: null, logs: [], loaded: false, busy: false, error: null, sig: '' };

let modalDepth = 0;

/* ---------------- 권한 ---------------- */

function isCloud() { return storeMode() === 'cloud'; }

/* 화면 제한용. 실제 차단은 DB 의 RLS 와 함수가 한다. */
function can(perm) {
  if (!ST.client) return true;        // 로컬 모드
  if (!ST.perms) return false;        // 권한 확인 전
  return !!ST.perms[perm];
}

function requirePerm(perm) {
  if (can(perm)) return true;
  toast(forbiddenMessage(perm), 'err', 4000);
  return false;
}

/* DB 함수가 돌려준 오류를 화면 문구로 */
function rpcErrorText(res) {
  if (!res) return '잠시 후 다시 시도하세요';
  if (res.error === 'forbidden') return forbiddenMessage(res.need);
  if (res.error === 'exception') return res.message || '처리하지 못했습니다';
  const map = {
    unknown_tracking: '운송장을 찾을 수 없습니다',
    tracking_missing: '송장번호가 아직 없습니다',
    already_completed: '이미 처리된 송장입니다',
    item_not_found: '품목을 찾을 수 없습니다',
    over_qty: '수량을 초과했습니다',
    unknown_sku: '상품을 찾을 수 없습니다',
    zero_qty: '수량을 입력하세요'
  };
  return map[res.error] || String(res.error || '잠시 후 다시 시도하세요');
}

const PERM_TABS = { outbound: 'can_outbound', bot: 'can_outbound', talktalk: 'can_outbound', forecast: 'can_outbound', inbound: 'can_inbound', accounts: 'is_admin' };

function viewAllowed(view) {
  const need = PERM_TABS[view];
  return need ? can(need) : true;
}

function firstAllowedView() {
  const order = ['outbound', 'bot', 'talktalk', 'forecast', 'inbound', 'stock', 'logs', 'accounts', 'settings'];
  for (let i = 0; i < order.length; i++) if (viewAllowed(order[i])) return order[i];
  return 'settings';
}

/* data-perm 이 붙은 요소는 권한이 없으면 감춘다. data-perm2 는 함께 필요한 권한. */
function applyPermissions() {
  $$('[data-perm]').forEach((el) => {
    let show = can(el.dataset.perm);
    if (show && el.dataset.perm2) show = can(el.dataset.perm2);
    el.hidden = !show;
  });
}


const labelPrinter = createLabelPrinter({ toast: (m, k, ms) => toast(m, k, ms) });

/* ---------------- 소리와 피드백 ---------------- */

let audioCtx = null;
function getAudio() {
  if (!audioCtx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
  }
  if (audioCtx.state === 'suspended') { audioCtx.resume().catch(() => {}); }
  return audioCtx;
}
function tone(freq, at, dur, type, gain) {
  const ctx = getAudio();
  if (!ctx || !settings.sound) return;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  const vol = Math.max(0, Math.min(1, Number(settings.volume)));
  osc.type = type || 'sine';
  osc.frequency.setValueAtTime(freq, at);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, (gain || 0.2) * vol), at + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  osc.connect(g).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + dur + 0.02);
}
function sndOk() {
  const ctx = getAudio();
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(880, t, 0.1, 'triangle', 0.22);
  tone(1318.5, t + 0.09, 0.16, 'triangle', 0.2);
}
function sndComplete() {
  const ctx = getAudio();
  if (!ctx) return;
  const t = ctx.currentTime;
  tone(784, t, 0.1, 'triangle', 0.2);
  tone(1046.5, t + 0.08, 0.1, 'triangle', 0.2);
  tone(1568, t + 0.17, 0.22, 'triangle', 0.2);
}
function sndErr() {
  const ctx = getAudio();
  if (!ctx) return;
  const t = ctx.currentTime;
  [0, 0.22].forEach((offset, i) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const vol = Math.max(0, Math.min(1, Number(settings.volume)));
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(190, t + offset);
    osc.frequency.exponentialRampToValueAtTime(120, t + offset + 0.16);
    g.gain.setValueAtTime(0.0001, t + offset);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.22 * vol), t + offset + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + offset + (i === 1 ? 0.3 : 0.17));
    osc.connect(g).connect(ctx.destination);
    osc.start(t + offset);
    osc.stop(t + offset + 0.34);
  });
}
function buzz(pattern) {
  if (!settings.vibrate) return;
  if (navigator.vibrate) { try { navigator.vibrate(pattern); } catch (e) {} }
}

let flashTimer = null;
function flash(kind, title, sub, ms) {
  const el = $('#flash');
  if (!el) return;
  el.className = 'flash show ' + kind;
  el.innerHTML = '<div><div class="flash-title">' + esc(title) + '</div>' +
    (sub ? '<div class="flash-sub">' + esc(sub) + '</div>' : '') + '</div>';
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    el.className = 'flash out ' + kind;
    setTimeout(() => { if (el.className.indexOf('out') !== -1) { el.className = 'flash'; el.innerHTML = ''; } }, 260);
  }, ms || 1000);
}
function flashOk(title, sub) { flash('ok', title, sub, 850); sndOk(); buzz(25); }
function flashErr(title, sub) { flash('err', title, sub, 1700); sndErr(); buzz([90, 60, 90]); }

function toast(message, kind, ms) {
  const wrap = $('#toastWrap');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = message;
  wrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .2s'; }, ms || 2600);
  setTimeout(() => el.remove(), (ms || 2600) + 250);
}

/* ---------------- 모달 ---------------- */

function openModal(opts) {
  modalDepth++;
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  const size = opts.size ? ' ' + opts.size : '';
  back.innerHTML =
    '<div class="modal' + size + '" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><div><div class="modal-title">' + esc(opts.title || '') + '</div>' +
        (opts.sub ? '<div class="modal-sub">' + esc(opts.sub) + '</div>' : '') +
      '</div><button class="modal-x" aria-label="닫기">' + ICON.x + '</button></div>' +
      '<div class="modal-body"></div>' +
      '<div class="modal-foot"></div>' +
    '</div>';
  const bodyEl = $('.modal-body', back);
  if (typeof opts.body === 'string') bodyEl.innerHTML = opts.body;
  else if (opts.body) bodyEl.appendChild(opts.body);
  const footEl = $('.modal-foot', back);
  if (opts.footer) {
    if (typeof opts.footer === 'string') footEl.innerHTML = opts.footer;
    else footEl.appendChild(opts.footer);
  } else { footEl.remove(); }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    back.remove();
    modalDepth = Math.max(0, modalDepth - 1);
    if (opts.onClose) opts.onClose();
    setTimeout(focusScan, 30);
    /* 모달이 열린 동안 미뤄 둔 자동 폴링 렌더가 있으면 닫힌 뒤 반영한다 */
    setTimeout(flushPendingRender, 50);
  };
  $('.modal-x', back).addEventListener('click', close);
  back.addEventListener('mousedown', (e) => { if (e.target === back && opts.dismissible !== false) close(); });
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && opts.dismissible !== false) { e.stopPropagation(); close(); }
  });
  $('#modalRoot').appendChild(back);
  const firstInput = $('input,select,textarea', bodyEl);
  if (firstInput && opts.autofocus !== false && !isTouch()) setTimeout(() => { try { firstInput.focus(); } catch (e) {} }, 40);
  return { el: back, body: bodyEl, foot: footEl, close: close };
}

function confirmModal(opts) {
  return new Promise((resolve) => {
    const m = openModal({
      title: opts.title,
      sub: opts.sub || '',
      size: 'narrow',
      body: '<p class="muted">' + esc(opts.message || '') + '</p>' +
        (opts.detail ? '<div class="' + (opts.danger ? 'error-box' : 'warn-box') + '">' + esc(opts.detail) + '</div>' : ''),
      footer: '<button class="btn" data-cancel>취소</button><button class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-ok>' + esc(opts.okText || '확인') + '</button>',
      autofocus: false,
      onClose: () => { if (!done) resolve(false); }
    });
    let done = false;
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    $('[data-ok]', m.el).addEventListener('click', () => finish(true));
    $('[data-cancel]', m.el).addEventListener('click', () => finish(false));
    m.el.addEventListener('mousedown', (e) => { if (e.target === m.el) finish(false); });
  });
}

/* ---------------- 데이터 ---------------- */

function makeStore() {
  const syncUrl = (cfg && cfg.syncUrl) || '';
  if (cfg && cfg.url && cfg.key && window.supabase) {
    return createCloudStore(cfg.url, cfg.key, {
      client: ST.client,
      syncUrl: syncUrl,
      getToken: async () => {
        if (!ST.client) return '';
        try {
          const res = await ST.client.auth.getSession();
          return (res && res.data && res.data.session && res.data.session.access_token) || '';
        } catch (e) { return ''; }
      }
    });
  }
  return createLocalStore({ syncUrl: syncUrl });
}

function applySnapshot(snap) {
  ST.products = snap.products || [];
  ST.aliases = snap.aliases || [];
  ST.shipments = snap.shipments || [];
  ST.items = snap.items || [];
  ST.returns = snap.returns || [];
  /* 첫 로드(기준선 설정 전)에는 알림을 띄우지 않는다. 이후에 새 shipment_id 가 보이면 PC 알림. */
  if (botBaselineReady) notifyNewShipments(ST.shipments);
}

async function initStore() {
  try {
    ST.store = makeStore();
    const snap = await ST.store.load();
    applySnapshot(snap);
    ST.store.onChange(async () => {
      applySnapshot(ST.store.snapshot());
      if (ST.current) {
        /* 같은 송장의 최신 상태만 갈아끼운다. 입력 중·모달 중에 작업 중인 티켓이 사라지지 않게 한다. */
        const fresh = await ST.store.getShipment(ST.current.shipment);
        if (fresh && fresh.shipment) ST.current = fresh;
        else if (!isProtectedInteraction()) ST.current = null;
      }
      requestQuietRender();
      if (ST.view === 'logs') { refreshLogs().catch(() => {}); }
    });
    ST.storeError = null;
    setConn(storeMode());
  } catch (e) {
    ST.storeError = e;
    setConn('off');
    renderStoreError(e);
  }
  renderCurrentView();
  /* 봇 설정·처리 내역 첫 로드. 기준선을 잡고(알림 0), 그 뒤부터 새 내역·새 주문만 알린다. */
  botBaselineReady = false;
  await loadBot(false);
  if (!botBaselineReady) primeNotifyBaseline();
  renderBotPanel();
  /* 재고 동기화 보류(BLOCKED) 배너 — 로그인 직후 첫 조회 */
  await refreshSyncBlocked();
}

function storeMode() { return ST.store ? ST.store.mode : 'off'; }

function setConn(mode) {
  const chip = $('#connChip');
  const chip2 = $('#connChip2');
  const label = mode === 'cloud' ? '연동 정상' : mode === 'local' ? '로컬 모드' : '연결 오류';
  [chip, chip2].forEach((el) => {
    if (!el) return;
    el.className = 'conn-chip ' + (mode === 'cloud' ? 'cloud' : mode === 'local' ? 'local' : 'off');
    el.textContent = label;
    el.title = mode === 'cloud' ? 'Supabase 실시간 연결' : mode === 'local' ? '이 브라우저에만 저장' : '연결을 확인하세요';
  });
  const modeInfo = $('#modeInfo');
  if (modeInfo) modeInfo.textContent = mode === 'cloud' ? 'Supabase 실시간' : mode === 'local' ? '로컬 저장' : '오류';
  const storeInfo = $('#storeInfo');
  if (storeInfo) storeInfo.textContent = mode === 'cloud' ? (cfg.url || '').replace('https://', '') : '이 브라우저 (localStorage)';
}

async function reload() {
  if (!ST.store) return;
  const snap = await ST.store.load();
  applySnapshot(snap);
}

/* ---------------- 자동 발주·취소 봇 패널 + PC 데스크톱 알림 (마이그레이션 012) ----------------
   - 서버(analo-sync)가 20초마다 켜진 토글대로 발주확인·취소승인을 하고 결과를 bot_action_logs 에 남긴다.
   - 화면은 20초 폴링·visibilitychange 에서 새 shipments(새 주문)와 새 bot_action_logs 를 감지해
     소리 없는(silent:true) PC Notification 을 띄운다. 첫 로드에는 절대 띄우지 않는다(기준선 스냅샷). */

let botBaselineReady = false;
let botLastSeenLogId = 0;
let botLastSeenShipmentId = 0;
let botWatchTimer = null;

function primeNotifyBaseline() {
  botLastSeenLogId = maxBotLogId(ST.bot.logs);
  botLastSeenShipmentId = maxShipmentId(ST.shipments);
  botBaselineReady = true;
}

function pcNotifyPref() {
  try { return localStorage.getItem(PC_NOTIFY_KEY) === '1'; } catch (e) { return false; }
}
function notificationsSupported() {
  return typeof window !== 'undefined' && ('Notification' in window) && window.isSecureContext !== false;
}
function notificationsAllowed() {
  return notificationsSupported() && pcNotifyPref() && Notification.permission === 'granted';
}
function paintPcNotifyButton() {
  const btn = $('#btnPcNotify');
  if (!btn) return;
  if (!notificationsSupported()) { btn.hidden = true; return; }
  btn.hidden = false;
  const perm = Notification.permission;
  if (pcNotifyPref() && perm === 'granted') {
    btn.className = 'pc-notify-btn on';
    btn.textContent = 'PC 알림 켜짐';
    btn.title = '새 주문과 자동 처리 결과를 소리 없이 PC로 알려 주고 있습니다. 누르면 끕니다.';
  } else if (perm === 'denied') {
    btn.className = 'pc-notify-btn blocked';
    btn.textContent = 'PC 알림 차단됨';
    btn.title = '브라우저 주소창 왼쪽 자물쇠 → 알림 → 허용으로 바꾼 뒤 새로고침하세요';
  } else {
    btn.className = 'pc-notify-btn';
    btn.textContent = 'PC 알림 켜기';
    btn.title = '새 주문과 자동 처리 결과를 소리 없이 PC 화면으로 알려줍니다';
  }
}
async function togglePcNotify() {
  if (!notificationsSupported()) { toast('이 브라우저는 PC 알림을 지원하지 않습니다', 'err', 3600); return; }
  if (pcNotifyPref() && Notification.permission === 'granted') {
    try { localStorage.setItem(PC_NOTIFY_KEY, '0'); } catch (e) {}
    paintPcNotifyButton();
    toast('PC 알림을 껐습니다', 'ok', 2000);
    return;
  }
  if (Notification.permission === 'denied') {
    paintPcNotifyButton();
    toast('브라우저 주소창 왼쪽 자물쇠 → 알림 → 허용으로 바꾼 뒤 새로고침해 주세요', 'err', 5600);
    return;
  }
  let perm = Notification.permission;
  if (perm !== 'granted') {
    try { perm = await Notification.requestPermission(); } catch (e) { perm = Notification.permission; }
  }
  if (perm === 'granted') {
    try { localStorage.setItem(PC_NOTIFY_KEY, '1'); } catch (e) {}
    paintPcNotifyButton();
    toast('PC 알림을 켰습니다. 새 주문과 자동 처리 결과를 소리 없이 알려 드립니다', 'ok', 3600);
  } else {
    paintPcNotifyButton();
    toast('PC 알림 권한이 허용되지 않았습니다. 주소창 왼쪽 자물쇠 → 알림 → 허용으로 바꿔 주세요', 'err', 5600);
  }
}
/* PC 데스크톱 알림.
   사용자가 알림을 클릭하거나 X 를 누를 때까지 윈도우 알림이 몇 초 만에 사라지지 않도록
   requireInteraction: true 로 띄우고(소리는 계속 silent), 클릭하면 이 창으로 초점을 옮긴다.
   requireInteraction 을 받지 않는 브라우저는 옵션을 뺀 기본 알림으로 한 번 더 시도한다. */
function showDesktopNotification(n) {
  if (!n || !notificationsAllowed()) return false;
  const base = {
    body: n.body || '',
    silent: true,
    icon: 'assets/icon.svg',
    tag: n.tag || undefined
  };
  const attach = (note) => {
    if (!note || typeof note !== 'object') return note;
    try {
      note.onclick = () => {
        try { note.close(); } catch (e) {}
        focusFromNotification(n);
      };
    } catch (e) { /* onclick 을 못 붙이는 환경은 클릭만 무시 */ }
    return note;
  };
  try {
    attach(new Notification(n.title, Object.assign({}, base, { requireInteraction: true })));
    return true;
  } catch (e) {
    /* requireInteraction 미지원 폴백 */
    try {
      attach(new Notification(n.title, base));
      return true;
    } catch (e2) { return false; }
  }
}
/* 알림 클릭 → 이 창으로 초점 + 해당 화면으로 이동 */
function focusFromNotification(n) {
  try { window.focus(); } catch (e) {}
  const view = (n && n.view) || 'outbound';
  if (viewAllowed(view) && ST.view !== view) setView(view);
  renderSaleAlerts();
}
function readSharedId(key) {
  try { return Number(localStorage.getItem(key) || '0') || 0; } catch (e) { return 0; }
}
function writeSharedId(key, value) {
  try { localStorage.setItem(key, String(value)); } catch (e) {}
}
function notifyNewBotLogs(logs) {
  const fresh = pickFreshBotLogs(logs, botLastSeenLogId);
  if (!fresh.length) return;
  const top = maxBotLogId(fresh);
  botLastSeenLogId = Math.max(botLastSeenLogId, top);
  /* 화면 안 알림은 다른 탭이 먼저 알렸어도 이 탭에서 확인해야 하므로 공유 id 와 상관없이 쌓는다. */
  pushAlerts(logsToAlerts(fresh));
  if (!notificationsAllowed()) return;
  // 여러 탭이 열려 있으면 이미 다른 탭이 알린 id 는 다시 띄우지 않는다.
  if (top <= readSharedId(LAST_NOTIFIED_BOT_KEY)) return;
  const notes = buildBotNotifications(fresh);
  let sent = 0;
  notes.forEach((n) => { if (showDesktopNotification(Object.assign({ view: 'bot' }, n))) sent += 1; });
  if (sent > 0) writeSharedId(LAST_NOTIFIED_BOT_KEY, top);
}
function notifyNewShipments(shipments) {
  const fresh = pickFreshShipments(shipments, botLastSeenShipmentId);
  if (!fresh.length) return;
  const top = maxShipmentId(fresh);
  botLastSeenShipmentId = Math.max(botLastSeenShipmentId, top);
  /* 새 주문은 화면 안 '🎉 팔렸습니다!' 알림으로 쌓아 둔다(확인 전까지 안 사라짐). */
  pushAlerts(shipmentsToAlerts(fresh, ST.items, ST.products));
  if (!notificationsAllowed()) return;
  if (top <= readSharedId(LAST_NOTIFIED_SHIP_KEY)) return;
  const note = buildShipmentNotification(fresh);
  if (note && showDesktopNotification(Object.assign({ view: 'outbound' }, note))) writeSharedId(LAST_NOTIFIED_SHIP_KEY, top);
}

/* ---------------- 🎉 팔렸습니다! 화면 안 알림 ----------------
   새 주문과 자동 처리 결과를 화면 위에 크게 띄우고, 사용자가 [확인]을 누르기 전까지 지우지 않는다.
   - 자동으로 사라지는 타이머를 두지 않는다(브라우저 알림도 requireInteraction 으로 남긴다)
   - 여러 건이 오면 목록으로 쌓이고, 머리글은 'N건 팔렸습니다!'
   - 미확인 알림이 있는 동안 탭 제목을 [🔔 새 주문 N건!] 로 바꾼다 */

const BASE_TITLE = document.title || 'analo 입출고 검수';

function pushAlerts(incoming) {
  if (!incoming || !incoming.length) return;
  ST.alerts = mergeAlerts(ST.alerts, incoming);
  renderSaleAlerts();
}

function alertChannelHtml(a) {
  if (!a || !a.channelKey) return '';
  return '<span class="ch ' + esc(a.channelKey) + '">' + esc(a.channelLabel || '') + '</span>';
}

function renderSaleAlerts() {
  const box = $('#saleAlert');
  const list = ST.alerts || [];
  document.title = tabTitle(list, BASE_TITLE);
  if (!box) return;
  if (!list.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const head = alertHeadline(list);
  const saleN = saleCount(list);
  const rows = list.map((a) => {
    const color = a.color || 'sale';
    /* 큰줄은 상품명, 아래줄은 수하인·주문 끝자리. 품목명이 없으면(자동 처리 결과) 한 줄 요약을 쓴다. */
    const bits = [];
    if (a.recipient) bits.push(a.recipient);
    if (a.orderTail) bits.push('주문 끝자리 ' + a.orderTail);
    const big = a.itemLabel || (a.note ? alertKindLabel(a.kind) : '') || '새 주문';
    const sub = a.itemLabel ? bits.join(' · ') : alertLine(a);
    return '<li class="sale-row ' + esc(color) + '" data-sale-key="' + esc(a.key) + '">' +
      '<div class="sale-row-body">' +
        '<div class="sale-row-top">' +
          alertChannelHtml(a) +
          '<span class="sale-kind ' + esc(color) + '">' + esc(isSaleKind(a.kind) ? (a.autoConfirmed ? '발주확인 완료' : '팔렸습니다') : alertKindLabel(a.kind)) + '</span>' +
          (a.qty > 0 ? '<span class="sale-qty">' + esc(a.qty) + '개</span>' : '') +
          (a.at ? '<span class="sale-at mono">' + esc(a.at) + '</span>' : '') +
        '</div>' +
        '<div class="sale-row-item">' + esc(big) + '</div>' +
        (sub ? '<div class="sale-row-sub">' + esc(sub) + '</div>' : '') +
        (a.note && a.itemLabel ? '<div class="sale-row-note">' + esc(a.note) + '</div>' : '') +
      '</div>' +
      '<button class="btn small sale-ack" type="button" data-sale-ack="' + esc(a.key) + '" aria-label="이 알림 확인">확인</button>' +
    '</li>';
  }).join('');
  box.hidden = false;
  box.innerHTML =
    '<div class="sale-card' + (saleN ? '' : ' calm') + '" role="alertdialog" aria-label="새 주문 알림">' +
      '<div class="sale-head">' +
        '<div class="sale-head-text">' +
          '<div class="sale-title">' + esc(head.title) + '</div>' +
          '<div class="sale-sub">' + esc(head.sub) + '</div>' +
        '</div>' +
      '</div>' +
      '<ul class="sale-rows">' + rows + '</ul>' +
      '<div class="sale-foot">' +
        '<span class="sale-foot-note">확인을 눌러야 사라집니다</span>' +
        '<button class="btn sale-ack-all" type="button" data-sale-ack-all>모두 확인 (' + list.length + ')</button>' +
      '</div>' +
    '</div>';
}

function acknowledgeSaleAlert(key) {
  if (!key) return;
  ST.alerts = ackAlert(ST.alerts, key);
  renderSaleAlerts();
  sndOk();
}
function acknowledgeAllSaleAlerts() {
  if (!(ST.alerts || []).length) return;
  ST.alerts = [];
  renderSaleAlerts();
  sndOk();
}
function bindSaleAlerts() {
  const box = $('#saleAlert');
  if (!box) return;
  box.addEventListener('click', (e) => {
    const one = e.target.closest('[data-sale-ack]');
    if (one) { acknowledgeSaleAlert(one.dataset.saleAck); return; }
    if (e.target.closest('[data-sale-ack-all]')) acknowledgeAllSaleAlerts();
  });
  renderSaleAlerts();
}

/* 발송처리 거절 — 서버가 내려준 refusal_code 로만 경고 등급을 고른다(문자열 매칭 없음).
   - discard(canceled·returned) : 빨간 '송장 폐기' 모달
   - partial(partial_canceled)   : 부분 취소 안내 모달(전체 송장 폐기 금지)
   - hold(payment_waiting·not_confirmed·exchange·claim·error) : 일반 보류 알림(폐기 금지, 상태 확인 후 재시도)
   2026-12-19: 안내문의 '취소' 글자만 보고 폐기 경고를 띄우던 오작동을 고치면서 문자열 판정을 없앴다. */
function showDispatchRefusal(ship, message, code) {
  const w = refusalWarning(code);
  if (!w) return null;
  const discard = w.grade === 'discard';
  const cls = discard ? 'refuse' : (w.grade === 'partial' ? 'partial' : 'hold');
  if (discard) { sndErr(); buzz([140, 70, 140]); }
  else { buzz([60, 40, 60]); }
  const tail = botOrderTail(ship && ship.order_no);
  const who = (ship && ship.recipient) || '수하인 없음';
  const badge = channelBadge(ship);
  pushAlerts([{
    key: 'refused:' + String(ship && ship.shipment_id != null ? ship.shipment_id : (ship && ship.order_no) || ''),
    kind: w.kind,
    color: w.color,
    at: fmtTime(new Date()),
    channelKey: (badge && badge.key) || '',
    channelLabel: (badge && badge.label) || '',
    recipient: who,
    orderTail: tail,
    itemLabel: w.alertText,
    qty: 0,
    note: w.title.replace(/^[^\s]+\s+/, '') + ' — ' + message
  }]);
  const m = openModal({
    title: w.title,
    sub: who + (tail ? ' · 주문 끝자리 ' + tail : ''),
    size: 'narrow',
    body: '<div class="' + cls + '-warn">' +
        '<div class="' + cls + '-big">' + esc(w.sub) + '</div>' +
        '<p class="' + cls + '-detail">' + esc(w.detail) + '</p>' +
        '<div class="' + cls + '-server">쇼핑몰 응답: ' + esc(message) + '</div>' +
      '</div>',
    footer: '<span class="spacer"></span><button class="btn ' + (discard ? 'danger' : 'primary') + '" type="button" data-ok>' + (discard ? '확인했습니다' : '확인') + '</button>',
    dismissible: true
  });
  m.foot.addEventListener('click', (e) => { if (e.target.closest('[data-ok]')) m.close(); });
  return m;
}
async function loadBot(allowNotify) {
  if (!ST.store || typeof ST.store.loadBot !== 'function') return;
  try {
    const res = await ST.store.loadBot();
    ST.bot.settings = res.settings ? botSettingsWithDefaults(res.settings) : null;
    ST.bot.logs = sortBotLogsDesc(res.logs || []);
    ST.bot.loaded = true;
    ST.bot.error = null;
    if (allowNotify && botBaselineReady) {
      notifyNewBotLogs(ST.bot.logs);
    } else if (!botBaselineReady) {
      botLastSeenLogId = maxBotLogId(ST.bot.logs);
    }
    /* 변경이 없으면 DOM 을 다시 그리지 않는다(폴링 깜빡임 0) */
    const sig = botPanelSignature();
    if (sig !== ST.bot.sig) { ST.bot.sig = sig; renderBotPanel(); }
  } catch (e) {
    ST.bot.error = e;
    ST.bot.sig = '';
    renderBotPanel();
  }
}
function botPanelSignature() {
  const s = ST.bot.settings || null;
  const logs = (ST.bot.logs || []).slice(0, 30).map((l) => [l && l.id, l && l.status, l && l.action_type, l && l.created_at, l && (l.item_summary || l.message)].join(':'));
  return JSON.stringify([
    s && s.auto_confirm_enabled, s && s.auto_cancel_enabled, s && s.ntfy_enabled, s && s.updated_at,
    logs, ST.bot.error ? (ST.bot.error.message || 'error') : ''
  ]);
}
function renderBotPanel() {
  const panel = $('#botPanel');
  if (!panel) return;
  const s = ST.bot.settings;
  const logs = ST.bot.logs || [];
  const sumEl = $('#botSum');
  const dot = $('#botDot');
  if (sumEl) sumEl.textContent = s ? botSummary(s) : (ST.bot.error ? '설정을 불러오지 못했습니다' : '불러오는 중');
  const active = !!(s && (s.auto_confirm_enabled || s.auto_cancel_enabled));
  if (dot) dot.className = 'bot-dot' + (active ? ' on' : '');
  panel.classList.toggle('is-on', active);
  panel.classList.toggle('busy', !!ST.bot.busy);
  /* 상단·하단 '자동 발주' 탭의 상태 점: 발주·취소 중 하나라도 ON 이면 초록 */
  ['#tabBotDot', '#tabBotDotM'].forEach((sel) => {
    const d = $(sel);
    if (d) d.className = 'tab-dot' + (active ? ' on' : '');
  });
  $$('.tab[data-view="bot"], .tabbtn[data-view="bot"]').forEach((tab) => {
    tab.title = '자동 발주 — ' + (s ? botSummary(s) : (ST.bot.error ? '상태를 불러오지 못했습니다' : '상태 불러오는 중'));
  });
  const counts = countTodayBotActions(logs, kstDateKey(), kstDateKey);
  const todayEl = $('#botToday');
  if (todayEl) todayEl.textContent = '오늘 자동 발주 ' + counts.confirm + '건 · 자동 취소 ' + counts.cancel + '건';
  const sc = s || botSettingsWithDefaults(null);
  [['#botAutoConfirm', 'auto_confirm_enabled'], ['#botAutoCancel', 'auto_cancel_enabled'], ['#botNtfy', 'ntfy_enabled']].forEach(([sel, key]) => {
    const el = $(sel);
    if (el) { el.checked = !!sc[key]; el.disabled = !!ST.bot.busy; }
  });
  const logsEl = $('#botLogs');
  const metaEl = $('#botLogsMeta');
  if (metaEl) metaEl.textContent = logs.length ? '최근 ' + Math.min(logs.length, 30) + '건' : '';
  if (!logsEl) return;
  if (ST.bot.error) {
    logsEl.innerHTML = '<li class="bot-empty">' + esc(ST.bot.error.message || '처리 내역을 불러오지 못했습니다') + '</li>';
    return;
  }
  const shown = logs.filter((l) => l && l.status !== 'IN_PROGRESS').slice(0, 30);
  if (!shown.length) {
    logsEl.innerHTML = '<li class="bot-empty">아직 자동 처리 내역이 없습니다</li>';
    return;
  }
  logsEl.innerHTML = shown.map((l) => {
    const type = String(l.action_type || '');
    const cls = type === 'AUTO_CONFIRM' ? 'confirm' : type === 'AUTO_CANCEL' ? 'cancel'
      : (type === 'AUTO_CANCEL_SKIPPED' ? 'skip' : 'error');
    const tail = botOrderTail(l.product_order_id);
    const main = l.item_summary || l.message || (tail ? '주문 끝자리 ' + tail : '-');
    const result = botResultLabel(l.status);
    const kind = botResultKind(l.status);
    const tailHtml = (tail && String(l.item_summary || '').indexOf(tail) === -1)
      ? '<span class="bot-log-tail">주문 끝자리 ' + esc(tail) + '</span>' : '';
    return '<li class="bot-log-row">' +
      '<span class="bot-log-time mono">' + esc(fmtTime(l.created_at)) + '</span>' +
      '<span class="bot-badge ' + cls + '">' + esc(botActionLabel(type)) + '</span>' +
      '<span class="bot-log-main">' + esc(main) + tailHtml + '</span>' +
      '<span class="bot-result ' + kind + '">' + esc(result) + '</span>' +
      '</li>';
  }).join('');
}
async function onBotSwitchChange(key, checked) {
  if (!requirePerm('can_outbound')) { renderBotPanel(); return; }
  if (ST.bot.busy || !ST.store || typeof ST.store.setBotSettings !== 'function') { renderBotPanel(); return; }
  const cur = ST.bot.settings || botSettingsWithDefaults(null);
  if (!!cur[key] === !!checked) return;
  const labelMap = { auto_confirm_enabled: '자동 발주확인', auto_cancel_enabled: '자동 취소승인', ntfy_enabled: '휴대폰 알림' };
  const label = labelMap[key] || key;
  if (checked) {
    const ok = await confirmModal({
      title: label + ' 켜기',
      message: key === 'ntfy_enabled'
        ? '휴대폰(ntfy) 알림을 켭니다. 발주확인·취소승인·보류 결과를 휴대폰으로 받습니다.'
        : '서버가 네이버 주문을 자동으로 ' + (key === 'auto_confirm_enabled' ? '발주확인' : '취소승인') + '합니다. PC 24H 봇이 꺼져 있는지 확인하세요.',
      okText: '켜기'
    });
    if (!ok) { renderBotPanel(); return; }
  }
  ST.bot.busy = true;
  renderBotPanel();
  try {
    const patch = {}; patch[key] = !!checked;
    const res = await ST.store.setBotSettings(patch);
    if (res && res.ok === false) {
      toast(rpcErrorText(res), 'err', 5200);
    } else if (res) {
      ST.bot.settings = botSettingsWithDefaults(Object.assign({}, cur, {
        auto_confirm_enabled: res.auto_confirm_enabled,
        auto_cancel_enabled: res.auto_cancel_enabled,
        ntfy_enabled: res.ntfy_enabled,
        updated_at: res.updated_at
      }));
      toast(label + (checked ? ' 켬' : ' 끔'), 'ok', 1800);
    }
    await loadBot(false);
  } catch (e) {
    toast((e && e.message) ? e.message : '설정을 저장하지 못했습니다', 'err', 5200);
  } finally {
    ST.bot.busy = false;
    renderBotPanel();
  }
}
function bindBotUI() {
  const bind = (sel, key) => {
    const el = $(sel);
    if (el) el.addEventListener('change', (e) => { onBotSwitchChange(key, e.target.checked); });
  };
  bind('#botAutoConfirm', 'auto_confirm_enabled');
  bind('#botAutoCancel', 'auto_cancel_enabled');
  bind('#botNtfy', 'ntfy_enabled');
  const btn = $('#btnPcNotify');
  if (btn) btn.addEventListener('click', togglePcNotify);
  paintPcNotifyButton();
  renderBotPanel();
}
/* ---------------- 20초 자동 폴링 · Realtime 재연결 (2026-12-24) ----------------
   2026-12-24: Realtime WebSocket 하나에만 기대다 보니 탭이 잠들거나 네트워크가 끊기거나
   JWT 가 갱신되면 F5 전까지 새 주문이 안 뜨는 일이 있었다. 그래서
   · 20초마다 store.pollRefresh() 로 다시 읽는다(클라우드·탭이 보일 때만). 시그니처가 바뀐 경우에만 emit → 화면 반영.
   · 새 '송장 대기(pending)' 송장이 생긴 경우에만 조용한 토스트 1회('새 주문 N건 들어왔어요').
   · 탭 복귀(visibilitychange)·포커스·온라인·토큰 갱신 때 즉시 따라잡고, Realtime 채널이 끊겼으면 재구독한다.
   · 연속 3회 실패하면 콘솔 경고 + 상단 연결 칩만 '재연결 중…' 으로 바꾸고, 성공하면 되돌린다. */
let pollInFlight = false;
let pollFailCount = 0;
let pollReconnecting = false;
let focusPollTimer = null;
let pendingQuietRender = false;

function pollNow() {
  if (document.visibilityState === 'hidden') return Promise.resolve(null);
  return botQuietRefresh();
}
function notePollSuccess() {
  pollFailCount = 0;
  if (pollReconnecting) { pollReconnecting = false; setConn(storeMode()); }
}
function paintReconnecting() {
  ['#connChip', '#connChip2'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.className = 'conn-chip reconnecting';
    el.textContent = '재연결 중…';
    el.title = '서버에 다시 연결하고 있습니다';
  });
}
function notePollFailure(err) {
  pollFailCount += 1;
  if (pollFailCount < 3) return;
  if (!pollReconnecting) {
    pollReconnecting = true;
    try { console.warn('[analo-wms] 폴링 ' + pollFailCount + '회 연속 실패 — 재연결 중…', err && err.message ? err.message : err); } catch (e) {}
  }
  paintReconnecting();
}
/* 타이핑 중인 입력값·포커스를 뺏지 않기 위한 재렌더 보호.
   스캔 입력창(#scanInput·#inScanInput)은 재렌더 대상 밖이라 늘 그대로 둔다.
   모달이 열려 있거나 다른 입력창에 포커스가 있으면 렌더를 미뤄 두고, 빠져나가면(blur·모달 닫힘) 그때 반영한다. */
function isProtectedInteraction() {
  if (modalDepth > 0) return true;
  const ae = document.activeElement;
  if (!ae || ae === document.body) return false;
  const tag = String(ae.tagName || '').toUpperCase();
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable;
  if (!typing) return false;
  if (ae.id === 'scanInput' || ae.id === 'inScanInput') return false;
  return true;
}
function requestQuietRender() {
  if (isProtectedInteraction()) { pendingQuietRender = true; return false; }
  pendingQuietRender = false;
  renderCurrentView(true);
  return true;
}
function flushPendingRender() {
  if (!pendingQuietRender || isProtectedInteraction()) return;
  pendingQuietRender = false;
  renderCurrentView(true);
}
function checkRealtimeHealth(force) {
  if (!ST.store || typeof ST.store.checkRealtime !== 'function') return;
  try { ST.store.checkRealtime(!!force); } catch (e) {}
}

async function botQuietRefresh() {
  if (pollInFlight || !ST.store || document.visibilityState === 'hidden') return;
  pollInFlight = true;
  try {
    if (storeMode() === 'cloud' && typeof ST.store.pollRefresh === 'function') {
      const res = await ST.store.pollRefresh();
      notePollSuccess();
      /* 바뀐 게 있을 때만 저장소가 emit → onChange → 재렌더. 새 pending 송장만 조용히 알린다. */
      const fresh = res && res.changed && Array.isArray(res.newPending) ? res.newPending.length : 0;
      if (fresh > 0) toast('새 주문 ' + fresh + '건 들어왔어요', 'ok', 3200);
    }
    await loadBot(true);
  } catch (e) {
    notePollFailure(e);
  } finally {
    pollInFlight = false;
    flushPendingRender();
  }
  /* 기존 20초 폴링에 얹어 보류 건수도 다시 센다(가벼운 RPC 하나) */
  refreshSyncBlocked();
}
function startBotWatch() {
  if (botWatchTimer) clearInterval(botWatchTimer);
  botWatchTimer = setInterval(botQuietRefresh, 20000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    pollNow();
    checkRealtimeHealth(false);
  });
  window.addEventListener('online', () => { pollNow(); checkRealtimeHealth(true); });
  window.addEventListener('focus', () => {
    clearTimeout(focusPollTimer);
    focusPollTimer = setTimeout(() => { pollNow(); checkRealtimeHealth(false); }, 400);
  });
  document.addEventListener('focusout', () => { setTimeout(flushPendingRender, 0); });
}

function productsById() {
  const map = new Map();
  ST.products.forEach((p) => map.set(p.sku, p));
  return map;
}
function aliasesOf(sku) {
  return ST.aliases.filter((a) => a.sku === sku);
}
/* 품목은 shipment_id 로 찾는다(없으면 tracking_no).
   송장번호가 아직 null 인 '송장 대기' 주문이 여러 건이어도 서로 섞이지 않는다. */
function itemsOf(ship) {
  return ST.items.filter((i) => itemBelongsToShipment(i, ship)).sort((a, b) => a.id - b.id);
}
function shipmentOf(target) {
  return resolveShipment(ST.shipments, target);
}
function batchList() {
  /* 송장 파일로 등록된 배치 이름. 화면 필터가 아니라 기록 확인용으로 남긴다. */
  const set = new Set();
  const split = splitShipments(ST.shipments, kstDateKey());
  split.todayOpen.concat(split.todayDone, split.todayClosed).forEach((s) => {
    if (s.batch_label) set.add(s.batch_label);
  });
  return Array.from(set).sort().reverse();
}


/* ---------------- 💬 답변 보조 (즉시 체험 전용) ----------------
   고객 질문을 붙여넣으면 서버(analo-sync /wms/talktalk/simulate)가 아날로 톡톡 말투로 추천 답변을 만든다.
   화면은 결과를 보여 주고 [📋 복사]만 한다. 저장·알림·발송·톡톡 연결은 없다(2026-12-18 대표님 지시).
   재고·금액은 이 화면에서 바뀌지 않는다(서버도 읽기만 한다). */

const TT = {
  simBusy: false,
  simResult: null
};

function ttSyncUrl() { return (cfg && cfg.syncUrl) || ''; }

async function ttToken() {
  if (!ST.client) return '';
  try {
    const res = await ST.client.auth.getSession();
    return (res && res.data && res.data.session && res.data.session.access_token) || '';
  } catch (e) { return ''; }
}

/* lib 의 call() 은 token 문자열을 받는다. 호출 직전에 토큰을 붙여 넘긴다. */
async function ttCall(fn, ...args) {
  if (!ttSyncUrl()) {
    toast('서버 주소가 설정되지 않았습니다(assets/config.js)', 'err', 4000);
    return { ok: false, status: 0, code: 'no_sync_url', message: '서버 주소가 설정되지 않았습니다' };
  }
  const token = await ttToken();
  return fn({ syncUrl: ttSyncUrl(), token: token, fetchImpl: fetch }, ...args);
}

/* 클립보드 복사: 권한·보안 컨텍스트가 막히면 숨은 textarea 로 대체한다. */
async function copyToClipboard(text) {
  const value = String(text || '');
  if (!value) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch (e) { /* 아래 대체 경로 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

function ttDraftCardHtml(payload) {
  const draft = payload || {};
  const badge = draftBadge(draft);
  const risks = (draft.risk_flags || []).map((f) => '<span class="tt-risk">' + esc(riskLabel(f)) + '</span>').join('');
  const pol = draft.policy ? '<span class="tt-pol">' + esc(draft.policy.policy_id) + ' ' + esc(draft.policy.title || '') + '</span>' : '';
  const text = draftText(draft);
  const ship = shippingChip(draft.shipping);
  return '<div class="tt-sim-card">' +
    '<div class="tt-draft-head">' +
      '<span class="tt-signal ' + esc(badge.level) + '">' + esc(badge.label) + '</span>' +
      '<span class="tt-draft-kind">' + esc(intentLabel(draft.intent)) + (draft.reply_mode ? ' · ' + esc(draft.reply_mode) : '') +
        ' · ' + esc(draft.model || '-') + '</span>' +
      '<span class="spacer"></span>' +
      '<span class="dim small mono">' + esc(String(draft.latency_ms || draft.elapsed_ms || 0)) + 'ms</span>' +
    '</div>' +
    (badge.detail ? '<div class="tt-warn ' + esc(badge.level) + '">' + esc(badge.detail) + '</div>' : '') +
    (risks ? '<div class="tt-risks">' + risks + '</div>' : '') +
    '<div class="tt-sim-text" data-tt-simtext>' + esc(text || '(초안 없음)') + '</div>' +
    '<div class="tt-pols">' + (pol || '<span class="dim small">근거 규정 없음</span>') +
      '<span class="tt-chip ' + esc(ship.tone) + '">' + esc(ship.text) + '</span>' +
      '<span class="dim small">글자 ' + esc(String(text.length)) + '자 · 가운뎃점 ' + esc(String((text.match(/·/g) || []).length)) + '개</span>' +
    '</div>' +
    '<div class="tt-actions">' +
      '<button class="btn small primary" type="button" data-tt-simcopy>📋 복사</button>' +
      '<button class="btn small" type="button" data-tt-simagain>다시 뽑기</button>' +
    '</div>' +
  '</div>';
}

async function runSimulate() {
  const input = $('#ttSimInput');
  const order = $('#ttSimOrder');
  const box = $('#ttSimResult');
  const q = String((input && input.value) || '').trim();
  if (!q) { toast('고객 질문을 입력하세요', 'err'); if (input) input.focus(); return; }
  if (TT.simBusy) return;
  TT.simBusy = true;
  const btn = $('#btnTtSim');
  if (btn) { btn.disabled = true; btn.textContent = '만드는 중...'; }
  if (box) { box.hidden = false; box.innerHTML = '<div class="tt-empty small">AI가 아날로 말투로 추천 답변을 만드는 중입니다... (1~3초)</div>'; }
  try {
    const res = await ttCall(simulate, q, (order && order.value) || '');
    if (!res.ok) {
      if (box) box.innerHTML = '<div class="tt-warn blocked">' + esc(res.message || '초안을 만들지 못했습니다') + '</div>';
      sndErr();
      return;
    }
    TT.simResult = res.body || {};
    if (box) {
      box.hidden = false;
      box.innerHTML = '<div class="tt-sim-q">고객: ' + esc(q) + '</div>' +
        ttDraftCardHtml(TT.simResult.draft || {});
    }
    sndOk();
  } finally {
    TT.simBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = '초안 뽑기'; }
  }
}

function bindTalktalkUI() {
  const simBoxEl = $('#ttSim');
  if (simBoxEl) {
    simBoxEl.addEventListener('toggle', () => {
      if (simBoxEl.open) setTimeout(focusTalktalkInput, 40);
    });
  }
  const sim = $('#btnTtSim');
  if (sim) sim.addEventListener('click', runSimulate);
  const simInput = $('#ttSimInput');
  if (simInput) simInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSimulate(); } });
  const chips = $('#ttSimChips');
  if (chips) chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tt-q]');
    if (!b) return;
    const input = $('#ttSimInput');
    if (input) input.value = b.dataset.ttQ;
    runSimulate();
  });
  const simBox = $('#ttSimResult');
  if (simBox) simBox.addEventListener('click', async (e) => {
    if (e.target.closest('[data-tt-simagain]')) { runSimulate(); return; }
    const copyBtn = e.target.closest('[data-tt-simcopy]');
    if (!copyBtn) return;
    const el = $('[data-tt-simtext]', simBox);
    const text = el ? el.textContent : '';
    if (!text || text === '(초안 없음)') { toast('복사할 추천 답변이 없습니다', 'err'); return; }
    const ok = await copyToClipboard(text);
    if (!ok) { toast('복사하지 못했습니다. 문장을 직접 선택해 주세요', 'err', 3600); return; }
    const label = copyBtn.textContent;
    copyBtn.textContent = '복사됨!';
    toast('추천 답변을 복사했습니다', 'ok', 2200);
    setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = label; }, 1400);
  });
}

/* 답변 보조 화면에 들어오면 바로 붙여넣을 수 있게 입력칸에 커서를 둔다(PC). */
function focusTalktalkInput() {
  if (isTouch()) return;
  const el = $('#ttSimInput');
  if (el && ST.view === 'talktalk') { try { el.focus(); } catch (e) {} }
}

/* ---------------- 📊 판매·발주 (스마트스토어 판매 기준) ----------------
   서버(analo-sync) GET /wms/analytics/stock-forecast 하나만 부른다(읽기 전용).
   판매 속도(최근 7·14·30일 가중 일평균)로 상태를 나누고, 최근 30일 판매 3건 미만은
   '저회전·판매없음'으로 재고가 1개여도 발주에서 뺀다. 재고·금액은 이 화면에서 바뀌지 않는다. */

const FC = {
  loaded: false,
  loading: false,
  error: '',
  data: null,
  filter: { status: '', model: '', color: '', capacity: '', q: '' },
  sort: 'urgent',
  period: 'weighted',
  targetDays: 21
};

async function fcToken() {
  if (!ST.client) return '';
  try {
    const res = await ST.client.auth.getSession();
    return (res && res.data && res.data.session && res.data.session.access_token) || '';
  } catch (e) { return ''; }
}

async function loadForecast(force) {
  if (FC.loading) return;
  if (FC.loaded && !force) return;
  FC.loading = true;
  const errBox = $('#fcError');
  const meta = $('#fcMeta');
  if (errBox) errBox.hidden = true;
  if (meta && !FC.data) meta.textContent = '불러오는 중...';
  try {
    const token = await fcToken();
    const res = await fetchForecast({
      syncUrl: (cfg && cfg.syncUrl) || '',
      token: token,
      period: FC.period,
      targetDays: FC.targetDays
    });
    if (!res.ok) {
      FC.error = res.message || '판매 분석을 불러오지 못했습니다';
      if (errBox) { errBox.hidden = false; errBox.textContent = FC.error; }
      if (meta) meta.textContent = '불러오지 못했습니다';
      return;
    }
    FC.data = res.body;
    FC.error = '';
    FC.loaded = true;
    renderForecast();
  } finally {
    FC.loading = false;
  }
}

function fcKpiButton(key, value, label, sub, cls) {
  const on = key && FC.filter.status === key ? ' on' : '';
  const tag = key ? 'button' : 'div';
  const attrs = key ? ' type="button" data-fc-kpi="' + esc(key) + '"' : '';
  return '<' + tag + ' class="fc-kpi ' + cls + on + '"' + attrs + '>' +
    '<b>' + esc(value) + '</b><span>' + esc(label) + '</span>' +
    (sub ? '<small>' + esc(sub) + '</small>' : '') + '</' + tag + '>';
}

function renderFcKpis(data) {
  const box = $('#fcKpis');
  if (!box) return;
  const s = data.summary || {};
  const p = data.params || {};
  box.innerHTML =
    fcKpiButton('SOLD_OUT', s.stockout_count + '종', '품절 (재고 0)', '팔리는데 재고 없음', 's-soldout') +
    fcKpiButton('URGENT', s.urgent_count + '종', '긴급 · ' + p.urgent_days + '일 이내', '지금 발주해야 함', 's-urgent') +
    fcKpiButton('WARN', s.warn_count + '종', '주의 · ' + p.warn_days + '일 이내', '이번 주 검토', 's-warn') +
    fcKpiButton('ORDER', s.order_sku_count + '종', '발주 대상 · ' + s.order_total_qty + '대', '목표 보유 ' + p.target_days + '일 기준', 's-order') +
    fcKpiButton('', s.sold_30d + '대', '최근 30일 판매', '일평균 ' + s.avg_daily_30d + '대 · 오늘 ' + s.sold_today + '대', '') +
    fcKpiButton('', s.low_rot_total_count + '종', '저회전·판매없음', '재고 ' + s.low_rot_stock_qty + '대 · 발주 0', 's-low');
}

function renderFcCharts(data) {
  const daily = $('#fcDailyChart');
  if (daily) daily.innerHTML = dailyChartSvg(data.daily || []);
  const tip = $('#fcDailyTip');
  if (tip) tip.textContent = '막대를 누르면 그날 판매량을 보여 줍니다';

  const bars = $('#fcBars');
  if (bars) {
    const rows = stockVsSalesRows(data.items || [], 8);
    bars.innerHTML = rows.length ? rows.map((r) => {
      const sw = r.stock > 0 ? Math.max(3, Math.round((r.stock / r.max) * 100)) : 0;
      const vw = Math.max(3, Math.round((r.sold / r.max) * 100));
      const tone = r.stock <= 0 ? 'out' : ((r.status === 'URGENT' || r.status === 'SOLD_OUT' || r.status === 'WARN') ? 'urgent' : '');
      return '<div class="fc-bar-row" title="' + esc(r.label + ' · 재고 ' + r.stock + '대 · 최근 30일 판매 ' + r.sold + '대') + '">' +
        '<div class="fc-bar-name">' + esc(r.label) + '</div>' +
        '<div class="fc-bar-lines">' +
          '<div class="fc-bar-line"><span class="fc-bar-tag">재고</span><span class="fc-bar-track"><i class="stock ' + tone + '" style="width:' + sw + '%"></i></span><b>' + r.stock + '</b></div>' +
          '<div class="fc-bar-line"><span class="fc-bar-tag">30일</span><span class="fc-bar-track"><i class="sold" style="width:' + vw + '%"></i></span><b>' + r.sold + '</b></div>' +
        '</div></div>';
    }).join('') : '<div class="fc-empty small">표시할 상품이 없습니다</div>';
  }

  const gauges = $('#fcGauges');
  if (gauges) {
    const rows = gaugeRows(data.items || [], 8);
    gauges.innerHTML = rows.length ? rows.map((r) => {
      const tone = gaugeTone(r.status);
      const w = r.status === 'SOLD_OUT' ? 100 : Math.max(3, Math.round(r.pct));
      return '<div class="fc-gauge-row" title="' + esc(r.label + ' · ' + r.statusLabel + ' · ' + r.daysLabel) + '">' +
        '<div class="fc-gauge-name">' + esc(r.label) + '</div>' +
        '<span class="fc-gauge-track"><i class="' + tone + '" style="width:' + w + '%"></i></span>' +
        '<b class="fc-gauge-label">' + esc(r.daysLabel) + '</b></div>';
    }).join('') : '<div class="fc-empty small">임박한 상품이 없습니다</div>';
  }
}

function fcSetSelect(id, options) {
  const el = $('#' + id);
  if (!el) return;
  const current = el.value;
  el.innerHTML = options.map((o) => '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>').join('');
  el.value = options.some((o) => o.value === current) ? current : '';
}

function renderFcFilters(data) {
  const items = data.items || [];
  const opt = forecastFilterOptions(items);
  const cur = FC.filter;
  fcSetSelect('fcModel', [{ value: '', label: '기종 전체' }].concat(opt.models.map((m) => ({ value: m, label: m }))));
  fcSetSelect('fcColor', [{ value: '', label: '색상 전체' }].concat(opt.colors.map((c) => ({ value: c.code, label: c.label }))));
  fcSetSelect('fcCapacity', [{ value: '', label: '용량 전체' }].concat(opt.capacities.map((c) => ({ value: c, label: c }))));
  const model = $('#fcModel'), color = $('#fcColor'), cap = $('#fcCapacity'), search = $('#fcSearch');
  if (model) { model.value = cur.model; cur.model = model.value; }
  if (color) { color.value = cur.color; cur.color = color.value; }
  if (cap) { cap.value = cur.capacity; cur.capacity = cap.value; }
  if (search && document.activeElement !== search) search.value = cur.q;
  const period = $('#fcPeriod'), target = $('#fcTarget'), sort = $('#fcSort');
  if (period) period.value = FC.period;
  if (target) target.value = String(FC.targetDays);
  if (sort) sort.value = FC.sort;

  const counts = countForecast(items);
  const chips = $('#fcStatusChips');
  if (chips) {
    chips.innerHTML = FORECAST_STATUS_CHIPS.map((c) => {
      const n = c.key === '' ? counts.total : (c.key === 'ORDER' ? counts.orderSku : (counts.byStatus[c.key] || 0));
      const on = cur.status === c.key;
      return '<button type="button" class="fc-chip' + (on ? ' on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') +
        '" data-fc-status="' + esc(c.key) + '">' + esc(c.label) + '<span class="n">' + n + '</span></button>';
    }).join('');
  }
}

function fcRowHtml(it) {
  const tone = gaugeTone(it.status);
  const pct = it.gauge == null ? 0 : Math.max(3, Math.min(100, Math.round((Number(it.gauge) / 30) * 100)));
  const flags = (it.flags || []).map((f) => '<span class="fc-flag">' + esc(flagLabel(f)) + '</span>').join('');
  return '<tr data-fc-sku="' + esc(it.sku) + '">' +
    '<td data-label="상태"><span class="fc-badge st-' + esc(it.status) + '">' + esc(it.status_label) + '</span></td>' +
    '<td class="fc-cell-prod" data-label="상품"><div class="fc-prod"><b>' + esc(it.name) + '</b>' +
      '<span class="mono small dim">' + esc(it.sku) + '</span>' + (flags ? '<span class="fc-flags">' + flags + '</span>' : '') + '</div></td>' +
    '<td class="mono" data-label="현재고"><b>' + it.stock + '</b></td>' +
    '<td class="mono" data-label="7일 판매">' + it.sold_7 + '</td>' +
    '<td class="mono" data-label="14일 판매">' + it.sold_14 + '</td>' +
    '<td class="mono" data-label="30일 판매">' + it.sold_30 + '</td>' +
    '<td class="mono" data-label="일평균">' + Number(it.daily_avg || 0).toFixed(2) + '</td>' +
    '<td data-label="남은 일수"><div class="fc-days"><span class="fc-mini-gauge"><i class="' + tone + '" style="width:' + (it.status === 'SOLD_OUT' ? 100 : pct) + '%"></i></span><b>' + esc(it.days_label) + '</b></div></td>' +
    '<td class="mono" data-label="예상 품절">' + esc(it.stockout_label) + '</td>' +
    '<td data-label="권장 발주"><b class="fc-rec' + (Number(it.recommended_qty) > 0 ? ' has' : '') + '">' + it.recommended_qty + '</b></td>' +
  '</tr>';
}

function fcFiltered() {
  const data = FC.data;
  if (!data) return [];
  return sortForecast(filterForecast(data.items || [], FC.filter), FC.sort);
}

function renderFcTable() {
  const data = FC.data;
  const table = $('#fcTable');
  if (!data || !table) return;
  const filtered = fcFiltered();
  table.innerHTML = '<thead><tr><th>상태</th><th>상품</th><th>현재고</th><th>7일</th><th>14일</th><th>30일</th><th>일평균</th><th>남은 일수</th><th>예상 품절</th><th>권장 발주</th></tr></thead>' +
    '<tbody>' + (filtered.length ? filtered.map(fcRowHtml).join('') : '<tr><td colspan="10" class="fc-empty">조건에 맞는 상품이 없습니다</td></tr>') + '</tbody>';
  const count = $('#fcCount');
  if (count) {
    const c = countForecast(filtered);
    count.textContent = filtered.length + '종 표시 · 권장 발주 ' + c.orderSku + '종 ' + c.orderQty + '대';
  }
}

function renderForecast() {
  const data = FC.data;
  if (!data) return;
  const meta = $('#fcMeta');
  const d = data.data || {};
  if (meta) {
    const start = d.start_date ? d.start_date.replace(/-/g, '.') : '';
    const end = d.end_date ? d.end_date.replace(/-/g, '.') : '';
    const parts = ['스마트스토어 결제 기준'];
    if (start) parts.push('수집 ' + start + ' ~ ' + end + ' (' + (d.days || 0) + '일 · ' + (d.line_count || 0) + '건)');
    if (d.unmapped_count) parts.push('미매핑 ' + d.unmapped_count + '건');
    if (d.low_confidence) parts.push('데이터 축적 중(신뢰도 낮음)');
    meta.textContent = parts.join(' · ');
  }
  renderFcKpis(data);
  renderFcCharts(data);
  renderFcFilters(data);
  renderFcTable();
}

function fcDownloadCsv() {
  const data = FC.data;
  if (!data) return;
  const csv = forecastCsv(fcFiltered(), { targetDays: FC.targetDays });
  try {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = forecastCsvFileName(data.today);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 1500);
    toast('발주 목록 CSV를 내려받았습니다', 'ok', 2200);
  } catch (e) {
    toast('CSV를 만들지 못했습니다', 'err', 3000);
  }
}

function bindForecastUI() {
  const refresh = $('#btnFcRefresh');
  if (refresh) refresh.addEventListener('click', async () => {
    FC.loaded = false;
    await loadForecast(true);
    if (!FC.error) toast('판매 분석을 새로 고쳤습니다', 'ok', 1800);
  });
  const kpis = $('#fcKpis');
  if (kpis) kpis.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fc-kpi]');
    if (!b) return;
    const key = b.dataset.fcKpi || '';
    FC.filter.status = FC.filter.status === key ? '' : key;
    if (FC.data) { renderFcKpis(FC.data); renderFcFilters(FC.data); renderFcTable(); }
  });
  const chips = $('#fcStatusChips');
  if (chips) chips.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fc-status]');
    if (!b) return;
    FC.filter.status = b.dataset.fcStatus || '';
    if (FC.data) { renderFcKpis(FC.data); renderFcFilters(FC.data); renderFcTable(); }
  });
  ['fcModel', 'fcColor', 'fcCapacity'].forEach((id) => {
    const el = $('#' + id);
    if (!el) return;
    el.addEventListener('change', () => {
      if (id === 'fcModel') FC.filter.model = el.value;
      if (id === 'fcColor') FC.filter.color = el.value;
      if (id === 'fcCapacity') FC.filter.capacity = el.value;
      renderFcTable();
    });
  });
  const search = $('#fcSearch');
  if (search) search.addEventListener('input', () => { FC.filter.q = search.value || ''; renderFcTable(); });
  const sort = $('#fcSort');
  if (sort) sort.addEventListener('change', () => { FC.sort = sort.value || 'urgent'; renderFcTable(); });
  const period = $('#fcPeriod');
  if (period) period.addEventListener('change', () => { FC.period = period.value || 'weighted'; FC.loaded = false; loadForecast(true).catch(() => {}); });
  const target = $('#fcTarget');
  if (target) target.addEventListener('change', () => { FC.targetDays = Number(target.value) || 21; FC.loaded = false; loadForecast(true).catch(() => {}); });
  const copyBtn = $('#btnFcCopy');
  if (copyBtn) copyBtn.addEventListener('click', async () => {
    if (!FC.data) return;
    const text = forecastOrderText(FC.data);
    const ok = await copyToClipboard(text);
    if (!ok) { toast('복사하지 못했습니다. 화면의 표를 직접 선택해 주세요', 'err', 3200); return; }
    const label = copyBtn.textContent;
    copyBtn.textContent = '복사됨!';
    toast('발주 목록을 복사했습니다', 'ok', 2000);
    setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = label; }, 1400);
  });
  const csvBtn = $('#btnFcCsv');
  if (csvBtn) csvBtn.addEventListener('click', fcDownloadCsv);
  const daily = $('#fcDailyChart');
  if (daily) daily.addEventListener('click', (e) => {
    const g = e.target.closest('[data-fc-day]');
    const tip = $('#fcDailyTip');
    if (!g || !tip || !FC.data) return;
    const day = (FC.data.daily || []).find((d) => d.date === g.dataset.fcDay);
    if (!day) return;
    tip.textContent = day.date + ' (' + day.label + ') · ' + day.qty + '대 판매 · 7일 이동평균 ' + (day.ma7 == null ? '-' : day.ma7) + '대';
  });
}

/* ---------------- 화면 전환 ---------------- */

function setView(view) {
  if (!viewAllowed(view)) view = firstAllowedView();
  ST.view = view;
  ['outbound', 'bot', 'talktalk', 'forecast', 'inbound', 'stock', 'logs', 'accounts', 'settings'].forEach((v) => {
    const el = document.getElementById('view-' + v);
    if (el) el.hidden = v !== view;
  });
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.tabbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'bot') { loadBot(false); }
  if (view === 'talktalk') { focusTalktalkInput(); }
  if (view === 'forecast') { loadForecast(false).catch(() => {}); }
  if (view === 'logs') { refreshLogs().catch(() => {}); }
  if (view === 'inbound') { loadRecentIn().catch(() => {}); }
  if (view === 'settings') { fillSettings(); }
  if (view === 'accounts') { loadAccounts().catch(() => {}); }
  window.scrollTo({ top: 0 });
  renderCurrentView();
  setTimeout(focusScan, 40);
}

function renderCurrentView(quiet) {
  if (ST.view === 'outbound') { renderOutbound(); }
  else if (ST.view === 'bot') { renderBotPanel(); }
  else if (ST.view === 'inbound') { renderInbound(); }
  else if (ST.view === 'stock') { renderStock(); }
  else if (ST.view === 'forecast') { renderForecast(); }
  else if (ST.view === 'accounts') { renderAccounts(); }
  else if (ST.view === 'settings') { renderSettingsMeta(); }
}

/* ---------------- 출고 검수 ---------------- */

/* ---------------- 출고 검수 ---------------- */

/* 목록 필터. 기본 '전체'는 오늘 송장 대기(회색)와 검수 가능(파랑)을 한 목록에 같이 보여 준다. */
const LIST_FILTERS = [
  { key: 'all', label: '전체' },
  { key: 'ready', label: '검수 가능' },
  { key: 'wait', label: '송장 대기' },
  { key: 'done', label: '검수 완료' },
  { key: 'past', label: '이전 미출고' }
];

const SCAN_HINT_DEFAULT = '스캐너는 Enter로 전송됩니다. 화면 아무 곳을 눌러도 입력창으로 돌아옵니다.';

function renderOutbound() {
  refreshDay();
  const groups = outboundGroups();
  const splitEl = $('.out-split');
  if (splitEl) splitEl.classList.toggle('ticket-open', !!(ST.current && ST.current.shipment));
  renderReturns();
  renderKpi(groups);
  renderLogenButton();
  renderListChips(groups);
  renderOutList(groups);
  renderTicket();
  renderScanMiss();
  renderScanState();
}

/* ---------------- 로젠 일괄등록 엑셀 내려받기 ----------------
   송장번호가 아직 없는 '송장 대기' 주문만 내려받는다.
   이미 송장이 등록된 주문은 단 1건도 넣지 않는다(로젠에 중복 등록 방지).
   · 선택 건 로젠 엑셀: 목록에서 체크한 송장 대기 주문만
   · 전체 로젠 엑셀: 송장 대기 주문 전부
   선택 키는 새로고침·재렌더 사이에도 유지하고, 더 이상 송장 대기가 아닌 건은 자동으로 정리한다. */
function saveLogenPicked() {
  writeJson(LOGEN_PICK_KEY, Array.from(ST.logenPicked || []));
}

/* ST.logenPicked 에서 지금도 송장 대기인 키만 남긴다(아니면 null). 정리가 필요하면 저장한다. */
function pruneLogenPicked() {
  const ships = ST.shipments || [];
  const before = ST.logenPicked instanceof Set ? ST.logenPicked : new Set(ST.logenPicked || []);
  const valid = pruneLogenSelection(ships, before);
  let changed = valid.size !== before.size;
  if (!changed) {
    for (const k of valid) { if (!before.has(k)) { changed = true; break; } }
  }
  ST.logenPicked = valid;
  if (changed) saveLogenPicked();
  return valid;
}

function logenSelectedRows() {
  return buildLogenRows(ST.shipments || [], ST.items || [], ST.products || [], ST.logenPicked);
}

function renderLogenButton() {
  const picked = pruneLogenPicked();
  const allRows = buildLogenRows(ST.shipments || [], ST.items || [], ST.products || []);
  const selRows = buildLogenRows(ST.shipments || [], ST.items || [], ST.products || [], picked);
  const allBtn = $('#btnLogenExcel');
  const selBtn = $('#btnLogenSelected');
  const allBox = $('#chkLogenAll');
  const allWrap = $('#logenSelAll');
  const info = $('#logenSelInfo');
  const totalShips = logenTargets(ST.shipments || []).length;
  const pickedShips = picked.size;
  if (allBtn) {
    allBtn.textContent = '전체 로젠 엑셀 (' + allRows.length + '건)';
    allBtn.disabled = allRows.length === 0;
    allBtn.title = allRows.length === 0
      ? '송장번호가 아직 없는 주문이 없습니다'
      : '송장번호가 없는 송장 대기 주문 ' + allRows.length + '건 전체를 로젠 일괄등록 엑셀로 내려받습니다';
  }
  if (selBtn) {
    selBtn.textContent = '선택 건 로젠 엑셀 (' + selRows.length + '건)';
    selBtn.disabled = selRows.length === 0;
    selBtn.title = selRows.length === 0
      ? '목록에서 송장 대기 주문을 먼저 체크하세요'
      : '체크한 송장 대기 주문 ' + selRows.length + '건만 로젠 일괄등록 엑셀로 내려받습니다';
  }
  if (allWrap) allWrap.hidden = totalShips === 0;
  if (allBox) {
    allBox.disabled = totalShips === 0;
    allBox.checked = totalShips > 0 && pickedShips === totalShips;
    allBox.indeterminate = pickedShips > 0 && pickedShips < totalShips;
  }
  if (info) {
    info.textContent = totalShips === 0 ? ''
      : (pickedShips ? '전체 ' + totalShips + '건 중 ' + pickedShips + '건 선택' : '');
  }
}

function toastLogenResult(rows, label) {
  const missAddress = rows.filter((r) => r.missing_address).length;
  const missPhone = rows.filter((r) => r.missing_phone).length;
  const missItem = rows.filter((r) => r.missing_item).length;
  if (missAddress || missPhone || missItem) {
    const bits = [];
    if (missAddress) bits.push('주소 ' + missAddress + '건');
    if (missPhone) bits.push('핸드폰 ' + missPhone + '건');
    if (missItem) bits.push('품목 ' + missItem + '건');
    toast(label + ' ' + rows.length + '건 내려받음. 빈 칸: ' + bits.join(', ') + ' — 새로고침 뒤 다시 받아 주세요', 'err', 5600);
  } else {
    toast(label + ' ' + rows.length + '건 내려받았습니다 (송장 대기만)', 'ok', 3600);
  }
}

/* onlySelected=true 면 체크한 송장 대기 주문만 뽑는다. */
function downloadLogenExcel(onlySelected) {
  if (typeof XLSX === 'undefined') {
    toast('엑셀 라이브러리를 불러오지 못했습니다', 'err');
    return;
  }
  pruneLogenPicked();
  const rows = onlySelected
    ? logenSelectedRows()
    : buildLogenRows(ST.shipments || [], ST.items || [], ST.products || []);
  if (!rows.length) {
    renderLogenButton();
    toast(onlySelected ? '체크한 송장 대기 주문이 없습니다' : '송장번호가 아직 없는 주문이 없습니다', 'err');
    return;
  }
  try {
    const wb = buildLogenWorkbook(XLSX, rows);
    XLSX.writeFile(wb, logenFileName());
  } catch (err) {
    toast('엑셀을 만들지 못했습니다: ' + (err && err.message ? err.message : ''), 'err', 5200);
    return;
  }
  toastLogenResult(rows, onlySelected ? '선택한 로젠 엑셀' : '로젠 엑셀');
}

/* ---------------- 에이블리 주문 붙여넣기 ----------------
   에이블리는 자동 연동이 안 되므로, 에이블리 셀러스 주문 상세를 통째로 복사해 붙여넣으면
   assets/lib/ably.js 가 주문번호·수취인·주소·전화·배송메모·옵션(색상/용량)을 읽어
   재고 상품(SKU)과 맞춘다. 미리보기에서 상품을 바꿀 수 있고,
   '등록하고 재고 N 빼기' → wms_register_manual_order(DB 009) →
   에이블리 핑크 배지 + '송장 대기' 주문으로 목록과 로젠 엑셀 대상에 바로 올라간다. */

function ablyErrorText(res) {
  const r = res || {};
  const map = {
    forbidden: forbiddenMessage(r.need || 'can_outbound'),
    duplicate_order: '이미 등록된 에이블리 주문번호입니다. 같은 주문은 한 번만 등록됩니다.',
    unknown_sku: '재고에 없는 상품입니다. 미리보기에서 상품을 다시 골라 주세요.',
    bad_qty: '수량이 올바르지 않습니다.',
    recipient_missing: '수취인 이름이 없습니다.',
    order_no_missing: '주문번호를 찾지 못했습니다.',
    bad_order_no: '주문번호 형식이 맞지 않습니다.',
    bad_store_id: '에이블리 매장 아이디가 아닙니다.'
  };
  return map[r.error] || r.message || String(r.error || '에이블리 주문을 등록하지 못했습니다');
}

/* 미리보기 카드의 매칭 안내 문구 */
function ablyMatchNote(res, chosenSku, canRegister) {
  if (!canRegister) return '<span class="ably-note bad">출고 권한(can_outbound)이 없어 등록할 수 없습니다</span>';
  if (!chosenSku) return '<span class="ably-note bad">재고 상품을 고르세요</span>';
  const chosen = ST.products.find((p) => p.sku === chosenSku);
  if (!chosen) return '<span class="ably-note bad">재고에 없는 상품입니다</span>';
  if (res.matchType === 'exact' && chosenSku === res.sku) {
    return '<span class="ably-note ok">자동 매칭 · 옵션(' + esc(res.colorLabel || '') + ' ' + esc(res.storage != null ? res.storage + 'GB' : '') + ')과 정확히 맞는 재고 상품입니다</span>';
  }
  const opt = [res.colorLabel || '', res.storage != null ? res.storage + 'GB' : ''].filter(Boolean).join(' ') || '읽지 못함';
  return '<span class="ably-note warn">확인 필요 · 주문 옵션은 ' + esc(opt) + ' 인데 고른 상품은 ' + esc(formatProductName(chosen.name)) + ' 입니다</span>';
}

function openAblyPasteModal() {
  if (!requirePerm('can_outbound')) return;
  if (!ST.store) { toast('데이터 연결을 확인한 뒤 다시 시도하세요', 'err'); return; }

  const body = document.createElement('div');
  body.className = 'ably-modal-body';
  body.innerHTML =
    '<p class="muted">에이블리 주문 상세 화면을 통째로 복사(Ctrl+C)한 뒤 아래에 붙여넣으세요. 붙여넣는 즉시 자동으로 읽어 미리보기를 만듭니다.</p>' +
    '<textarea class="input ably-text" data-ably-text rows="5" spellcheck="false" autocomplete="off" aria-label="에이블리 주문서 붙여넣기" placeholder="예) 상품주문정보 조회 [685124133] ... 상품명 ... 옵션정보실버/256G ... 수취인명 ... 배송지 주소 ..."></textarea>' +
    '<div class="ably-preview" data-ably-preview><div class="ably-empty">아직 붙여넣은 주문이 없습니다. 주문서를 복사해서 위 칸에 붙여넣어 주세요.</div></div>';

  const m = openModal({
    title: '에이블리 주문 붙여넣기',
    sub: '주문서를 붙여넣으면 재고 상품을 자동으로 맞추고, 등록하면 재고를 빼고 송장 대기로 올립니다',
    body: body,
    footer: '<span class="spacer dim small" data-ably-summary></span>' +
      '<button class="btn" data-cancel type="button">닫기</button>' +
      '<button class="btn primary" data-register type="button" disabled>등록하고 재고 빼기</button>'
  });

  const ta = $('[data-ably-text]', body);
  const previewEl = $('[data-ably-preview]', body);
  const regBtn = $('[data-register]', m.el);
  const sumEl = $('[data-ably-summary]', m.el);
  let parsed = null;
  let chosenSku = '';
  let busy = false;
  let timer = null;

  function productOptionsHtml(selected) {
    const list = ST.products.slice().sort(compareStockOrder);
    if (!list.length) return '<option value="">재고 상품이 없습니다</option>';
    return list.map((p) => '<option value="' + esc(p.sku) + '"' + (p.sku === selected ? ' selected' : '') + '>' +
      esc(ablyProductOptionLabel(p)) + '</option>').join('');
  }

  function updateFooter() {
    const ok = !!(parsed && parsed.ok);
    const qty = ok ? Number(parsed.qty || 0) : 0;
    const valid = !!(ok && chosenSku && ST.products.some((p) => p.sku === chosenSku) && can('can_outbound'));
    regBtn.disabled = busy || !valid;
    regBtn.textContent = busy ? '등록 중' : (qty ? '등록하고 재고 ' + qty + ' 빼기' : '등록하고 재고 빼기');
    if (!sumEl) return;
    if (!ok) { sumEl.textContent = ''; return; }
    const bits = ['에이블리', parsed.orderNo, parsed.recipient || '', qty ? qty + '대' : ''];
    sumEl.textContent = bits.filter(Boolean).join(' · ');
  }

  function updateNote() {
    const noteEl = $('[data-ably-note]', previewEl);
    if (!noteEl || !parsed || !parsed.ok) return;
    noteEl.innerHTML = ablyMatchNote(parsed, chosenSku, can('can_outbound'));
    updateFooter();
  }

  function paintPreview() {
    const res = parsed;
    if (!res || res.error === 'empty' || !ta.value.trim()) {
      previewEl.innerHTML = '<div class="ably-empty">아직 붙여넣은 주문이 없습니다. 주문서를 복사해서 위 칸에 붙여넣어 주세요.</div>';
      updateFooter();
      return;
    }
    if (!res.ok) {
      previewEl.innerHTML = '<div class="error-box ably-error"><b>' + esc(res.message || '주문서를 읽지 못했습니다') + '</b></div>';
      updateFooter();
      return;
    }
    const qty = Number(res.qty || 1);
    const chosen = ST.products.find((p) => p.sku === chosenSku);
    const stockNow = chosen ? Number(chosen.stock || 0) : null;
    const oversell = stockNow != null && stockNow < qty;
    const warnings = (res.warnings || []).filter(Boolean);
    previewEl.innerHTML =
      '<div class="ably-card">' +
        '<div class="ably-grid">' +
          '<div class="ably-kv"><span>주문번호</span><b class="mono">' + esc(res.orderNo) + '</b></div>' +
          '<div class="ably-kv"><span>수량</span><b class="mono">' + esc(qty) + '대</b></div>' +
          '<div class="ably-kv"><span>수취인</span><b>' + esc(res.recipient || '-') + '</b></div>' +
          '<div class="ably-kv"><span>연락처</span><b class="mono">' + esc(res.recipientPhone || '-') + '</b></div>' +
          '<div class="ably-kv wide"><span>배송지 주소</span><b>' + esc(res.address || '-') + '</b></div>' +
          '<div class="ably-kv wide"><span>배송 메모</span><b>' + esc(res.memo || (res.memo === '' ? '- 없음' : '-')) + '</b></div>' +
        '</div>' +
        '<div class="ably-orig"><span>주문 상품</span><b>' + esc(res.productName || '-') + '</b>' +
          (res.optionRaw ? '<i class="mono">' + esc(res.optionRaw) + '</i>' : '') + '</div>' +
        '<label class="field ably-pick"><span>매칭된 재고 상품 (바꿀 수 있어요)</span>' +
          '<select class="select" data-ably-sku>' + productOptionsHtml(chosenSku) + '</select></label>' +
        '<div class="ably-note-row" data-ably-note>' + ablyMatchNote(res, chosenSku, can('can_outbound')) + '</div>' +
        (oversell ? '<div class="warn-box ably-oversell">지금 고른 상품의 재고가 ' + esc(stockNow) + '대라, 등록하면 가용 재고가 0보다 작아집니다(예약이 실물을 넘음). 그래도 등록은 됩니다.</div>' : '') +
        (warnings.length ? '<div class="warn-box ably-warns">' + warnings.map((w) => '<div>· ' + esc(w) + '</div>').join('') + '</div>' : '') +
      '</div>';
    updateFooter();
  }

  function runParse() {
    parsed = parseAblyOrder(ta.value, ST.products);
    chosenSku = parsed.ok ? (parsed.sku || '') : '';
    paintPreview();
  }

  ta.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(runParse, 120);
  });
  ta.addEventListener('paste', () => { clearTimeout(timer); setTimeout(runParse, 40); });
  previewEl.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-ably-sku]');
    if (!sel) return;
    chosenSku = sel.value;
    // 고른 상품의 재고 숫자까지 다시 보여 주기 위해 카드만 다시 그린다
    paintPreview();
  });

  $('[data-cancel]', m.el).addEventListener('click', m.close);
  regBtn.addEventListener('click', async () => {
    if (busy || !parsed || !parsed.ok || !chosenSku) return;
    if (!requirePerm('can_outbound')) return;
    const product = ST.products.find((p) => p.sku === chosenSku);
    if (!product) { toast('재고 상품을 골라 주세요', 'err'); return; }
    busy = true;
    updateFooter();
    try {
      const res = await ST.store.registerManualOrder({
        store_id: ABLY_STORE_ID,
        order_no: parsed.orderNo,
        sku: chosenSku,
        qty: parsed.qty,
        recipient: parsed.recipient,
        recipient_phone: parsed.recipientPhone,
        recipient_address: parsed.address,
        shipping_memo: parsed.memo
      });
      if (!res || res.ok === false) {
        toast(ablyErrorText(res), 'err', 5200);
        busy = false;
        updateFooter();
        if (res && res.error === 'duplicate_order') { try { await reload(); } catch (e) {} renderOutbound(); }
        return;
      }
      const doneQty = Number(res.qty || parsed.qty);
      const recipient = parsed.recipient || res.recipient || '';
      const orderNo = res.order_no || parsed.orderNo;
      const stockNote = res.stock != null ? ' · 남은 재고 ' + res.stock + '대' : '';
      m.close();
      try { await reload(); } catch (e) {}
      renderOutbound();
      toast('에이블리 주문 등록 · ' + formatProductName(product.name) + ' ' + doneQty + '대 재고 차감' + stockNote + ' · 송장 대기로 올렸습니다', 'ok', 4800);
      flashOk('에이블리 주문 등록', recipient + ' / ' + orderNo);
      if (res.oversell) toast('예약이 실물 재고를 넘었습니다. 재고를 확인해 주세요', 'err', 5200);
    } catch (err) {
      toast('에이블리 주문을 등록하지 못했습니다: ' + (err && err.message ? err.message : ''), 'err', 5600);
      busy = false;
      updateFooter();
    }
  });

  setTimeout(() => { try { ta.focus(); } catch (e) {} }, 60);
}

/* ---------------- 반품 완료 확인 대기 ----------------
   반품 완료(RETURNED / R40)는 재고를 자동으로 올리지 않는다(파손일 수 있다).
   서버가 analo-sync 로 감지해 큐에 쌓고, 여기서 양품(재고 +1) / 파손·폐기(재고 유지)를 고른다. */

const RET_CHANNEL = { NAVER: '네이버', CAFE24: '카페24' };

function canResolveReturn() {
  return can('can_outbound') || can('can_inbound') || can('can_adjust_stock') || can('is_admin');
}

function returnProductName(row) {
  const p = productsById().get(row.sku);
  return formatProductName((p && p.name) || row.product_name || row.sku || '');
}

function renderReturns() {
  const panel = $('#returnPanel');
  const rowsEl = $('#retRows');
  const foot = $('#retFoot');
  if (!panel || !rowsEl) return;
  const list = (ST.returns || []).slice();
  panel.hidden = list.length === 0;
  if (!list.length) {
    rowsEl.innerHTML = '';
    if (foot) foot.innerHTML = '';
    return;
  }
  const count = $('#retCount');
  if (count) count.textContent = String(list.length);
  const allowed = canResolveReturn();
  rowsEl.innerHTML = list.map((r) => {
    const id = Number(r.id);
    const channel = RET_CHANNEL[r.platform] || (r.platform || '');
    const cls = String(r.platform || '').toLowerCase();
    const when = fmtDateTime(r.returned_at);
    const qty = Number(r.qty || 1);
    const name = esc(returnProductName(r));
    const sku = esc(r.sku || '');
    const buyer = esc(r.buyer_name || '');
    const held = Number(r.auto_released_qty || 0);
    const busy = ST.returnsBusy === id;
    const meta = [];
    if (buyer) meta.push('주문자 ' + buyer);
    meta.push('수량 ' + qty + '대');
    const heldNote = held > 0
      ? '<span class="warn"> · 출고 미완료 ' + held + '대(폐기 선택 시 실물 −' + held + ')</span>'
      : '';
    const actions = allowed
      ? '<button class="btn primary small" type="button" data-ret="' + id + '" data-act="restock"' + (busy ? ' disabled' : '') + '>양품 (재고 +1)</button>' +
        '<button class="btn ghost small" type="button" data-ret="' + id + '" data-act="discard"' + (busy ? ' disabled' : '') + '>파손·폐기 (유지)</button>'
      : '<span class="small dim">출고 권한이 없어 변경할 수 없습니다</span>';
    return '<li class="ret-row">' +
      '<div class="ret-main">' +
        '<div class="ret-line1"><span class="ret-when">' + esc(when) + '</span>' +
          '<span class="ret-ch ' + esc(cls) + '">' + esc(channel) + '</span></div>' +
        '<div class="ret-item">' + name + (sku ? '<span class="mono">' + sku + '</span>' : '') + '</div>' +
        '<div class="ret-meta">' + meta.join(' · ') + heldNote + '</div>' +
      '</div>' +
      '<div class="ret-actions">' + actions + '</div>' +
    '</li>';
  }).join('');
  if (foot) {
    foot.innerHTML = allowed
      ? '양품은 실물 재고를 +1 하고 네이버·카페24에 바로 반영합니다. 파손·폐기는 재고를 올리지 않고 이 알림만 정리합니다.'
      : '';
  }
}

function findReturn(id) {
  return (ST.returns || []).find((r) => String(r.id) === String(id)) || null;
}

async function resolveReturn(id, action) {
  const row = findReturn(id);
  if (!row || ST.returnsBusy) return;
  const qty = Number(row.qty || 1);
  const name = returnProductName(row);
  const isRestock = action === 'restock';
  const ok = await confirmModal({
    title: isRestock ? '양품으로 재고에 넣을까요?' : '파손·폐기로 정리할까요?',
    message: (name || row.sku || '') + ' · ' + qty + '대',
    detail: isRestock
      ? '실물 재고가 ' + qty + '대 늘고, 네이버·카페24 재고도 함께 올라갑니다.'
      : '재고는 올리지 않고 이 알림만 정리합니다.' +
        (Number(row.auto_released_qty || 0) > 0
          ? ' 출고를 안 누른 건이라 실물에서 ' + row.auto_released_qty + '대를 빼서 가용 재고가 늘지 않게 합니다.'
          : ''),
    okText: isRestock ? '양품 (재고 +1)' : '파손·폐기 (유지)'
  });
  if (!ok) return;
  if (!ST.store || typeof ST.store.resolveReturn !== 'function') {
    toast('지금은 반품 처리를 할 수 없습니다(연결 확인)', 'err');
    return;
  }
  ST.returnsBusy = Number(row.id);
  renderReturns();
  try {
    const res = await ST.store.resolveReturn(row.id, action);
    if (res && res.ok === false) {
      const map = {
        already_resolved: '이미 처리된 반품입니다. 화면을 새로고침합니다.',
        forbidden: '반품 처리 권한이 없습니다.',
        unknown_id: '목록에서 사라진 반품입니다. 새로고침합니다.',
        BELOW_RESERVED: '미출고 예약보다 적어져 처리하지 못했습니다. 재고를 확인하세요.',
        bad_action: '처리 방식을 알 수 없습니다.'
      };
      toast(map[res.error] || ('처리하지 못했습니다: ' + (res.error || '')), 'err', 5200);
    } else if (isRestock) {
      toast('양품으로 재고 +' + qty + ' 했습니다 (네이버·카페24 반영)', 'ok', 3600);
      flashOk('반품 양품', '+' + qty + '대');
    } else {
      toast('파손·폐기로 정리했습니다. 재고는 그대로입니다', 'ok', 3600);
    }
  } catch (err) {
    toast('반품을 처리하지 못했습니다: ' + (err && err.message ? err.message : ''), 'err', 5200);
  } finally {
    ST.returnsBusy = null;
    renderReturns();
  }
}

/* ---------------- 재고 동기화 급락 보류(BLOCKED) 알림 (마이그레이션 024) ----------------
   채널 재고와 사이트 재고가 크게 달라 자동 반영이 멈춘 리스팅(급락 차단)을 화면 맨 위 빨간 배너로 알린다.
   0건이면 배너를 숨긴다. [보류 내역 보기] → 카드별 [확인 후 그대로 반영] / [재고 수정하러 가기],
   아래에 [전체 확인 후 반영]. 승인은 그 리스팅의 최신 BLOCKED 1건만 1회 급락 가드를 통과시킨다. */

let syncBlockSig = '';
async function refreshSyncBlocked() {
  if (!ST.store || typeof ST.store.loadBlockedSync !== 'function') return;
  if (ST.syncBlockBusy) return;
  try {
    const res = await ST.store.loadBlockedSync();
    ST.syncBlocked = res && res.ok !== false ? syncBlockItems(res) : [];
  } catch (e) {
    /* 폴링 실패는 조용히 넘기고 다음 주기에 다시 — 마지막으로 받은 목록은 그대로 둔다 */
  }
  const sig = JSON.stringify((ST.syncBlocked || []).map((it) => [it.listing_id, it.target_qty, it.last_pushed_qty, it.blocked_at]));
  const changed = sig !== syncBlockSig;
  syncBlockSig = sig;
  renderSyncBlockBanner();
  /* 목록이 그대로면 열려 있는 모달도 다시 그리지 않는다 */
  if (ST.syncBlockModal && changed) renderSyncBlockedModal();
}

function renderSyncBlockBanner() {
  const n = (ST.syncBlocked || []).length;
  const banner = $('#syncBlockBanner');
  if (banner) banner.hidden = n === 0;
  const countEl = $('#syncBlockCount');
  if (countEl) countEl.textContent = String(n);
  ['#tabStockBlockBadge', '#tabStockBlockBadgeM'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.hidden = n === 0;
    el.textContent = String(n);
  });
}

function syncBlockedProductName(item) {
  const p = productsById().get(item.sku);
  return syncBlockProductName(item, (p && p.name) || item.product_name || '');
}

function syncBlockedItemHtml(item) {
  const lid = Number(item.listing_id);
  const name = esc(syncBlockedProductName(item));
  const sub = esc(syncBlockSubline(item));
  const chLabel = esc(syncBlockChannelLabel(item));
  const chKey = syncBlockChannelKey(item);
  const shift = esc(syncBlockShiftText(item));
  const reason = String(item.blocked_reason || '').trim();
  const when = esc(fmtDateTime(item.blocked_at));
  const busy = ST.syncBlockBusy;
  return '<li class="sb-card" data-sb-listing="' + lid + '">' +
    '<div class="sb-card-main">' +
      '<div class="sb-line1"><span class="ch ' + esc(chKey) + '">' + chLabel + '</span>' +
        '<span class="sb-when">' + when + '</span></div>' +
      '<div class="sb-item">' + name + (sub ? '<span class="sb-sub">' + sub + '</span>' : '') + '</div>' +
      '<div class="sb-shift">' + shift + '</div>' +
      (reason ? '<div class="sb-reason">보류 사유: ' + esc(reason) + '</div>' : '') +
    '</div>' +
    '<div class="sb-actions">' +
      '<button class="btn primary small" type="button" data-sb-approve="' + lid + '"' + (busy ? ' disabled' : '') + '>확인 후 그대로 반영</button>' +
      '<button class="btn ghost small" type="button" data-sb-edit="' + esc(item.sku || '') + '"' + (busy ? ' disabled' : '') + '>재고 수정하러 가기</button>' +
    '</div>' +
  '</li>';
}

function openSyncBlockedModal() {
  if (ST.syncBlockModal) { renderSyncBlockedModal(); return; }
  const m = openModal({
    title: '재고 동기화 보류',
    sub: '채널 재고와 사이트 재고가 크게 달라 자동 반영을 멈췄습니다. 내용을 확인하고 그대로 반영할지 정하세요.',
    size: 'wide',
    body: '<div id="sbBody"></div>',
    footer: '<span class="spacer" id="sbFootNote"></span>' +
      '<button class="btn ghost" type="button" data-sb-close>닫기</button>' +
      '<button class="btn primary" type="button" data-sb-approve-all>전체 확인 후 반영</button>',
    onClose: () => { ST.syncBlockModal = null; }
  });
  ST.syncBlockModal = m;
  m.el.addEventListener('click', onSyncBlockedModalClick);
  renderSyncBlockedModal();
}

function renderSyncBlockedModal() {
  const m = ST.syncBlockModal;
  if (!m) return;
  const body = $('#sbBody', m.el);
  if (!body) return;
  const items = ST.syncBlocked || [];
  const allBtn = $('[data-sb-approve-all]', m.el);
  const note = $('#sbFootNote', m.el);
  if (!items.length) {
    body.innerHTML = '<div class="sb-empty">보류 중인 재고 동기화가 없습니다.</div>';
    if (allBtn) allBtn.hidden = true;
    if (note) note.textContent = '';
    return;
  }
  body.innerHTML = '<ul class="sb-list">' + items.map(syncBlockedItemHtml).join('') + '</ul>' +
    '<div class="sb-hint">[확인 후 그대로 반영]을 누르면 사이트 수량을 채널에 바로 보냅니다(급락 차단 1회 통과). ' +
    '잘못 줄인 재고라면 [재고 수정하러 가기]로 사이트 재고를 먼저 고치세요.</div>';
  if (allBtn) {
    allBtn.hidden = false;
    allBtn.disabled = !!ST.syncBlockBusy;
    allBtn.textContent = '전체 확인 후 반영 (' + items.length + '건)';
  }
  if (note) note.textContent = '보류 ' + items.length + '건';
}

function onSyncBlockedModalClick(ev) {
  const t = ev.target.closest('button');
  if (!t) return;
  if (t.hasAttribute('data-sb-close')) { const m = ST.syncBlockModal; if (m) m.close(); return; }
  if (t.hasAttribute('data-sb-approve-all')) {
    approveBlockedItems((ST.syncBlocked || []).map((it) => it.listing_id), true);
    return;
  }
  if (t.hasAttribute('data-sb-approve')) {
    approveBlockedItems([Number(t.getAttribute('data-sb-approve'))], false);
    return;
  }
  if (t.hasAttribute('data-sb-edit')) {
    gotoSyncBlockedStock(t.getAttribute('data-sb-edit'));
  }
}

async function approveBlockedItems(listingIds, isBatch) {
  if (ST.syncBlockBusy) return;
  const ids = (listingIds || []).map(Number).filter((n) => n > 0);
  const items = (ST.syncBlocked || []).filter((it) => ids.indexOf(Number(it.listing_id)) !== -1);
  if (!items.length) return;

  const ok = await confirmModal({
    title: items.length === 1
      ? syncBlockConfirmTitle(items[0])
      : '정말 보류 ' + items.length + '건을 그대로 반영할까요?',
    message: items.length === 1
      ? syncBlockedProductName(items[0])
      : '채널 재고를 사이트 재고로 바꿉니다 (보류 ' + items.length + '건)',
    detail: items.length === 1
      ? (String(items[0].blocked_reason || '').trim() + ' · ' +
         '반영하면 곧바로 채널에 보내고, 그 뒤부터는 정상 동기화로 돌아갑니다.')
      : syncBlockBatchDetail(items),
    okText: isBatch ? '전체 확인 후 반영' : '확인 후 그대로 반영'
  });
  if (!ok) return;
  if (!ST.store || typeof ST.store.approveBlocked !== 'function') {
    toast('지금은 보류를 승인할 수 없습니다(연결 확인)', 'err');
    return;
  }

  ST.syncBlockBusy = true;
  renderSyncBlockedModal();
  try {
    const res = await ST.store.approveBlocked(ids);
    if (res && res.ok === false) {
      const map = {
        forbidden: '보류 승인 권한이 없습니다(관리자·재고 조정 권한).',
        empty: '승인할 보류가 없습니다.'
      };
      toast(map[res.error] || ('승인하지 못했습니다: ' + (res.error || '')), 'err', 5200);
    } else if (res && Number(res.approved) === 0) {
      /* 다른 기기·사람이 먼저 처리해 이미 BLOCKED 가 없어진 경우 */
      toast('이미 정리된 보류입니다. 목록을 새로 고칩니다', 'ok', 3600);
    } else {
      const n = Number(res && res.approved) || ids.length;
      toast('재고 동기화 보류 ' + n + '건을 그대로 반영합니다. 잠시 뒤 채널 재고가 바뀝니다', 'ok', 4200);
    }
  } catch (err) {
    toast('보류를 승인하지 못했습니다: ' + (err && err.message ? err.message : ''), 'err', 5200);
  } finally {
    ST.syncBlockBusy = false;
    await refreshSyncBlocked();
    if (ST.syncBlockModal && (ST.syncBlocked || []).length === 0) {
      ST.syncBlockModal.close();
      toast('보류된 재고 동기화가 모두 정리됐습니다', 'ok', 3600);
    } else {
      renderSyncBlockedModal();
    }
  }
}

/* [재고 수정하러 가기] — 재고 탭으로 옮겨 그 SKU 를 검색해 보여 준다. */
function gotoSyncBlockedStock(sku) {
  const m = ST.syncBlockModal;
  if (m) { ST.syncBlockModal = null; m.close(); }
  const term = String(sku || '');
  ST.stockFilter = { model: '', color: '', capacity: '', inStock: false };
  ST.stockSearch = term;
  const search = $('#stockSearch');
  if (search) search.value = term;
  setView('stock');
  setTimeout(() => {
    const rows = $$('#stockTable tbody tr[data-sku]');
    const row = rows.find((r) => r.dataset.sku === term);
    if (row) {
      try { row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      row.classList.add('sb-flash');
      setTimeout(() => row.classList.remove('sb-flash'), 2400);
    }
    if (search) { try { search.focus(); } catch (e) {} }
  }, 80);
}

/* 날짜가 바뀌었으면 기준일을 옮긴다. 지난 날짜 송장은 자동으로 '이전 미출고'로 넘어간다. */
function refreshDay() {
  const day = kstDateKey();
  if (day && day !== ST.day) {
    ST.day = day;
    if (ST.current && !isActiveToday(ST.current.shipment, day)) { ST.current = null; ST.lastScan = null; }
    ST.listFilter = 'all';
  }
  return ST.day;
}

function canCloseDay() {
  return can('can_outbound') || can('can_adjust_stock');
}

/* 오늘 화면의 네 묶음. 오늘 마감한 송장은 목록에서 내리고, 송장번호 없는 미발송 주문은 계속 남긴다. */
function outboundGroups() {
  const day = refreshDay();
  const split = splitShipments(ST.shipments, day);
  const closed = new Set();
  split.todayClosed.forEach((s) => closed.add(shipmentKey(s)));
  const ready = [];
  const wait = [];
  const done = [];
  const past = [];
  split.todayOpen.forEach((s) => {
    if (needsTracking(s)) { wait.push(s); return; }
    if (closed.has(shipmentKey(s))) return;
    ready.push(s);
  });
  split.todayDone.forEach((s) => done.push(s));
  split.pastOpen.forEach((s) => {
    if (needsTracking(s) || closed.has(shipmentKey(s))) return;
    past.push(s);
  });
  return { day: day, ready: ready, wait: wait, done: done, past: past, split: split };
}

function sortOut(list) {
  const arr = list.slice();
  const mode = ST.listSort;
  if (mode === 'name') arr.sort((a, b) => String(a.recipient || '').localeCompare(String(b.recipient || ''), 'ko'));
  else if (mode === 'new') arr.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  else arr.sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0) ||
    String(shipLabel(a)).localeCompare(String(shipLabel(b))));
  return arr;
}

function matchesQuery(s, q) {
  if (!q) return true;
  if (norm(s.recipient).indexOf(q) !== -1) return true;
  if (norm(trackingText(s)).indexOf(q) !== -1) return true;
  if (norm(shipLabel(s)).indexOf(q) !== -1) return true;
  if (norm(s.order_no).indexOf(q) !== -1) return true;
  return itemsOf(s).some((i) =>
    norm(i.clean_item_name).indexOf(q) !== -1 || norm(i.raw_item_name).indexOf(q) !== -1 || norm(i.sku).indexOf(q) !== -1);
}

function listRows(groups) {
  const q = norm(ST.listQuery);
  const rows = [];
  const push = (arr, group) => arr.forEach((s) => { if (matchesQuery(s, q)) rows.push({ s: s, group: group }); });
  if (ST.listFilter === 'ready') push(sortOut(groups.ready), 'ready');
  else if (ST.listFilter === 'wait') push(sortOut(groups.wait), 'wait');
  else if (ST.listFilter === 'done') push(sortOut(groups.done), 'done');
  else if (ST.listFilter === 'past') push(sortOut(groups.past), 'past');
  else {
    /* 지금 찍을 수 있는 박스가 위로 오게: 검수 가능 → 송장 대기 */
    push(sortOut(groups.ready), 'ready');
    push(sortOut(groups.wait), 'wait');
  }
  return rows;
}

function renderKpi(g) {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('kpiReady', g.ready.length);
  set('kpiWait', g.wait.length);
  set('kpiDone', g.done.length);
  set('kpiPast', g.past.length);
  const pastBtn = $('#outKpi .kpi.past');
  if (pastBtn) pastBtn.classList.toggle('has', g.past.length > 0);
  $$('#outKpi .kpi').forEach((b) => b.classList.toggle('on', b.dataset.filter === ST.listFilter));
  const dayEl = $('#outDayLabel');
  if (dayEl) dayEl.textContent = g.day.slice(5).replace('-', '/') + ' 기준';
  const info = dayCloseInfo(g.day);
  const closeBtn = $('#btnCloseDay');
  const reopenBtn = $('#btnReopenDay');
  if (closeBtn) closeBtn.hidden = !(canCloseDay() && !info && g.ready.length > 0);
  if (reopenBtn) reopenBtn.hidden = !(canCloseDay() && !!info);
}

function renderListChips(g) {
  const el = $('#listChips');
  if (!el) return;
  const count = {
    all: g.ready.length + g.wait.length,
    ready: g.ready.length,
    wait: g.wait.length,
    done: g.done.length,
    past: g.past.length
  };
  el.innerHTML = LIST_FILTERS.map((f) =>
    '<button class="lchip' + (ST.listFilter === f.key ? ' on' : '') + '" type="button" data-filter="' + f.key + '"' +
      ' role="tab" aria-selected="' + (ST.listFilter === f.key ? 'true' : 'false') + '">' +
      f.label + ' <b>' + (count[f.key] || 0) + '</b></button>'
  ).join('');
}

function shortDate(value) {
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '/' + pad(d.getDate());
}

function trackingHtml(s) {
  if (isTrackingMissing(s)) {
    const dispatchable = !!dispatchPlatform(s) && !isAblyManualOrder(s) && can('can_outbound');
    const label = isAblyManualOrder(s) ? '에이블리' : (dispatchable ? '송장 등록' : '송장 미발급');
    return '<span class="olrow-notrack' + (dispatchable ? ' dispatch' : '') + '"' +
      (dispatchable ? ' title="티켓에서 로젠 송장번호를 입력하면 쇼핑몰에 바로 발송처리됩니다"' : '') + '>' +
      esc(label) + '</span>';
  }
  const t = String(shipLabel(s));
  const tail = t.match(/(\d{4})$/);
  if (!tail) return '<span class="mono">' + esc(t) + '</span>';
  return '<span class="mono">' + esc(t.slice(0, t.length - 4)) + '<b>' + esc(tail[1]) + '</b></span>';
}

function listRowHtml(s, group, active, prodMap) {
  const items = itemsOf(s);
  const scanned = items.reduce((a, b) => a + Math.min(b.scanned_qty, b.required_qty), 0);
  const qty = items.reduce((a, b) => a + b.required_qty, 0) || s.total_qty || 0;
  const chan = channelBadge(s);
  const tags = [];
  if (group === 'ready') tags.push('<span class="badge blue">검수 가능</span>');
  else if (group === 'wait') tags.push('<span class="badge neutral">송장 대기</span>');
  else if (group === 'done') tags.push('<span class="badge ok">완료</span>');
  else tags.push('<span class="badge tag">이전 주문</span>');
  (s.tags || []).slice(0, 2).forEach((t) => tags.push('<span class="badge tag">' + esc(t) + '</span>'));
  const map = prodMap || productsById();
  const summary = items.length
    ? items.map((i) => {
      if (!i.sku) return i.clean_item_name || i.raw_item_name;
      const hit = map.get(i.sku);
      return formatProductName((hit && hit.name) || i.clean_item_name || '');
    }).join(' / ')
    : '품목 없음';
  /* 로젠 엑셀 선택 체크박스: 목록의 '송장 대기' 행 중 실제 로젠 대상(isLogenTarget)만 */
  const shipKey = shipmentKey(s);
  const pickable = group === 'wait' && isLogenTarget(s);
  const picked = pickable && ST.logenPicked instanceof Set && ST.logenPicked.has(shipKey);
  return '<div class="olrow ' + group + (active === shipmentKey(s) ? ' active' : '') + (pickable && picked ? ' picked' : '') + '" data-ship="' + esc(shipmentKey(s)) + '"' +
      ' role="button" tabindex="0" aria-label="' + esc((s.recipient || '수하인 없음') + (chan ? ' ' + chan.label : '') + ' ' + trackingText(s)) + '">' +
    (pickable ? '<label class="olrow-check" title="로젠 엑셀에 넣을 주문 선택">' +
      '<input type="checkbox" data-logen-pick="' + esc(shipmentKey(s)) + '"' + (picked ? ' checked' : '') +
        ' aria-label="' + esc((s.recipient || '수하인 없음') + ' 로젠 엑셀 선택') + '" /></label>' : '') +
    '<div class="olrow-body">' +
      '<div class="olrow-line"><span class="olrow-name">' + esc(s.recipient || '수하인 없음') + '</span>' + channelBadgeHtml(s) + tags.join('') + '</div>' +
      '<div class="olrow-sub">' +
        '<span class="olrow-track">' + trackingHtml(s) + (group === 'past' ? ' <span class="olrow-date">' + esc(shortDate(s.created_at)) + '</span>' : '') + '</span>' +
        '<span class="olrow-items">' + esc(summary) + '</span>' +
        '<span class="olrow-prog' + (group === 'done' ? ' done' : '') + '">' + (group === 'done' ? '완료' : scanned + '/' + qty) + '</span>' +
      '</div>' +
    '</div>' +
  '</div>';
}

function lastImportText() {
  const meta = readJson(META_KEY, null);
  if (!meta || !meta.at) return '';
  return '최근 송장 파일 ' + fmtDateTime(meta.at) + ' · ' + (meta.count || 0) + '건';
}

function renderFoot(g) {
  const el = $('#outFoot');
  if (!el) return;
  const info = dayCloseInfo(g.day);
  const parts = [];
  parts.push('<span class="dim small mono">' + esc(g.day.replace(/-/g, '.')) + '</span>');
  parts.push('<span class="dim small">검수 가능 ' + g.ready.length + ' · 송장 대기 ' + g.wait.length + ' · 완료 ' + g.done.length + '</span>');
  const last = lastImportText();
  if (last) parts.push('<span class="dim small">' + esc(last) + '</span>');
  if (info) parts.push('<span class="dim small">오늘 ' + (info.count || 0) + '건 목록 마감됨</span>');
  el.innerHTML = parts.join('<span class="foot-dot"></span>');
}

function listEmptyHtml(g) {
  if (ST.storeError) return '<div class="ol-empty"><div class="ol-empty-title">데이터를 불러오지 못했습니다</div><div class="ol-empty-sub">' + esc(ST.storeError.message || '') + '</div></div>';
  if (ST.listQuery) {
    return '<div class="ol-empty"><div class="ol-empty-title">검색 결과가 없습니다</div><div class="ol-empty-sub">수하인, 운송장 끝 4자리, 품목명으로 다시 찾아보세요.</div></div>';
  }
  const map = {
    all: ['오늘 검수할 송장이 없습니다', g.past.length ? '이전 미출고 ' + g.past.length + '건은 바로 검수할 수 있습니다.' : '송장번호가 없는 주문은 송장 대기로 표시됩니다.'],
    ready: ['검수 가능한 송장이 없습니다', '송장번호가 붙으면 이 목록으로 옮겨옵니다.'],
    wait: ['송장 대기 중인 주문이 없습니다', '주문만 수집된 건이 여기에 회색으로 표시됩니다.'],
    done: ['오늘 검수 완료한 송장이 없습니다', '품목을 모두 스캔하면 자동으로 완료됩니다.'],
    past: ['이전 미출고 송장이 없습니다', '자정이 지난 미완료 송장이 여기에 쌓입니다.']
  };
  const m = map[ST.listFilter] || map.all;
  return '<div class="ol-empty"><div class="ol-empty-title">' + m[0] + '</div><div class="ol-empty-sub">' + m[1] + '</div></div>';
}

function renderOutList(groups) {
  const wrap = $('#outRows');
  if (!wrap) return;
  const rows = listRows(groups);
  const active = ST.current ? shipmentKey(ST.current.shipment) : null;
  const prodMap = productsById();
  wrap.innerHTML = rows.length ? rows.map((r) => listRowHtml(r.s, r.group, active, prodMap)).join('') : listEmptyHtml(groups);
  renderFoot(groups);
}

function badgeHtml(tag) {
  if (!tag) return '';
  return '<span class="badge tag">' + esc(tag) + '</span>';
}

/* 오늘 목록에 없는 송장을 열었을 때 이유를 달아 준다 */
function ticketDayBadge(ship) {
  const state = dayState(ship, refreshDay());
  if (needsTracking(ship)) return '<span class="badge neutral">송장 대기</span>';
  if (state === 'past') return '<span class="badge tag">이전 주문</span>';
  if (state === 'closed') return '<span class="badge neutral">목록 마감</span>';
  return '';
}

function colorLabelOf(code) {
  if (!code) return '';
  for (let i = 0; i < COLORS.length; i++) if (COLORS[i].code === code) return COLORS[i].label;
  return code;
}

function specLineHtml(name) {
  const spec = parseItemName(name || '');
  const bits = [];
  if (spec.model) bits.push('<span><i>기종</i>아이폰 ' + esc(spec.model) + '</span>');
  if (spec.storage) bits.push('<span><i>용량</i>' + esc(spec.storage) + '</span>');
  if (spec.color) bits.push('<span><i>색상</i>' + esc(colorLabelOf(spec.color)) + '</span>');
  return bits.length > 1 ? '<div class="item-spec">' + bits.join('') + '</div>' : '';
}

function recentDoneHtml(g) {
  const rows = sortOut(g.done).slice(0, 5);
  if (!rows.length) return '';
  return '<div class="recent-done"><div class="recent-done-head">최근 검수 완료</div>' +
    rows.map((s) => '<div class="recent-done-row"><span>' + esc(s.recipient || '수하인 없음') + '</span>' +
      '<span class="mono dim">' + esc(trackingText(s)) + '</span>' +
      '<span class="dim small">' + esc(fmtTime(s.completed_at || s.created_at)) + '</span></div>').join('') +
    '</div>';
}

function ticketEmptyHtml() {
  const g = outboundGroups();
  const open = g.ready.length + g.wait.length;
  let title = '스캔하거나 목록에서 송장을 고르세요';
  let sub = '운송장 바코드를 읽으면 수하인과 품목이 바로 열립니다. 이어서 상품 바코드를 스캔하세요.';
  if (!open && g.past.length) {
    title = '오늘 목록은 비어 있습니다';
    sub = '이전 미출고 ' + g.past.length + '건은 바로 검수할 수 있습니다. 왼쪽에서 고르거나 운송장을 스캔하세요.';
  } else if (!open && !g.past.length) {
    title = '오늘 검수할 송장이 없습니다';
    sub = '수집된 주문이 없으면 새로고침을 눌러 보세요. 새 송장 파일이 필요하면 더보기의 송장 파일 수동 등록을 씁니다.';
  }
  const info = dayCloseInfo(g.day);
  if (info) sub = '오늘 송장 ' + (info.count || 0) + '건을 목록에서 마감했습니다. 더보기에서 마감 취소를 누르면 다시 보입니다.';
  return '<div class="ticket empty"><div class="empty-state compact">' +
    '<div class="empty-title">' + esc(title) + '</div>' +
    '<div class="empty-sub">' + esc(sub) + '</div>' +
    '<div class="empty-steps"><span class="empty-step"><b>1</b> 송장 스캔</span><span class="empty-step"><b>2</b> 상품 스캔</span><span class="empty-step"><b>3</b> 자동 완료</span></div>' +
    recentDoneHtml(g) +
  '</div></div>';
}

/* 송장 등록 및 발송처리 입력칸 (네이버·카페24 '송장 대기' 티켓)
   · 바코드 스캐너는 숫자를 타이핑하고 Enter 를 보낸다 → Enter 로 바로 제출.
   · 실패하면 빨간 안내를 띄우고 상태(송장 대기)를 바꾸지 않는다. 입력값은 유지. */
function dispatchPanelHtml(ship) {
  const label = dispatchChannelLabel(ship) || '쇼핑몰';
  const busy = ST.dispatchBusy;
  return '<div class="dispatch-panel' + (busy ? ' busy' : '') + '">' +
    '<div class="dispatch-text">' +
      '<b>' + esc(label) + ' 발송처리</b>' +
      '<span>로젠 송장번호를 입력하거나 바코드를 찍으세요. 등록하면 ' + esc(label) +
        '에 바로 발송처리되고 이 주문은 <b>검수 가능</b>으로 넘어갑니다. 재고는 그대로입니다.</span>' +
    '</div>' +
    '<div class="dispatch-row">' +
      '<input class="input mono" data-dispatch-tracking type="text" inputmode="numeric" autocomplete="off" spellcheck="false"' +
        ' placeholder="로젠 송장번호 (숫자 8~14자리)" aria-label="로젠 송장번호" value="' + esc(ST.dispatchValue || '') + '"' +
        (busy ? ' disabled' : '') + ' />' +
      '<button class="btn small primary" data-act="dispatch" type="button"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '발송처리 중…' : '송장 등록 및 발송처리') + '</button>' +
    '</div>' +
    (ST.dispatchError ? '<div class="dispatch-error" role="alert">' + esc(ST.dispatchError) + '</div>' : '') +
  '</div>';
}

function focusDispatchInput() {
  const el = $('[data-dispatch-tracking]');
  if (!el) return false;
  try { el.focus({ preventScroll: true }); el.select(); } catch (e) {}
  return true;
}

function renderTicket() {
  const wrap = $('#ticketWrap');
  if (!wrap) return;
  if (ST.storeError) { renderStoreError(ST.storeError); return; }
  if (!ST.current || !ST.current.shipment) {
    wrap.innerHTML = ticketEmptyHtml();
    return;
  }
  const ship = ST.current.shipment;
  const items = ST.current.items || [];
  const totalRequired = items.reduce((a, b) => a + b.required_qty, 0);
  const totalScanned = items.reduce((a, b) => a + Math.min(b.scanned_qty, b.required_qty), 0);
  const firstPending = items.findIndex((i) => i.scanned_qty < i.required_qty);
  const prodMap = productsById();
  const unmapped = items.filter((i) => !i.sku).length;
  const noTrack = isTrackingMissing(ship);
  const ablyManual = isAblyManualOrder(ship);
  const ablyPackingReady = isAblyPackingReady(ship);
  const ablyPackingWait = isAblyPackingWaiting(ship);
  const waitingTrack = needsTracking(ship);
  const dispatchable = canDispatch(ship, can('can_outbound'));
  const doneShip = String(ship.status) === 'completed';
  const titleOf = (it) => {
    const product = it.sku ? prodMap.get(it.sku) : null;
    return product ? formatProductName(product.name) : (it.clean_item_name || it.raw_item_name);
  };

  const rows = items.map((it, idx) => {
    const done = it.scanned_qty >= it.required_qty;
    const next = idx === firstPending;
    const title = titleOf(it);
    const rawShown = norm(it.raw_item_name) !== norm(title) ? it.raw_item_name : '';
    return '<li class="item ' + (done ? 'done' : next ? 'next' : '') + '">' +
      '<div class="item-num">' + pad(idx + 1) + '</div>' +
      '<div class="item-main">' +
        '<div class="item-name">' + esc(title) + '</div>' +
        specLineHtml(title) +
        (rawShown ? '<div class="item-sub">명세 표기: ' + esc(rawShown) + '</div>' : '') +
        '<div class="item-sku">' + (it.sku ? esc(it.sku) : '<span class="item-warn">상품 미연결</span>') +
        (it.tag ? ' <span class="badge tag" style="height:18px;font-size:11px">' + esc(it.tag) + '</span>' : '') +
        '</div>' +
      '</div>' +
      '<div class="item-qty">' + it.scanned_qty + '<span class="of">/' + it.required_qty + '</span></div>' +
      '</li>';
  }).join('');

  wrap.innerHTML = '<div class="ticket' + (doneShip ? ' is-done' : '') + '">' +
    '<div class="ticket-top">' +
      '<div class="ticket-tags">' +
        channelBadgeHtml(ship) +
        '<span class="badge ' + (doneShip ? 'ok' : waitingTrack ? 'neutral' : 'blue') + '">' + (doneShip ? '검수 완료' : waitingTrack ? '송장 대기' : (isAblyTrackingIssued(ship) ? '검수 가능' : '검수 중')) + '</span>' +
        (noTrack || doneShip ? '' : ticketDayBadge(ship)) +
        (ship.tags || []).map(badgeHtml).join('') +
        (ship.batch_label ? '<span class="badge neutral">' + esc(ship.batch_label) + '</span>' : '') +
      '</div>' +
      '<div class="ticket-progress"><b>' + totalScanned + '</b> / ' + totalRequired + '</div>' +
    '</div>' +
    '<div class="ticket-head">' +
      '<div class="ticket-recipient">' + esc(ship.recipient || '수하인 없음') + '</div>' +
      '<div class="ticket-meta">' +
        '<span class="tracking mono' + (noTrack ? ' notrack' : '') + '">' + esc(trackingText(ship)) + '</span>' +
        '<span>품목 ' + items.length + '건</span>' +
        '<span>총 ' + totalRequired + '개</span>' +
        (ship.order_no ? '<span>주문 ' + esc(ship.order_no) + '</span>' : '') +
      '</div>' +
      (ablyPackingReady
        ? '<div class="ticket-note ok">로젠 송장을 뽑아 포장 대기로 넘긴 주문입니다. 포장이 끝나면 아래 수동 출고 완료 (바코드 없이)를 눌러 마감하세요.</div>'
        : noTrack
          ? '<div class="ticket-note">' + (ablyManual
              ? '송장번호 없는 에이블리 수동 주문입니다. 로젠 송장을 뽑았으면 포장 대기로 넘기기, 포장까지 끝났으면 수동 출고 완료 (바코드 없이)를 누르세요.'
              : dispatchable
                ? '아직 송장번호가 없습니다. 아래 칸에 로젠 송장번호를 입력하거나 바코드를 찍으면 쇼핑몰에 바로 발송처리됩니다.'
                : '송장번호가 아직 없습니다. 송장번호가 등록되면 이 주문을 스캔 검수할 수 있습니다.') + '</div>'
          : '') +
    '</div>' +
    (dispatchable ? dispatchPanelHtml(ship) : '') +
    '<ul class="items">' + rows + '</ul>' +
    (ablyPackingWait && can('can_outbound')
      ? '<div class="ably-issue">' +
          '<div class="ably-issue-text"><b>로젠 송장을 뽑았나요?</b>' +
            '<span>송장번호를 적으면 함께 저장하고, 비워 두면 에이블리로 둡니다.</span></div>' +
          '<input class="input mono" data-ably-tracking type="text" inputmode="numeric" autocomplete="off" spellcheck="false" ' +
            'placeholder="로젠 송장번호 (비워 두면 에이블리 유지)" aria-label="로젠 송장번호 (선택)" />' +
          '<button class="btn small primary" data-act="ably-issue" type="button">포장 대기로 넘기기</button>' +
        '</div>'
      : '') +
    '<div class="ticket-actions">' +
      (doneShip
        ? '<span class="ticket-done-note">' + esc(fmtDateTime(ship.completed_at || ship.created_at)) + ' 검수 완료 · 재고 차감됨</span>'
        : '<button class="btn small" data-act="undo"' + (ST.lastScan ? '' : ' disabled') + '>직전 스캔 취소</button>' +
          '<button class="btn small" data-act="manual">수량 직접 입력</button>' +
          (unmapped ? '<button class="btn small" data-act="map">상품 미연결 연결 (' + unmapped + ')</button>' : '') +
          ((!noTrack || ablyManual) && can('can_outbound')
            ? '<button class="btn small primary" data-act="mcomplete" type="button">수동 출고 완료 (바코드 없이)</button>'
            : '')) +
      '<button class="btn small ghost" data-act="clear">목록으로</button>' +
    '</div>' +
  '</div>';
}

function renderScanState() {
  const btn = $('#btnSound');
  if (btn) {
    btn.textContent = settings.sound ? '소리 켬' : '소리 끔';
    btn.classList.toggle('off', !settings.sound);
  }
  const hint = $('#scanHint');
  if (hint && !hint.textContent) { hint.textContent = SCAN_HINT_DEFAULT; hint.className = 'scan-hint'; }
}

/* 목록에 없는 운송장을 스캔했을 때: 모달 없이 작업대 위에 안내만 띄운다. 다음 정상 박스를 찍으면 바로 이어서 진행된다. */
function renderScanMiss() {
  const el = $('#scanMiss');
  if (!el) return;
  const miss = ST.scanMiss;
  if (!miss) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="miss-panel">' +
    '<div class="miss-body"><div class="miss-title">미등록 송장 <span class="mono">' + esc(miss.code) + '</span></div>' +
    '<div class="miss-sub">수집이 늦었거나 주문에만 등록된 건일 수 있습니다. 이전 송장에 있으면 그대로 열어 검수합니다.</div></div>' +
    '<div class="miss-actions">' +
      '<button class="btn small primary" data-act="miss-search" type="button">수하인으로 주문 찾기</button>' +
      '<button class="btn small" data-act="miss-refresh" type="button">목록 새로고침</button>' +
      '<button class="btn small ghost" data-act="miss-close" type="button">닫기</button>' +
    '</div>' +
  '</div>';
}

async function loadShipment(target) {
  if (!ST.store) return;
  const data = await ST.store.getShipment(target);
  if (!data || !data.shipment) { toast('송장을 찾을 수 없습니다', 'err'); return; }
  ST.current = data;
  ST.lastScan = null;
  ST.scanMiss = null;
  ST.dispatchError = '';
  ST.dispatchValue = '';
  renderOutbound();
  /* 송장 대기(네이버·카페24)면 송장번호 입력칸으로, 검수 가능이면 상품 스캔창으로 */
  setTimeout(() => {
    if (canDispatch(ST.current && ST.current.shipment, can('can_outbound')) && focusDispatchInput()) return;
    focusScan();
  }, 30);
}

function nextPending() {
  /* 자동으로 다음 송장을 열 때도 오늘 검수 가능한 목록 안에서만 고른다 */
  const sorted = sortOut(outboundGroups().ready);
  const current = ST.current ? shipmentKey(ST.current.shipment) : null;
  const idx = sorted.findIndex((s) => shipmentKey(s) === current);
  if (idx >= 0 && sorted[idx + 1]) return sorted[idx + 1];
  return sorted.find((s) => shipmentKey(s) !== current) || null;
}

function findShipmentByCode(code) {
  const list = scanCandidates(code);
  for (let i = 0; i < list.length; i++) {
    const key = String(list[i]).replace(/[\s-]/g, '');
    if (!key) continue;
    const hit = ST.shipments.find((s) => s.tracking_no != null && String(s.tracking_no).replace(/[\s-]/g, '') === key);
    if (hit) return hit;
  }
  return null;
}

function looksLikeTracking(code) {
  return /^[0-9]{8,14}$/.test(String(code || '').replace(/[\s-]/g, ''));
}

function scanError(title, sub) {
  flashErr(title, sub || '');
  const hint = $('#scanHint');
  if (hint) { hint.textContent = title + (sub ? ' / ' + sub : ''); hint.className = 'scan-hint err'; }
}

function scanResetHint(text) {
  const hint = $('#scanHint');
  if (hint) {
    hint.textContent = text || '스캐너는 Enter로 전송됩니다. 윈도우가 한글 입력 상태여도 영문으로 읽어 냅니다. 화면 아무 곳을 눌러도 입력창으로 돌아옵니다.';
    hint.className = 'scan-hint';
  }
}

async function handleScan(raw) {
  const code = String(raw == null ? '' : raw).trim();
  if (!code || !ST.store) return;
  if (ST.importing) { toast('명세를 등록하는 중입니다', 'err'); return; }

  const ship = findShipmentByCode(code);
  if (ship) {
    if (ship.status === 'completed') {
      scanError('이미 검수 완료', '운송장 ' + shipLabel(ship) + ' / 완료 ' + fmtDateTime(ship.completed_at));
      return;
    }
    /* 이전 날짜·마감된 송장도 화면에서 열면 바로 검수할 수 있다. */
    if (ST.current && shipmentKey(ST.current.shipment) === shipmentKey(ship)) {
      flash('info', '검수 중', '이미 열려 있는 송장입니다', 800);
      scanResetHint();
      return;
    }
    await loadShipment(ship);
    const items = itemsOf(ship);
    flashOk('송장 확인', (ship.recipient || '') + ' / 품목 ' + items.length + '건');
    scanResetHint();
    return;
  }

  const resolved = resolveProductScan(code, ST.products, ST.aliases);
  if (!resolved) {
    if (looksLikeTracking(code)) {
      ST.scanMiss = { code: code, at: new Date().toISOString() };
      renderScanMiss();
      flashErr('미등록 송장', code);
      const hint = $('#scanHint');
      if (hint) { hint.textContent = ''; hint.className = 'scan-hint'; }
    } else {
      const shown = scanCandidates(code).join(' / ');
      scanError('등록되지 않은 코드', shown + ' 에 연결된 상품이 없습니다. 재고 화면에서 상품이나 별칭으로 등록하세요.');
    }
    return;
  }
  const product = resolved.product;
  if (resolved.decoded) {
    const hint = $('#scanHint');
    if (hint) {
      hint.textContent = '한글 입력을 영문으로 읽었습니다: ' + resolved.original + ' → ' + resolved.code;
      hint.className = 'scan-hint';
    }
  }

  if (!ST.current) {
    scanError('먼저 송장을 스캔하세요', formatProductName(product.name) + ' / ' + product.sku);
    return;
  }

  /* 스캔 RPC 는 실제 송장번호로 행을 찾는다. 송장번호가 아직 없는 주문은 번호가 붙은 뒤에 검수한다. */
  if (isTrackingMissing(ST.current.shipment)) {
    scanError('송장번호가 아직 없습니다', '송장번호가 등록되면 이 주문을 스캔 검수할 수 있습니다');
    return;
  }

  const items = ST.current.items;
  const matching = items.filter((i) => i.sku === product.sku);
  if (!matching.length) {
    const expected = items.slice(0, 3).map((i) => i.clean_item_name).join(', ');
    scanError('이 송장에 없는 상품', formatProductName(product.name) + ' (' + product.sku + ')' + (expected ? ' / 이 송장 품목: ' + expected : ''));
    return;
  }
  const target = matching.find((i) => i.scanned_qty < i.required_qty);
  if (!target) {
    scanError('수량 초과', formatProductName(product.name) + ' / 필요 ' + matching.reduce((a, b) => a + b.required_qty, 0) + '개를 모두 스캔했습니다');
    return;
  }

  const prevQty = target.scanned_qty;
  const res = await ST.store.scanItem(ST.current.shipment, target.id);
  if (!res || !res.ok) {
    if (res && res.error === 'already_completed') { scanError('이미 출고 완료', '다른 기기에서 먼저 확정된 송장입니다'); await reload(); renderOutbound(); return; }
    if (res && res.error === 'over_qty') { scanError('수량 초과', formatProductName(product.name)); return; }
    if (res && res.error === 'tracking_missing') { scanError('송장번호가 아직 없습니다', '송장번호가 등록되면 이 주문을 스캔 검수할 수 있습니다'); return; }
    scanError('스캔을 저장하지 못했습니다', rpcErrorText(res));
    return;
  }

  applySnapshot(ST.store.snapshot());
  const fresh = await ST.store.getShipment(ST.current.shipment);
  if (fresh && fresh.shipment) ST.current = fresh;
  ST.lastScan = { key: shipmentKey(ST.current.shipment), tracking: ST.current.shipment.tracking_no, itemId: target.id, prevQty: prevQty };

  const item = (ST.current.items || []).find((i) => String(i.id) === String(target.id)) || target;
  const remain = ST.current.items.filter((i) => i.scanned_qty < i.required_qty).length;
  renderOutbound();
  scanResetHint();

  if (res.completed) {
    await finishShipment();
  } else {
    flashOk('통과', formatProductName(product.name) + '  ' + item.scanned_qty + '/' + item.required_qty);
  }
}

async function finishShipment() {
  const ship = ST.current.shipment;
  if (isTrackingMissing(ship)) {
    scanError('송장번호가 아직 없습니다', '송장번호가 등록되면 출고 확정할 수 있습니다');
    return;
  }
  const res = await ST.store.completeShipment(ship);
  if (!res || !res.ok) {
    if (res && res.error === 'already_completed') {
      scanError('이미 출고 완료', '다른 기기에서 먼저 확정된 송장입니다');
      await reload(); ST.current = null; renderOutbound();
      return;
    }
    if (res && res.error === 'tracking_missing') {
      scanError('송장번호가 아직 없습니다', '송장번호가 등록되면 출고 확정할 수 있습니다');
      return;
    }
    scanError('출고 확정 실패', (res && res.error) || '잠시 후 다시 시도하세요');
    return;
  }
  flash('ok', '검수 완료', (ship.recipient || '') + ' / ' + shipLabel(ship) + ' / 재고 차감 완료', 1500);
  sndComplete();
  buzz([30, 40, 30]);
  ST.current = null;
  ST.lastScan = null;
  await reload();
  if (settings.autoNext) {
    const next = nextPending();
    if (next) { await loadShipment(next); }
  }
  renderOutbound();
  setTimeout(focusScan, 60);
}

/* 수동 출고 완료 (바코드 없이)
   바코드를 찍을 수 없는 날, 눈으로 확인한 사람이 버튼 한 번으로 출고를 끝낸다.
   품목 수량을 필요 수량까지 채운 뒤 기존 출고 확정(wms_complete_shipment)과 같은 경로로 정산한다.
   송장번호가 없는 주문은 대상이 아니고(버튼도 뜨지 않는다) 단, 에이블리 수동 주문(ABLY%)만 예외로
   송장번호 없이 완료할 수 있다. 실제 차감은 DB 함수가 한다. */
async function finishShipmentManual() {
  if (!ST.current) return;
  if (!requirePerm('can_outbound')) return;
  const ship = ST.current.shipment;
  const ablyManual = isAblyManualOrder(ship);
  if (isTrackingMissing(ship) && !ablyManual) {
    scanError('송장번호가 아직 없습니다', '송장번호가 등록되면 출고 확정할 수 있습니다');
    return;
  }
  if (String(ship.status) === 'completed') {
    toast('이미 출고 완료된 송장입니다', 'err', 3600);
    return;
  }
  const shipName = ablyManual ? '에이블리' : shipLabel(ship);
  const items = ST.current.items || [];
  const totalRequired = items.reduce((a, b) => a + Number(b.required_qty || 0), 0);
  const unmapped = items.filter((i) => !i.sku).length;
  const detail = '품목 ' + items.length + '건 · 총 ' + totalRequired + '개를 검수 완료로 채우고, 예약 수량과 실물 재고를 함께 정산합니다.' +
    (unmapped ? ' 상품 미연결 품목 ' + unmapped + '건은 재고에서 빠지지 않으니 먼저 연결하는 편이 안전합니다.' : '');

  const ok = await confirmModal({
    title: '수동 출고 완료',
    sub: (ship.recipient || '수하인 없음') + ' / ' + shipName,
    message: ablyManual
      ? '바코드 스캔 없이 눈으로 확인 후 출고 완료 처리할까요? 주문 등록 때 잡아 둔 재고를 실물 출고로 정산합니다(재고는 더 빠지지 않습니다).'
      : '바코드 스캔 없이 눈으로 확인 후 출고 완료 처리할까요? 실물 재고에서 차감됩니다.',
    detail: detail,
    okText: '출고 완료'
  });
  if (!ok) return;

  let res = null;
  try {
    res = await ST.store.completeShipmentManual(ship);
  } catch (err) {
    scanError('출고 확정 실패', err && err.message ? err.message : '잠시 후 다시 시도하세요');
    await reload();
    renderOutbound();
    return;
  }
  if (!res || !res.ok) {
    if (res && res.error === 'already_completed') {
      scanError('이미 출고 완료', '다른 기기에서 먼저 확정된 송장입니다');
      await reload(); ST.current = null; renderOutbound();
      return;
    }
    if (res && res.error === 'tracking_missing') {
      scanError('송장번호가 아직 없습니다', '송장번호가 등록되면 출고 확정할 수 있습니다');
      return;
    }
    scanError('출고 확정 실패', rpcErrorText(res));
    await reload();
    renderOutbound();
    return;
  }

  flash('ok', '수동 출고 완료', (ship.recipient || '') + ' / ' + shipName + (ablyManual ? ' / 출고 완료' : ' / 재고 차감 완료'), 1600);
  sndComplete();
  buzz([30, 40, 30]);
  ST.current = null;
  ST.lastScan = null;
  await reload();
  if (settings.autoNext) {
    const next = nextPending();
    if (next) { await loadShipment(next); }
  }
  renderOutbound();
  setTimeout(focusScan, 60);
}

/* 포장 대기로 넘기기 (송장 출력 완료)
   에이블리 수동 주문은 로젠 송장을 뽑아도 송장번호가 비어 있어 화면에서 계속 '송장 대기' 로 남고,
   다음번 '로젠 엑셀 받기' 에도 또 들어간다(로젠에 두 번 등록될 위험).
   로젠 일괄등록을 마친 시점에 이 버튼 하나로 '포장 대기(검수 가능)' 로 넘긴다.
   · 송장번호를 적었으면 함께 저장한다(나중에 그 번호로 바코드 스캔 검수 가능).
   · 비워 두면 DB tracking_no 는 NULL 그대로 → 송장번호 자리는 계속 '에이블리'.
   · 재고는 건드리지 않는다. 출고 차감은 포장 뒤 '수동 출고 완료 (바코드 없이)' 때 한 번만. */
async function markAblyTrackingIssued() {
  if (!ST.current) return;
  if (!requirePerm('can_outbound')) return;
  const ship = ST.current.shipment;
  if (!isAblyPackingWaiting(ship)) {
    toast('이미 포장 대기로 넘어간 주문입니다', 'err', 3200);
    return;
  }
  const input = $('[data-ably-tracking]');
  const tracking = input ? String(input.value || '').trim() : '';

  const ok = await confirmModal({
    title: '포장 대기로 넘기기',
    sub: (ship.recipient || '수하인 없음') + ' / 에이블리',
    message: tracking
      ? '송장번호 ' + tracking + ' 를 함께 저장하고 포장 대기로 넘길까요?'
      : '송장번호 없이 포장 대기로 넘길까요? 화면 송장번호 자리는 계속 에이블리로 보입니다.',
    detail: '송장 대기 목록에서 빠져 검수 가능으로 옮겨지고, 로젠 엑셀 받기 대상에서도 빠집니다(같은 주문이 로젠에 두 번 등록되지 않습니다). 재고는 그대로이고, 포장이 끝나면 수동 출고 완료 (바코드 없이)로 마감하세요.',
    okText: '넘기기'
  });
  if (!ok) return;

  let res = null;
  try {
    res = await ST.store.markAblyTrackingIssued(ship, tracking);
  } catch (err) {
    toast(err && err.message ? err.message : '포장 대기로 넘기지 못했습니다', 'err', 5600);
    return;
  }
  if (!res || !res.ok) {
    const map = {
      unknown_shipment: '주문을 찾지 못했습니다',
      not_ably_order: '에이블리 주문만 포장 대기로 넘길 수 있습니다',
      already_completed: '이미 출고 완료된 주문입니다',
      duplicate_tracking: '같은 송장번호가 다른 주문에 이미 있습니다'
    };
    toast((res && map[res.error]) || rpcErrorText(res), 'err', 5600);
    await reload();
    renderOutbound();
    return;
  }

  flash('ok', '포장 대기로 넘겼습니다', (ship.recipient || '') + ' / 에이블리' + (tracking ? ' / ' + tracking : '') , 2000);
  sndOk();
  buzz(25);
  await reload();
  const fresh = await ST.store.getShipment(ship);
  ST.current = fresh && fresh.shipment ? fresh : null;
  renderOutbound();
  setTimeout(focusScan, 40);
}

/* 송장 등록 및 발송처리 (네이버·카페24)
   티켓의 입력칸(또는 스캐너 Enter) → 서버 analo-sync POST /wms/dispatch
   → 서버가 쇼핑몰에 발송처리(송장 등록)하고 shipments.tracking_no / awaiting_tracking 만 바꿈
   → 화면은 '검수 가능'으로 바뀌고 바로 상품 바코드 검수로 이어진다.
   실패하면 서버가 준 사유를 티켓 안에 빨갛게 보여 주고 상태는 그대로 둔다. */
async function registerDispatch() {
  if (!ST.current) return;
  if (!requirePerm('can_outbound')) return;
  if (ST.dispatchBusy) return;
  const ship = ST.current.shipment;
  if (!canDispatch(ship, true)) {
    toast('이미 송장번호가 있는 주문입니다', 'err', 3600);
    await reload();
    renderOutbound();
    return;
  }
  const input = $('[data-dispatch-tracking]');
  const raw = input ? input.value : ST.dispatchValue;
  const tracking = normalizeTrackingInput(raw);
  ST.dispatchValue = tracking;
  if (!isValidTracking(tracking)) {
    ST.dispatchError = '송장번호는 숫자 8~14자리입니다. 다시 확인해 주세요';
    renderTicket();
    focusDispatchInput();
    sndErr();
    return;
  }
  const label = dispatchChannelLabel(ship) || '쇼핑몰';
  const ok = await confirmModal({
    title: label + ' 송장 등록 및 발송처리',
    sub: (ship.recipient || '수하인 없음') + ' / ' + tracking,
    message: '이 송장번호로 ' + label + '에 발송처리할까요?',
    detail: '성공하면 ' + label + ' 주문이 발송중으로 바뀌고 이 주문은 검수 가능으로 넘어갑니다. 재고는 바뀌지 않습니다. 송장번호를 잘못 넣었으면 취소를 누르세요.',
    okText: '발송처리'
  });
  if (!ok) { focusDispatchInput(); return; }

  ST.dispatchBusy = true;
  ST.dispatchError = '';
  renderTicket();
  let res = null;
  try {
    res = await ST.store.registerDispatch(ship, tracking);
  } catch (err) {
    res = { ok: false, message: (err && err.message) || '발송처리하지 못했습니다' };
  }
  ST.dispatchBusy = false;

  if (!res || !res.ok) {
    const message = (res && res.message) || '발송처리하지 못했습니다';
    /* 서버가 refusal_code 를 내려준 경우에만 경고 모달을 띄운다 — 문자열은 보지 않는다. */
    const refusalCode = (res && res.refusal_code) || (res && res.body && res.body.refusal_code) || '';
    const refusal = dispatchRefusalGrade(refusalCode) ? refusalCode : '';
    ST.dispatchError = message;
    ST.dispatchValue = refusal ? '' : tracking;
    renderTicket();
    focusDispatchInput();
    /* 경고 모달이 뜰 때는 큰 flash 글자가 모달을 가리지 않도록 띄우지 않는다. */
    if (refusal) showDispatchRefusal(ship, message, refusal);
    else flashErr('발송처리 실패', message.slice(0, 60));
    toast(message, 'err', 5600);
    return;
  }

  ST.dispatchError = '';
  ST.dispatchValue = '';
  const doneMessage = res.message || (label + ' 발송처리 완료! 검수 가능으로 이동했습니다');
  flash('ok', label + ' 발송처리 완료', (ship.recipient || '') + ' / ' + tracking, 1600);
  sndOk();
  buzz(25);
  toast(doneMessage, 'ok', 4200);
  ST.listFilter = 'ready';
  await reload();
  const fresh = await ST.store.getShipment(ship);
  ST.current = fresh && fresh.shipment ? fresh : null;
  ST.lastScan = null;
  renderOutbound();
  setTimeout(focusScan, 40);
}

/* ---------------- 일일 자동 마감 ---------------- */

/* 오늘 대기 목록 중 송장번호가 있는 건을 화면 목록에서 내린다. DB 행은 지우지 않는다. */
async function closeDay() {
  if (!canCloseDay()) { toast(forbiddenMessage('can_outbound'), 'err', 4000); return; }
  const split = splitShipments(ST.shipments, refreshDay());
  const closable = split.todayOpen.filter((s) => !isTrackingMissing(s)).length;
  const keep = split.todayOpen.length - closable;
  if (!closable) { toast('마감할 송장이 없습니다', 'err'); return; }

  const ok = await confirmModal({
    title: '오늘 목록 마감',
    sub: ST.day,
    message: '오늘 대기 중인 송장 ' + closable + '건을 목록에서 내립니다.',
    detail: (keep ? '송장번호가 없는 미발송 주문 ' + keep + '건은 그대로 남습니다. ' : '') +
      '송장과 재고는 지우지 않고 내역에 그대로 남습니다. 마감 취소로 되립니다. 자정이 지나면 모든 기기에서 어차피 빠집니다.',
    okText: '마감'
  });
  if (!ok) return;

  markDayClosed(ST.day, closable);
  ST.listFilter = 'all';
  if (ST.current && !isTrackingMissing(ST.current.shipment) && dayState(ST.current.shipment, ST.day) === 'today') {
    ST.current = null;
    ST.lastScan = null;
  }
  renderOutbound();
  toast('오늘 송장 ' + closable + '건을 목록에서 내렸습니다. 내역과 지난 송장에 남아 있습니다', 'ok', 4200);
  setTimeout(focusScan, 40);
}

async function reopenDay() {
  if (!canCloseDay()) { toast(forbiddenMessage('can_outbound'), 'err', 4000); return; }
  const info = dayCloseInfo(refreshDay());
  if (!info) { toast('되돌릴 마감이 없습니다', 'err'); return; }

  const ok = await confirmModal({
    title: '마감 취소',
    sub: ST.day,
    message: '오늘 마감한 송장 ' + (info.count || 0) + '건을 오늘 목록으로 되돌립니다.',
    okText: '되돌리기'
  });
  if (!ok) return;

  markDayOpen(ST.day);
  renderOutbound();
  toast('오늘 목록을 다시 열었습니다', 'ok', 3200);
  setTimeout(focusScan, 40);
}

/* 화면을 켜 둔 채 자정이 지나도 목록이 알아서 넘어가게 한다 */
let dayWatchTimer = null;
function startDayWatch() {
  const check = () => {
    const day = kstDateKey();
    if (!day || day === ST.day) return;
    const before = ST.day;
    ST.day = day;
    ST.listFilter = 'all';
    if (ST.current && !isActiveToday(ST.current.shipment, day)) { ST.current = null; ST.lastScan = null; }
    if (ST.view === 'outbound') renderOutbound();
    toast('날짜가 바뀌었습니다. ' + before + ' 이전 송장은 오늘 목록에서 빠졌습니다', 'ok', 5000);
  };
  if (dayWatchTimer) clearInterval(dayWatchTimer);
  dayWatchTimer = setInterval(check, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}

async function undoLastScan() {
  if (!ST.lastScan || !ST.store) return;
  if (!requirePerm('can_outbound')) return;
  const { key, tracking, itemId, prevQty } = ST.lastScan;
  const target = key || tracking;
  if (!target) return;
  const res = await ST.store.setItemQty(target, itemId, prevQty);
  if (!res || !res.ok) { toast('되돌리지 못했습니다', 'err'); return; }
  ST.lastScan = null;
  await reload();
  const fresh = await ST.store.getShipment(target);
  if (fresh && fresh.shipment) ST.current = fresh;
  renderOutbound();
  toast('마지막 스캔을 되돌렸습니다');
  setTimeout(focusScan, 30);
}

function openManualQty() {
  if (!ST.current) return;
  if (!requirePerm('can_outbound')) return;
  const ship = ST.current.shipment;
  if (isTrackingMissing(ship)) { toast('송장번호가 아직 없는 주문은 수량을 바꿀 수 없습니다', 'err', 3600); return; }
  const items = ST.current.items;
  const body = document.createElement('div');
  body.innerHTML =
    '<p class="muted">검수 수량을 직접 고칩니다. 수량을 바꾸면 그 송장의 진행률이 다시 계산됩니다.</p>' +
    '<div class="review-list" style="margin-top:12px">' +
      items.map((i) => '<div class="group-row" data-item="' + esc(i.id) + '">' +
        '<div><div class="group-name">' + esc(i.clean_item_name) + '</div>' +
        '<div class="group-meta">' + esc(i.sku || 'SKU 미매핑') + ' / 필요 ' + i.required_qty + '</div></div>' +
        '<div class="group-actions"><input class="input tiny mono" type="number" min="0" max="999" value="' + i.scanned_qty + '" data-qty></div>' +
      '</div>').join('') +
    '</div>';
  const m = openModal({
    title: '수량 직접 입력',
    sub: ship.recipient + ' / ' + shipLabel(ship),
    body: body,
    footer: '<button class="btn" data-cancel>취소</button><button class="btn primary" data-save>저장</button>'
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);
  $('[data-save]', m.el).addEventListener('click', async () => {
    const rows = $$('[data-item]', m.el);
    for (const row of rows) {
      const qty = $('[data-qty]', row).value;
      const saved = await ST.store.setItemQty(ship, row.dataset.item, qty);
      if (saved && saved.ok === false) { toast(rpcErrorText(saved), 'err', 3600); return; }
    }
    m.close();
    await reload();
    const fresh = await ST.store.getShipment(ship);
    if (fresh && fresh.shipment) ST.current = fresh;
    renderOutbound();
    const remaining = ST.current.items.filter((i) => i.scanned_qty < i.required_qty).length;
    if (remaining === 0) { await finishShipment(); }
    else { toast('수량을 저장했습니다'); }
    setTimeout(focusScan, 30);
  });
}

async function mapItemSku(item) {
  if (!requirePerm('can_outbound')) return;
  const group = { names: [item.raw_item_name], display: item.clean_item_name, sku: null, suggest: suggestProduct(item.clean_item_name) };
  const product = await pickProduct(group);
  if (!product) return;
  await ST.store.addAlias(item.raw_item_name, product.sku);
  await ST.store.assignItemSku(ST.current.shipment, item.id, product.sku);
  await reload();
  const fresh = await ST.store.getShipment(ST.current.shipment);
  if (fresh && fresh.shipment) ST.current = fresh;
  renderOutbound();
  toast(product.sku + ' 에 연결했습니다', 'ok');
  setTimeout(focusScan, 30);
}

/* ---------------- 명세 업로드 ---------------- */

function buildGroups(parsed) {
  const groups = new Map();
  parsed.shipments.forEach((ship) => {
    ship.items.forEach((it) => {
      const parsedItem = parseItemName(it.raw_item_name);
      const gkey = parsedItem.key || ('NAME:' + norm(it.clean_item_name));
      let g = groups.get(gkey);
      if (!g) {
        g = {
          key: parsedItem.key,
          gkey: gkey,
          display: parsedItem.key ? parsedItem.display : it.clean_item_name,
          names: [],
          qty: 0,
          count: 0,
          sku: null,
          product: null,
          suggest: parsedItem.key ? suggestProduct(it.raw_item_name) : null
        };
        groups.set(gkey, g);
      }
      if (g.names.indexOf(it.clean_item_name) === -1) g.names.push(it.clean_item_name);
      g.qty += it.required_qty;
      g.count += 1;
      it._gk = gkey;
    });
  });

  const list = Array.from(groups.values());
  list.forEach((g) => {
    let byKey = [];
    if (g.key) {
      byKey = ST.products.filter((p) => parseItemName(p.name).key === g.key);
    }
    if (byKey.length === 1) { g.sku = byKey[0].sku; g.product = byKey[0]; return; }
    const byName = ST.products.find((p) => norm(p.name) === norm(g.display));
    if (byName) { g.sku = byName.sku; g.product = byName; return; }
    const aliasMatch = ST.aliases.find((a) => g.names.some((n) => norm(n) === norm(a.alias_name)));
    if (aliasMatch) {
      const p = ST.products.find((x) => x.sku === aliasMatch.sku);
      if (p) { g.sku = p.sku; g.product = p; }
    }
  });
  return list;
}

async function handleFile(file) {
  if (!file) return;
  toast('명세를 읽는 중입니다');
  try {
    const parsed = await readFile(file);
    if (!parsed.shipments.length) {
      toast(parsed.warnings[0] || '읽을 수 있는 송장이 없습니다', 'err', 4200);
      return;
    }
    openImportReview(parsed);
  } catch (e) {
    toast('엑셀을 읽지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
  }
}

function openImportReview(parsed) {
  const groups = buildGroups(parsed);
  const totalQty = parsed.shipments.reduce((a, s) => a + s.total_qty, 0);
  const itemCount = parsed.shipments.reduce((a, s) => a + s.items.length, 0);
  const tags = new Set();
  parsed.shipments.forEach((s) => (s.tags || []).forEach((t) => tags.add(t)));
  const defaultBatch = parsed.fileName.replace(/\.(xlsx|xls|csv)$/i, '').replace(/-[0-9a-f]{12,}$/i, '').trim();

  const body = document.createElement('div');
  body.innerHTML =
    '<div class="form-grid">' +
      '<label class="field span2"><span>배치 이름</span><input class="input" id="batchLabel" value="' + esc(defaultBatch) + '" /></label>' +
    '</div>' +
    '<div class="summary-grid" style="margin-top:14px">' +
      '<div class="sum-item"><b>' + parsed.shipments.length + '</b><span>송장</span></div>' +
      '<div class="sum-item"><b>' + itemCount + '</b><span>품목 행</span></div>' +
      '<div class="sum-item"><b>' + totalQty + '</b><span>총 수량</span></div>' +
      '<div class="sum-item"><b>' + parsed.stats.rowsRead + '</b><span>읽은 행</span></div>' +
      '<div class="sum-item bad"><b>' + parsed.stats.excludedDeleted + '</b><span>삭제 제외</span></div>' +
      '<div class="sum-item"><b>' + parsed.stats.mergedRows + '</b><span>행 병합</span></div>' +
    '</div>' +
    (tags.size ? '<div class="ticket-tags">' + Array.from(tags).map((t) => '<span class="badge tag">' + esc(t) + '</span>').join('') + ' 태그가 붙은 품목은 검수 화면에 표시됩니다.</div>' : '') +
    '<div class="review-bar">' +
      '<div class="review-status" id="reviewStatus"></div>' +
      '<button class="btn small" id="btnAutoCreate"' + (can('can_manage_products') ? '' : ' hidden') + '>제안 SKU로 일괄 생성</button>' +
    '</div>' +
    '<div class="review-list" id="reviewList"></div>' +
    '<div class="muted small" style="margin-top:10px">같은 상품의 표기가 여러 개면 한 줄로 묶었습니다. 연결하면 그 표기들이 모두 별칭으로 저장되어 다음 명세부터 자동으로 잡힙니다.</div>';

  const m = openModal({
    title: '명세 확인',
    sub: parsed.fileName,
    size: 'wide',
    body: body,
    footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button><button class="btn primary" id="btnDoImport" disabled>업로드</button>',
    autofocus: false
  });

  const listEl = $('#reviewList', body);
  const statusEl = $('#reviewStatus', body);
  const importBtn = $('#btnDoImport', m.el);
  const autoBtn = $('#btnAutoCreate', body);
  function renderGroups() {
    listEl.innerHTML = groups.map((g, i) => {
      const mapped = !!g.sku;
      return '<div class="group-row ' + (mapped ? 'mapped' : '') + '" data-g="' + i + '">' +
        '<div>' +
          '<div class="group-name">' + esc(g.display) + '</div>' +
          (g.names.length > 1 ? '<div class="group-variants">표기 ' + g.names.map((n) => esc(n)).join(' / ') + '</div>' : (g.names[0] !== g.display ? '<div class="group-variants">' + esc(g.names[0]) + '</div>' : '')) +
          '<div class="group-meta">' + g.count + '건 / ' + g.qty + '개' + (g.key ? '' : ' / 자동 매칭 불가') + '</div>' +
        '</div>' +
        '<div class="group-actions">' +
          (mapped
            ? '<span class="group-map">' + esc(g.sku) + '</span><button class="btn small" data-act="map">변경</button>'
            : '<span class="dim small">' + (g.suggest && g.suggest.sku ? '제안 ' + esc(g.suggest.sku) : '직접 지정') + '</span><button class="btn small primary" data-act="map">연결</button>') +
        '</div>' +
      '</div>';
    }).join('');

    const unmapped = groups.filter((g) => !g.sku).length;
    if (unmapped === 0) {
      statusEl.className = 'review-status done';
      statusEl.textContent = '모든 품목이 연결되었습니다. 업로드할 수 있습니다.';
      importBtn.disabled = false;
    } else {
      statusEl.className = 'review-status pending';
      statusEl.textContent = '연결이 필요한 품목 ' + unmapped + '개';
      importBtn.disabled = true;
    }
    const autoTargets = groups.filter((g) => !g.sku && g.suggest && g.suggest.sku).length;
    autoBtn.disabled = autoTargets === 0;
    autoBtn.textContent = '제안 SKU로 일괄 생성' + (autoTargets ? ' (' + autoTargets + ')' : '');
  }

  async function attachNames(g, sku) {
    for (const name of g.names) {
      try { await ST.store.addAlias(name, sku); } catch (e) {}
    }
  }

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act="map"]');
    if (!btn) return;
    const row = btn.closest('[data-g]');
    const g = groups[Number(row.dataset.g)];
    const product = await pickProduct(g);
    if (!product) return;
    g.sku = product.sku;
    g.product = product;
    await attachNames(g, product.sku);
    renderGroups();
  });

  autoBtn.addEventListener('click', async () => {
    autoBtn.disabled = true;
    const targets = groups.filter((g) => !g.sku && g.suggest && g.suggest.sku);
    for (const g of targets) {
      const existing = ST.products.find((p) => p.sku === g.suggest.sku);
      const product = existing || await ST.store.upsertProduct({ sku: g.suggest.sku, name: g.suggest.name, stock: 0 });
      g.sku = product.sku;
      g.product = product;
      await attachNames(g, product.sku);
    }
    await reload();
    renderGroups();
    toast(targets.length + '개 상품을 만들고 연결했습니다', 'ok');
  });

  $('[data-cancel]', m.el).addEventListener('click', m.close);

  importBtn.addEventListener('click', async () => {
    const unmapped = groups.filter((g) => !g.sku);
    if (unmapped.length) { toast('연결되지 않은 품목이 있습니다', 'err'); return; }
    const label = ($('#batchLabel', body).value || '').trim();
    parsed.shipments.forEach((s) => {
      s.items.forEach((it) => { it.sku = (groups.find((g) => g.gkey === it._gk) || {}).sku || null; });
      s.tags = s.tags || [];
    });
    importBtn.disabled = true;
    importBtn.textContent = '등록 중';
    ST.importing = true;
    try {
      const result = await ST.store.importShipments(parsed.shipments, label);
      ST.importing = false;
      markDayOpen(ST.day);   // 새 명세를 올리면 오늘 목록을 다시 연다
      await reload();
      writeJson(META_KEY, { file: parsed.fileName, at: new Date().toISOString(), count: parsed.shipments.length });
      m.close();
      setView('outbound');
      const skipped = (result && (result.skipped || (result.skippedList || []).length)) || 0;
      toast('송장 ' + parsed.shipments.length + '건 등록' + (skipped ? ' / 이미 완료된 ' + skipped + '건 제외' : ''), 'ok', 3600);
      const first = nextPending();
      if (first) await loadShipment(first);
    } catch (e) {
      ST.importing = false;
      importBtn.disabled = false;
      importBtn.textContent = '업로드';
      toast('등록하지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
    }
  });

  renderGroups();
}

function nextSku() {
  let n = ST.products.length + 1;
  let sku;
  do {
    sku = 'AN-' + String(n).padStart(3, '0');
    n += 1;
  } while (ST.products.some((p) => p.sku === sku));
  return sku;
}

function pickProduct(group) {
  return new Promise((resolve) => {
    const suggest = group.suggest || suggestProduct((group.names && group.names[0]) || group.display);
    const body = document.createElement('div');
    body.innerHTML =
      '<div class="tabs-mini"><button class="active" data-tab="existing">기존 상품에 연결</button><button data-tab="new"' + (can('can_manage_products') ? '' : ' hidden') + '>새 상품 만들기</button></div>' +
      '<div data-pane="existing">' +
        '<div class="search" style="min-width:0"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg><input class="input" data-search placeholder="SKU, 상품명, 별칭 검색" /></div>' +
        '<div class="pick-list" data-list></div>' +
      '</div>' +
      '<div data-pane="new" hidden>' +
        '<div class="form-grid">' +
          '<label class="field"><span>SKU</span><input class="input mono" data-sku value="' + esc((suggest && suggest.sku) || nextSku()) + '" /></label>' +
          '<label class="field"><span>상품명</span><input class="input" data-name value="' + esc((suggest && suggest.name) || group.display) + '" /></label>' +
          '<label class="field"><span>초기 재고</span><input class="input mono" type="number" data-stock value="0" /></label>' +
          '<label class="field"><span>메모</span><input class="input" data-memo placeholder="선택" /></label>' +
        '</div>' +
        '<div class="muted small" style="margin-top:10px">연결하면 표기 ' + (group.names ? group.names.length : 1) + '개가 별칭으로 함께 저장됩니다.</div>' +
      '</div>';
    let selected = null;
    const m = openModal({
      title: '상품 연결',
      sub: group.display,
      body: body,
      footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button><button class="btn primary" data-ok>연결</button>',
      onClose: () => { if (!resolved) resolve(null); }
    });
    const listEl = $('[data-list]', body);
    const searchEl = $('[data-search]', body);
    let activeTab = 'existing';

    function renderList() {
      const q = norm(searchEl.value);
      const rows = ST.products.filter((p) => !q || norm(p.name).indexOf(q) !== -1 || norm(p.sku).indexOf(q) !== -1 ||
        aliasesOf(p.sku).some((a) => norm(a.alias_name).indexOf(q) !== -1)).slice(0, 100);
      listEl.innerHTML = rows.length ? rows.map((p) =>
        '<div class="pick-item ' + (selected === p.sku ? 'active' : '') + '" data-sku="' + esc(p.sku) + '">' +
          '<div><div class="pi-name">' + esc(formatProductName(p)) + '</div><div class="pi-sku">' + esc(p.sku) + '</div></div>' +
          '<div class="pi-stock">재고 ' + p.stock + '</div>' +
        '</div>').join('') : '<div class="empty-line">상품이 없습니다. 새 상품 만들기로 전환하세요.</div>';
    }
    renderList();
    searchEl.addEventListener('input', renderList);
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-sku]');
      if (!row) return;
      selected = row.dataset.sku;
      renderList();
    });
    $$('.tabs-mini button', body).forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        $$('.tabs-mini button', body).forEach((b) => b.classList.toggle('active', b === btn));
        $('[data-pane="existing"]', body).hidden = activeTab !== 'existing';
        $('[data-pane="new"]', body).hidden = activeTab !== 'new';
      });
    });

    let resolved = false;
    $('[data-cancel]', m.el).addEventListener('click', () => { m.close(); if (!resolved) resolve(null); });
    m.el.addEventListener('mousedown', (e) => {
      if (e.target === m.el) { m.close(); if (!resolved) resolve(null); }
    });
    $('[data-ok]', m.el).addEventListener('click', async () => {
      if (activeTab === 'existing') {
        if (!selected) { toast('상품을 선택하세요', 'err'); return; }
        const product = ST.products.find((p) => p.sku === selected);
        resolved = true;
        m.close();
        resolve(product);
        return;
      }
      const sku = ($('[data-sku]', body).value || '').trim().toUpperCase();
      const name = ($('[data-name]', body).value || '').trim();
      if (!sku || !name) { toast('SKU와 상품명을 입력하세요', 'err'); return; }
      const exists = ST.products.find((p) => skuKey(p.sku) === skuKey(sku));
      const product = exists || await ST.store.upsertProduct({
        sku: sku,
        name: name,
        stock: parseInt($('[data-stock]', body).value, 10) || 0,
        memo: ($('[data-memo]', body).value || '').trim()
      });
      resolved = true;
      m.close();
      resolve(product);
    });
  });
}

/* ---------------- 입고 ---------------- */

async function handleInScan(raw) {
  const code = String(raw == null ? '' : raw).trim();
  if (!code || !ST.store) return;
  if (!requirePerm('can_inbound')) return;
  const resolved = resolveProductScan(code, ST.products, ST.aliases);
  if (!resolved) {
    flashErr('등록되지 않은 코드', scanCandidates(code).join(' / '));
    renderLastIn(null, code);
    return;
  }
  const qty = Math.max(1, parseInt($('#inQty').value, 10) || 1);
  const res = await ST.store.receive(resolved.product.sku, qty, '스캔 입고');
  if (!res || !res.ok) { flashErr('입고 실패', rpcErrorText(res)); return; }
  applySnapshot(ST.store.snapshot());
  flashOk('입고', formatProductName(resolved.product.name) + ' +' + qty + ' / 현재고 ' + res.stock +
    (resolved.decoded ? ' / ' + resolved.original + ' → ' + resolved.code : ''));
  renderLastIn(resolved.product, null, qty, res.stock);
  renderInbound();
  await loadRecentIn();
  setTimeout(focusScan, 30);
}

function renderLastIn(product, badCode, qty, stock) {
  const el = $('#inLast');
  if (!el) return;
  if (!product && badCode) {
    el.innerHTML = '<div class="last-card err"><div><div class="last-name">읽을 수 없는 코드</div><div class="last-meta">' + esc(badCode) + '</div></div>' +
      '<div class="dim small">재고 화면에서 상품이나 별칭으로 등록하세요</div></div>';
    return;
  }
  if (!product) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="last-card">' +
    '<div><div class="last-name">' + esc(formatProductName(product.name)) + '</div>' +
    '<div class="last-meta">' + esc(product.sku) + ' / +' + qty + ' / ' + fmtTime(new Date().toISOString()) + '</div></div>' +
    '<div class="last-stock">현재고 ' + (stock != null ? stock : product.stock) + '</div>' +
  '</div>';
}

function renderInbound() {
  const sel = $('#bulkSku');
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = '<option value="">상품 선택</option>' + ST.products.slice().sort((a, b) => a.sku.localeCompare(b.sku)).map((p) =>
    '<option value="' + esc(p.sku) + '">' + esc(p.sku) + ' / ' + esc(formatProductName(p.name)) + ' (재고 ' + p.stock + ')</option>'
  ).join('');
  if (current) sel.value = current;
  renderRecentIn();
}

function renderRecentIn() {
  const el = $('#inRecent');
  if (!el) return;
  if (!ST.recentIn.length) { el.innerHTML = '<div class="empty-line">입고 기록이 없습니다</div>'; return; }
  el.innerHTML = ST.recentIn.map((l) =>
    '<div class="recent-row"><div><div class="rr-name">' + esc(formatProductName(l.product_name || l.sku)) + '</div>' +
    '<div class="rr-meta">' + esc(l.sku || '') + ' / ' + fmtDateTime(l.created_at) + (l.note ? ' / ' + esc(l.note) : '') + '</div></div>' +
    '<div class="rr-qty">+' + l.qty_change + '</div></div>'
  ).join('');
}

async function loadRecentIn() {
  if (!ST.store) return;
  try {
    const res = await ST.store.getLogs({ type: 'IN', limit: 20 });
    ST.recentIn = res.rows || [];
    renderRecentIn();
  } catch (e) { /* 조회 실패는 화면을 막지 않는다 */ }
}

async function bulkReceive() {
  if (!requirePerm('can_inbound')) return;
  const sku = $('#bulkSku').value;
  const qty = parseInt($('#bulkQty').value, 10);
  const note = ($('#bulkNote').value || '').trim();
  if (!sku) { toast('상품을 선택하세요', 'err'); return; }
  if (!qty || qty <= 0) { toast('수량을 입력하세요', 'err'); return; }
  const res = await ST.store.receive(sku, qty, note || '수량 입고');
  if (!res || !res.ok) { toast('입고하지 못했습니다', 'err'); return; }
  applySnapshot(ST.store.snapshot());
  $('#bulkQty').value = '1';
  $('#bulkNote').value = '';
  toast('입고 완료 / 현재고 ' + res.stock, 'ok');
  flashOk('입고', formatProductName(res.product ? res.product.name : sku) + ' +' + qty);
  renderInbound();
  await loadRecentIn();
}

/* ---------------- 재고 ---------------- */

/* 재고 필터 드롭다운 채우기. '전체 …' 를 맨 앞에 두고, 목록이 그대로면 다시 그리지 않는다 */
function fillStockFilterSelect(sel, options, placeholder, value) {
  if (!sel) return;
  const html = '<option value="">' + esc(placeholder) + '</option>' +
    (options || []).map((o) => '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>').join('');
  if (sel.innerHTML !== html) sel.innerHTML = html;
  sel.value = value || '';
  if (sel.value !== (value || '')) sel.value = '';
}

/* 필터 줄(기종/색상/용량/재고 있음만)과 표시 개수·초기화 버튼을 지금 상태에 맞춘다. */
function syncStockFilterUi(shownCount) {
  const f = ST.stockFilter;
  const opts = stockFilterOptions(ST.products, f);
  fillStockFilterSelect($('#stockFilterModel'), opts.models, '전체 기종', f.model);
  fillStockFilterSelect($('#stockFilterColor'), opts.colors, '전체 색상', f.color);
  fillStockFilterSelect($('#stockFilterCapacity'), opts.capacities, '전체 용량', f.capacity);
  const chk = $('#stockFilterInStock');
  if (chk) chk.checked = !!f.inStock;
  const total = ST.products.length;
  const active = isStockFilterActive(f) || !!norm(ST.stockSearch);
  const cnt = $('#stockFilterCount');
  if (cnt) cnt.textContent = active ? (shownCount + '개 표시 / 전체 ' + total + '개') : ('전체 ' + total + '개');
  const reset = $('#btnStockFilterReset');
  if (reset) reset.disabled = !active;
}

/* 재고 필터 초기화: 기종·색상·용량·재고 있음만과 검색어를 모두 지운다. */
function resetStockFilters() {
  ST.stockFilter = { model: '', color: '', capacity: '', inStock: false };
  ST.stockSearch = '';
  const search = $('#stockSearch');
  if (search) search.value = '';
  renderStock();
}

function renderStock() {
  const table = $('#stockTable');
  if (!table) return;
  /* 고른 기종에 없는 색상·용량 등이 남아 있으면 '전체'로 되돌린다(상품 목록이 바뀐 뒤에도 안전) */
  ST.stockFilter = pruneStockFilter(ST.products, ST.stockFilter);
  const f = ST.stockFilter;
  const q = norm(ST.stockSearch);
  const base = filterStockProducts(ST.products, f);
  let rows = base.filter((p) => {
    if (!q) return true;
    if (norm(p.sku).indexOf(q) !== -1 || norm(p.name).indexOf(q) !== -1 || norm(formatProductName(p)).indexOf(q) !== -1) return true;
    return aliasesOf(p.sku).some((a) => norm(a.alias_name).indexOf(q) !== -1);
  });
  /* 기본은 기종 → 색상 → 용량 순서(재고 엑셀 내보내기와 같은 규칙) */
  if (ST.stockSort === 'stock') rows.sort((a, b) => a.stock - b.stock || compareStockOrder(a, b));
  else if (ST.stockSort === 'name') rows.sort((a, b) => formatProductName(a).localeCompare(formatProductName(b), 'ko', { numeric: true }) || compareStockOrder(a, b));
  else if (ST.stockSort === 'sku') rows.sort((a, b) => a.sku.localeCompare(b.sku));
  else rows.sort(compareStockOrder);

  const totalStock = ST.products.reduce((a, b) => a + (b.stock || 0), 0);
  const zero = ST.products.filter((p) => (p.stock || 0) <= 0).length;
  const aliasCount = ST.aliases.length;
  const statsEl = $('#stockStats');
  if (statsEl) {
    statsEl.innerHTML =
      '<div class="st-card"><b>' + ST.products.length + '</b><span>등록 SKU</span></div>' +
      '<div class="st-card ok"><b>' + totalStock + '</b><span>총 재고</span></div>' +
      '<div class="st-card warn"><b>' + zero + '</b><span>재고 0 이하 SKU</span></div>' +
      '<div class="st-card"><b>' + aliasCount + '</b><span>송장 별칭</span></div>';
  }
  syncStockFilterUi(rows.length);

  if (!rows.length) {
    const msg = ST.products.length
      ? (isStockFilterActive(f) ? '선택한 조건에 맞는 상품이 없습니다' : '검색 결과가 없습니다')
      : '상품이 없습니다. 상품 추가로 SKU를 등록하세요';
    table.innerHTML = '<tbody><tr><td><div class="empty-line">' + msg + '</div></td></tr></tbody>';
    ST.stockRows = rows;
    syncPickUi();
    return;
  }

  ST.stockRows = rows;
  const head = '<thead><tr><th class="pick"><input type="checkbox" data-pick-all aria-label="보이는 상품 전체 선택" /></th><th>SKU</th><th>상품명</th><th class="num">현재고</th><th class="num">송장 별칭</th><th class="actions">관리</th></tr></thead>';
  const bodyRows = rows.map((p) => {
    const aliases = aliasesOf(p.sku);
    const expanded = ST.expandedSku === p.sku;
    const stockClass = p.stock < 0 ? 'neg' : p.stock === 0 ? 'zero' : '';
    let html = '<tr data-sku="' + esc(p.sku) + '" class="' + (expanded ? 'expanded' : '') + '">' +
      '<td class="pick"><input type="checkbox" data-pick data-sku="' + esc(p.sku) + '" aria-label="' + esc(p.sku) + ' 선택" /></td>' +
      '<td class="sku">' + esc(p.sku) + '</td>' +
      '<td><div class="name">' + esc(formatProductName(p)) + '</div>' + (p.memo ? '<div class="sub">' + esc(p.memo) + '</div>' : '') + '</td>' +
      '<td class="num"><span class="stock-val ' + stockClass + '">' + p.stock + '</span></td>' +
      '<td class="num">' + (aliases.length ? '<span class="link-count">' + aliases.length + '건</span>' : '<span class="link-none">미연결</span>') + '</td>' +
      '<td class="actions">' +
        (can('can_print_label') ? '<button class="btn small ghost" data-act="label">바코드</button>' : '') +
        (can('can_manage_products') ? '<button class="btn small ghost" data-act="aliases">' + (expanded ? '닫기' : '별칭') + '</button>' : '') +
        (can('can_adjust_stock') ? '<button class="btn small ghost" data-act="adjust">조정</button>' : '') +
        (can('can_manage_products') ? '<button class="btn small ghost" data-act="edit">수정</button>' : '') +
      '</td>' +
    '</tr>';
    if (expanded) {
      html += '<tr class="alias-cell"><td colspan="6">' +
        '<div class="alias-wrap">' +
          (aliases.length ? aliases.map((a) =>
            '<span class="alias-chip">' + esc(a.alias_name) + '<button data-act="del-alias" data-id="' + esc(a.id) + '" aria-label="별칭 삭제">' + ICON.x + '</button></span>'
          ).join('') : '<span class="dim small">연결된 별칭이 없습니다</span>') +
          '<span class="alias-add"><input class="input" data-alias-input placeholder="송장 물품명 또는 바코드" /><button class="btn small" data-act="add-alias">추가</button></span>' +
        '</div>' +
        '<div class="muted small" style="margin-top:6px">여기 등록한 표기는 엑셀 업로드와 바코드 스캔에서 모두 이 SKU로 인식됩니다.</div>' +
      '</td></tr>';
    }
    return html;
  }).join('');

  table.innerHTML = head + '<tbody>' + bodyRows + '</tbody>';
  syncPickUi();
}

function syncPickUi() {
  const table = $('#stockTable');
  if (!table) return;
  $$('[data-pick]', table).forEach((cb) => { cb.checked = ST.picked.has(cb.dataset.sku); });
  const rows = ST.stockRows || [];
  const picked = rows.filter((p) => ST.picked.has(p.sku)).length;
  const all = $('[data-pick-all]', table);
  if (all) {
    all.checked = rows.length > 0 && picked === rows.length;
    all.indeterminate = picked > 0 && picked < rows.length;
  }
  const btn = $('#btnLabelSelected');
  if (btn) {
    const n = ST.picked.size;
    btn.disabled = n === 0;
    btn.innerHTML = (n ? '선택 상품 출력 (' + n + ')' : '선택 상품 출력') + '<span>목록에서 체크한 상품만</span>';
  }
}

async function addAliasFromInput(sku) {
  const input = $('[data-alias-input]');
  if (!input) return;
  if (!can('can_manage_products') && !can('can_outbound')) { toast(forbiddenMessage('can_manage_products'), 'err', 4000); return; }
  const value = (input.value || '').trim();
  if (!value) return;
  try {
    await ST.store.addAlias(value, sku);
    input.value = '';
    await reload();
    renderStock();
    toast('별칭을 추가했습니다', 'ok');
  } catch (e) {
    toast('별칭을 추가하지 못했습니다. ' + (e && e.message ? e.message : ''), 'err');
  }
}

function openProductModal(product) {
  const isNew = !product;
  const p = product || { sku: '', name: '', stock: 0, memo: '' };
  const canStock = can('can_adjust_stock');
  const body = document.createElement('div');
  body.innerHTML =
    '<div class="form-grid">' +
      '<label class="field"><span>SKU (바코드로도 사용)</span><input class="input mono" data-sku value="' + esc(p.sku) + '"' + (isNew ? '' : ' readonly') + ' /></label>' +
      '<label class="field"><span>상품명</span><input class="input" data-name value="' + esc(formatProductName(p)) + '" /></label>' +
      '<label class="field"><span>' + (isNew ? '초기 재고' : '현재고') + (canStock ? ' (직접 수정 시 조정 로그가 남습니다)' : ' (재고 수정 권한 없음)') + '</span><input class="input mono" type="number" data-stock value="' + p.stock + '"' + (canStock ? '' : ' readonly') + ' /></label>' +
      '<label class="field"><span>메모</span><input class="input" data-memo value="' + esc(p.memo || '') + '" /></label>' +
    '</div>' +
    '<div class="muted small" style="margin-top:10px">SKU는 영문, 숫자, 하이픈을 권장합니다. 스캐너로 이 값을 그대로 읽힐 수 있습니다.</div>';
  const m = openModal({
    title: isNew ? '상품 추가' : '상품 수정',
    sub: isNew ? '새 SKU를 등록합니다' : p.sku,
    body: body,
    footer: (isNew ? '<span class="spacer"></span>' : '<button class="btn danger" data-delete>삭제</button><span class="spacer"></span>') +
      '<button class="btn" data-cancel>취소</button><button class="btn primary" data-save>' + (isNew ? '등록' : '저장') + '</button>'
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);
  const delBtn = $('[data-delete]', m.el);
  if (delBtn) {
    delBtn.addEventListener('click', async () => {
      const ok = await confirmModal({
        title: '상품 삭제',
        message: p.sku + ' / ' + formatProductName(p.name) + ' 를 삭제합니다. 연결된 별칭도 함께 지워집니다.',
        detail: '이 SKU 가 들어간 지난 입출고 내역은 그대로 남습니다.',
        danger: true,
        okText: '삭제'
      });
      if (!ok) return;
      try {
        await ST.store.deleteProduct(p.sku);
        ST.picked.delete(p.sku);
        m.close();
        await reload();
        renderStock();
        toast('상품을 삭제했습니다', 'ok');
      } catch (err) {
        toast('삭제하지 못했습니다. ' + (err && err.message ? err.message : ''), 'err', 4000);
      }
    });
  }
  $('[data-save]', m.el).addEventListener('click', async () => {
    const sku = ($('[data-sku]', body).value || '').trim().toUpperCase();
    const name = ($('[data-name]', body).value || '').trim();
    const stock = parseInt($('[data-stock]', body).value, 10);
    const memo = ($('[data-memo]', body).value || '').trim();
    if (!sku || !name) { toast('SKU와 상품명을 입력하세요', 'err'); return; }
    try {
      if (isNew) {
        if (ST.products.some((x) => skuKey(x.sku) === skuKey(sku))) { toast('이미 있는 SKU입니다', 'err'); return; }
        await ST.store.upsertProduct({ sku: sku, name: name, stock: canStock ? (stock || 0) : 0, memo: memo });
        if (canStock && stock && stock !== 0) {
          await ST.store.adjust(sku, stock, '신규 등록 초기 재고');
        }
      } else {
        await ST.store.upsertProduct({ sku: p.sku, name: name, memo: memo });
        if (canStock && !isNaN(stock) && stock !== p.stock) {
          await ST.store.adjust(p.sku, stock, '상품 정보에서 재고 수정');
        }
      }
      m.close();
      await reload();
      renderStock();
      toast(isNew ? '상품을 등록했습니다' : '저장했습니다', 'ok');
    } catch (e) {
      toast('저장하지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4000);
    }
  });
}

function openLabelFor(product) {
  if (!product) return;
  if (!requirePerm('can_print_label')) return;
  labelPrinter.open([product]);
}

function openAdjustModal(product) {
  if (!requirePerm('can_adjust_stock')) return;
  const body = document.createElement('div');
  body.innerHTML =
    '<p class="muted">실사한 수량을 입력하면 차이만큼 조정 로그가 남습니다.</p>' +
    '<div class="form-grid" style="margin-top:10px">' +
      '<label class="field"><span>현재고</span><input class="input mono" value="' + product.stock + '" readonly /></label>' +
      '<label class="field"><span>실사 수량</span><input class="input mono" type="number" data-qty value="' + product.stock + '" /></label>' +
      '<label class="field span2"><span>메모</span><input class="input" data-note placeholder="예: 12월 실사" /></label>' +
    '</div>';
  const m = openModal({
    title: '재고 조정',
    sub: product.sku + ' / ' + formatProductName(product.name),
    body: body,
    footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button><button class="btn primary" data-save>조정</button>'
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);
  $('[data-save]', m.el).addEventListener('click', async () => {
    const qty = parseInt($('[data-qty]', body).value, 10);
    if (isNaN(qty)) { toast('수량을 입력하세요', 'err'); return; }
    const res = await ST.store.adjust(product.sku, qty, ($('[data-note]', body).value || '').trim() || '재고 실사 조정');
    if (!res || !res.ok) { toast('조정하지 못했습니다', 'err'); return; }
    m.close();
    await reload();
    renderStock();
    toast(res.unchanged ? '변동이 없습니다' : '재고를 ' + qty + '으로 조정했습니다', 'ok');
  });
}

function exportStock() {
  const rows = ST.products.map((p) => ({
    'SKU': p.sku,
    '상품명': formatProductName(p.name),
    '현재고': p.stock,
    '메모': p.memo || '',
    '별칭': aliasesOf(p.sku).map((a) => a.alias_name).join(' | ')
  }));
  const aliasRows = ST.aliases.map((a) => ({ '별칭': a.alias_name, 'SKU': a.sku }));
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.json_to_sheet(rows);
  const ws2 = XLSX.utils.json_to_sheet(aliasRows);
  XLSX.utils.book_append_sheet(wb, ws1, '상품');
  XLSX.utils.book_append_sheet(wb, ws2, '별칭');
  XLSX.writeFile(wb, 'analo_재고마스터_' + todayKey() + '.xlsx');
}

async function restoreStock(file) {
  if (!file) return;
  if (!requirePerm('can_manage_products')) return;
  try {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    let productRows = [];
    let aliasRows = [];
    wb.SheetNames.forEach((name) => {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '' });
      if (!rows.length) return;
      const keys = Object.keys(rows[0]);
      if (keys.some((k) => k.replace(/\s/g, '') === 'SKU') && keys.some((k) => k.replace(/\s/g, '') === '상품명')) {
        productRows = productRows.concat(rows);
      } else if (keys.some((k) => k.replace(/\s/g, '') === '별칭')) {
        aliasRows = aliasRows.concat(rows);
      }
    });
    if (!productRows.length) { toast('상품 시트를 찾지 못했습니다', 'err'); return; }
    const ok = await confirmModal({
      title: '마스터 복원',
      message: '상품 ' + productRows.length + '개와 별칭 ' + aliasRows.length + '개를 불러옵니다. 같은 SKU는 이름과 메모를 덮어씁니다.',
      detail: '현재고는 기존 값을 유지하고, 시트의 재고가 다르면 조정 로그를 남깁니다.',
      okText: '복원'
    });
    if (!ok) return;

    const products = [];
    const aliases = [];
    const adjustList = [];
    const seen = new Set();

    productRows.forEach((row) => {
      const sku = String(row['SKU'] || row['sku'] || '').trim().toUpperCase();
      if (!sku || seen.has(sku)) return;
      seen.add(sku);
      const name = String(row['상품명'] || row['상품 이름'] || sku).trim();
      const memo = String(row['메모'] || '');
      const stock = parseInt(row['현재고'] || row['재고'], 10);
      const existing = ST.products.find((p) => p.sku === sku);
      if (existing) {
        products.push({ sku: sku, name: name, memo: memo });
        if (!isNaN(stock) && stock !== existing.stock) adjustList.push({ sku: sku, stock: stock });
      } else {
        products.push({ sku: sku, name: name, memo: memo, stock: isNaN(stock) ? 0 : stock });
      }
      const joined = String(row['별칭'] || '');
      joined.split('|').map((x) => x.trim()).filter(Boolean).forEach((a) => aliases.push({ alias_name: a, sku: sku }));
    });

    aliasRows.forEach((row) => {
      const alias = String(row['별칭'] || '').trim();
      const sku = String(row['SKU'] || '').trim().toUpperCase();
      if (alias && sku) aliases.push({ alias_name: alias, sku: sku });
    });

    const aliasMap = new Map();
    aliases.forEach((a) => aliasMap.set(a.alias_name, a));
    const uniqueAliases = Array.from(aliasMap.values());

    toast('복원 중입니다. 잠시만 기다려 주세요');
    await ST.store.importMaster(products, uniqueAliases);
    for (const a of adjustList) {
      try { await ST.store.adjust(a.sku, a.stock, '마스터 복원 재고 반영'); } catch (e) {}
    }
    await reload();
    renderStock();
    toast('상품 ' + products.length + '개, 별칭 ' + uniqueAliases.length + '개를 복원했습니다', 'ok', 3600);
  } catch (e) {
    toast('복원하지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
  }
}

/* ---------------- 재고 엑셀 (내보내기 · 일괄 수정) ---------------- */

/* 전체 재고를 재혁 님이 보기 편한 열로 내려받는다. 수량만 고쳐서 그대로 다시 올리면 된다. */
function downloadStockExcel() {
  if (!ST.products.length) { toast('내보낼 상품이 없습니다', 'err'); return; }
  try {
    const wb = buildStockWorkbook(XLSX, ST.products);
    XLSX.writeFile(wb, 'analo_재고_' + todayKey() + '.xlsx');
    toast('재고 ' + ST.products.length + '종을 엑셀로 내려받았습니다', 'ok', 3200);
  } catch (e) {
    toast('엑셀을 만들지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
  }
}

function stockApplyErrorText(res) {
  if (!res) return '잠시 후 다시 시도하세요';
  if (res.error === 'forbidden') return forbiddenMessage(res.need || 'can_adjust_stock');
  if (res.error === 'empty') return '반영할 행이 없습니다';
  if (res.error === 'NEEDS_CONFIRMATION') return '변동 폭이 큰 SKU가 있어 확인이 필요합니다';
  if (res.error === 'invalid') {
    const parts = [];
    const conflict = res.conflict || [];
    const below = res.below || [];
    const bad = res.bad || [];
    if (conflict.length) parts.push('미리보기 뒤에 재고가 바뀐 SKU ' + conflict.length + '건(' + conflict.slice(0, 3).map((x) => x.sku).join(', ') + ')');
    if (below.length) parts.push('예약·불량보다 적게 만드는 SKU ' + below.length + '건(' + below.slice(0, 3).map((x) => x.sku).join(', ') + ')');
    if (bad.length) parts.push('없는 SKU·잘못된 수량 ' + bad.length + '건(' + bad.slice(0, 3).map((x) => x.sku || 'SKU 없음').join(', ') + ')');
    return '아무것도 바꾸지 않았습니다. ' + parts.join(' / ') + ' — 다시 내려받아 확인한 뒤 올려 주세요';
  }
  return rpcErrorText(res);
}

function stockChangeRowsHtml(result, limit) {
  const max = limit || 300;
  const rows = result.matched.slice(0, max);
  const body = rows.map((e) => {
    const sign = e.delta > 0 ? '+' : '';
    const style = e.delta > 0 ? ' style="color:var(--ok)"' : ' style="color:var(--err)"';
    return '<tr>' +
      '<td class="sku mono">' + esc(e.sku) + '</td>' +
      '<td><div class="name">' + esc(formatProductName(e.name || '')) + '</div></td>' +
      '<td class="num mono">' + e.before + '</td>' +
      '<td class="num mono"><b>' + e.after + '</b></td>' +
      '<td class="num mono"' + style + '>' + sign + e.delta + '</td>' +
    '</tr>';
  }).join('');
  const more = result.matched.length > max
    ? '<tr><td colspan="5" class="dim small">…외 ' + (result.matched.length - max) + '건</td></tr>'
    : '';
  return '<div class="table-wrap" style="max-height:340px">' +
    '<table class="table"><thead><tr><th>SKU</th><th>상품명</th><th class="num">기존</th><th class="num">변경</th><th class="num">차이</th></tr></thead>' +
    '<tbody>' + body + more + '</tbody></table></div>';
}

async function openStockUpload(file) {
  if (!file) return;
  if (!requirePerm('can_adjust_stock')) return;
  if (!/\.(xlsx|xls|csv)$/i.test(file.name || '')) {
    toast('엑셀 파일(.xlsx)만 올릴 수 있습니다', 'err');
    return;
  }

  let wb;
  try {
    const buf = await file.arrayBuffer();
    wb = XLSX.read(buf, { type: 'array' });
  } catch (e) {
    toast('엑셀을 읽지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
    return;
  }

  const result = parseStockWorkbook(XLSX, wb, ST.products);
  if (!result || !result.ok) {
    toast('재고 표를 찾지 못했습니다. SKU 열과 현재고(수량) 열이 있는 시트를 올려 주세요', 'err', 5000);
    return;
  }

  const t = result.totals;
  const deltaText = (t.delta > 0 ? '+' : '') + t.delta;
  const canApply = result.matched.length > 0 && result.errors.length === 0;

  const warn = [];
  if (result.unmatched.length) {
    warn.push('<div class="warn-box">엑셀에만 있고 등록되지 않은 행 ' + result.unmatched.length + '건은 건너뜁니다' +
      ' (' + result.unmatched.slice(0, 5).map((x) => esc(x.label) + ' ' + x.qty).join(', ') +
      (result.unmatched.length > 5 ? ' …' : '') + ')</div>');
  }
  if (result.blanks) {
    warn.push('<div class="warn-box">수량이 비어 있는 행 ' + result.blanks + '건은 건너뜁니다(0으로 넣지 않습니다)</div>');
  }
  if (result.errors.length) {
    const why = { bad_qty: '숫자가 아님', negative: '음수', duplicate: '같은 SKU가 다른 수량으로 두 번' };
    warn.push('<div class="error-box">고칠 행이 ' + result.errors.length + '건 있습니다. 이 파일은 반영할 수 없습니다' +
      ' (' + result.errors.slice(0, 5).map((x) => (x.row ? x.row + '행 ' : '') + esc(x.label || x.sku || '') + ' · ' + (why[x.reason] || x.reason)).join(', ') +
      (result.errors.length > 5 ? ' …' : '') + ')</div>');
  }

  const body = document.createElement('div');
  body.innerHTML =
    '<div class="muted small" style="margin-bottom:10px">' + esc(file.name) + ' · ' + esc(result.sheet) + ' 시트 · ' +
      '머리말 ' + result.headerRow + '행 기준</div>' +
    '<div class="stat-strip">' +
      '<div class="st-card ' + (result.matched.length ? 'warn' : '') + '"><b>' + result.matched.length + '</b><span>바뀌는 SKU</span></div>' +
      '<div class="st-card"><b>' + t.before + ' → ' + t.after + '</b><span>총 재고 (' + deltaText + ')</span></div>' +
      '<div class="st-card"><b>' + result.unchanged.length + '</b><span>변동 없음</span></div>' +
      '<div class="st-card ' + (result.unmatched.length ? 'warn' : '') + '"><b>' + result.unmatched.length + '</b><span>미등록 행</span></div>' +
    '</div>' +
    (result.matched.length ? stockChangeRowsHtml(result) : '<div class="empty-line">바뀌는 수량이 없습니다. 엑셀의 현재고가 지금 재고와 같습니다</div>') +
    warn.join('') +
    '<div class="muted small" style="margin-top:12px">엑셀의 수량이 <b>현재고</b>로 그대로 들어갑니다(차이가 아니라 절대값). ' +
      '상품명·메모는 바뀌지 않고, 수량이 바뀐 SKU는 조정 이력이 남습니다.</div>';

  const m = openModal({
    title: '재고 엑셀 미리보기',
    sub: canApply ? result.matched.length + '개 SKU를 바꿉니다. 확인 후 적용을 누르세요' : '아직 반영하지 않았습니다',
    size: 'wide',
    body: body,
    footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button>' +
      '<button class="btn primary" data-apply' + (canApply ? '' : ' disabled') + '>적용</button>',
    autofocus: false
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);

  const applyBtn = $('[data-apply]', m.el);
  applyBtn.addEventListener('click', async () => {
    if (applyBtn.disabled) return;
    applyBtn.disabled = true;
    applyBtn.textContent = '반영 중…';
    const items = buildApplyItems(result);
    const note = "'" + (file.name || '엑셀') + "' 엑셀 일괄 수정";
    try {
      const res = await ST.store.applyStockEdits(items, note);
      if (!res || res.ok === false) {
        applyBtn.disabled = false;
        applyBtn.textContent = '적용';
        toast(stockApplyErrorText(res), 'err', 6000);
        return;
      }
      m.close();
      await reload();
      renderStock();
      const d = Number(res.total_delta || 0);
      toast('재고 ' + (res.changed || 0) + '건을 반영했습니다 (총 재고 ' + (d > 0 ? '+' : '') + d + ')', 'ok', 4200);
    } catch (e) {
      applyBtn.disabled = false;
      applyBtn.textContent = '적용';
      const applied = e && e.applied ? ' (' + e.applied + '건 반영 후 중단)' : '';
      toast('반영하지 못했습니다' + applied + '. ' + (e && e.message ? e.message : ''), 'err', 6000);
    }
  });
}

/* ---------------- 내역 ---------------- */

async function refreshLogs() {
  if (!ST.store || ST.logsLoading) return;
  ST.logsLoading = true;
  try {
    const f = ST.logs;
    const res = await ST.store.getLogs({
      type: f.type, from: f.from, to: f.to, q: f.q,
      limit: 50, offset: f.page * 50
    });
    ST.logs.rows = res.rows || [];
    ST.logs.total = res.total || 0;
  } catch (e) {
    ST.logs.rows = [];
    ST.logs.total = 0;
    toast('내역을 불러오지 못했습니다', 'err');
  } finally {
    ST.logsLoading = false;
    renderLogs();
  }
}

function renderLogs() {
  const table = $('#logTable');
  if (!table) return;
  const rows = ST.logs.rows;
  const head = '<thead><tr><th>일시</th><th>구분</th><th>운송장번호</th><th>수하인</th><th>SKU</th><th>품목명</th><th class="num">수량</th><th class="num">변동 후</th><th>비고</th></tr></thead>';
  const label = { IN: '입고', OUT: '출고', ADJUST: '조정' };
  const badge = { IN: 'ok', OUT: 'blue', ADJUST: 'neutral' };
  const body = rows.length ? rows.map((l) =>
    '<tr>' +
      '<td class="mono" style="white-space:nowrap">' + esc(fmtFull(l.created_at)) + '</td>' +
      '<td><span class="badge ' + (badge[l.type] || 'neutral') + '">' + (label[l.type] || l.type) + '</span></td>' +
      '<td class="mono">' + esc(l.tracking_no || '') + '</td>' +
      '<td>' + esc(l.recipient || '') + '</td>' +
      '<td class="sku">' + esc(l.sku || '') + '</td>' +
      '<td>' + esc(formatProductName(l.product_name || '')) + '</td>' +
      '<td class="num" style="color:' + (l.qty_change < 0 ? 'var(--err)' : 'var(--ok)') + ';font-weight:700">' + (l.qty_change > 0 ? '+' : '') + l.qty_change + '</td>' +
      '<td class="num">' + (l.stock_after == null ? '' : l.stock_after) + '</td>' +
      '<td class="dim">' + esc(l.note || '') + '</td>' +
    '</tr>').join('') : '<tr><td colspan="9"><div class="empty-line">조건에 맞는 내역이 없습니다</div></td></tr>';
  table.innerHTML = head + '<tbody>' + body + '</tbody>';

  const countEl = $('#logCount');
  if (countEl) countEl.textContent = '총 ' + ST.logs.total.toLocaleString('ko-KR') + '건';
  const pager = $('#logPager');
  if (pager) {
    const pages = Math.max(1, Math.ceil(ST.logs.total / 50));
    pager.innerHTML = '<button class="btn small" data-pg="prev"' + (ST.logs.page <= 0 ? ' disabled' : '') + '>이전</button>' +
      '<span class="pg-info">' + (ST.logs.page + 1) + ' / ' + pages + '</span>' +
      '<button class="btn small" data-pg="next"' + (ST.logs.page >= pages - 1 ? ' disabled' : '') + '>다음</button>';
  }
}

async function exportLogs() {
  const f = ST.logs;
  try {
    const res = await ST.store.getLogs({ type: f.type, from: f.from, to: f.to, q: f.q, limit: 5000, offset: 0 });
    const label = { IN: '입고', OUT: '출고', ADJUST: '조정' };
    const rows = (res.rows || []).map((l) => ({
      '일시': fmtFull(l.created_at),
      '구분': label[l.type] || l.type,
      '운송장번호': l.tracking_no || '',
      '수하인': l.recipient || '',
      'SKU': l.sku || '',
      '품목명': formatProductName(l.product_name || ''),
      '수량 변동': l.qty_change,
      '변동 후 재고': l.stock_after == null ? '' : l.stock_after,
      '비고': l.note || ''
    }));
    if (!rows.length) { toast('내려받을 내역이 없습니다', 'err'); return; }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), '입출고내역');
    XLSX.writeFile(wb, 'analo_입출고내역_' + (f.from || 'all') + '_' + (f.to || 'all') + '.xlsx');
  } catch (e) {
    toast('다운로드하지 못했습니다', 'err');
  }
}

/* ---------------- 설정 ---------------- */

function fillSettings() {
  const set = (id, val, prop) => { const el = $('#' + id); if (el) el[prop] = val; };
  set('setSound', !!settings.sound, 'checked');
  set('setVolume', settings.volume, 'value');
  set('setAutoFocus', !!settings.autoFocus, 'checked');
  set('setVibe', !!settings.vibrate, 'checked');
  set('setAutoNext', !!settings.autoNext, 'checked');
  renderSettingsMeta();
}

function renderSettingsMeta() {
  const info = $('#dataInfo');
  if (info) {
    info.innerHTML =
      '<div><span>송장</span><b>' + ST.shipments.length + '건</b></div>' +
      '<div><span>품목</span><b>' + ST.items.length + '행</b></div>' +
      '<div><span>상품</span><b>' + ST.products.length + '개</b></div>' +
      '<div><span>별칭</span><b>' + ST.aliases.length + '개</b></div>';
  }
  renderMyAccount();
  const modeInfo = $('#modeInfo');
  if (modeInfo) modeInfo.textContent = storeMode() === 'cloud' ? 'Supabase 실시간' : storeMode() === 'local' ? '로컬 저장' : '오류';
  const storeInfo = $('#storeInfo');
  if (storeInfo) storeInfo.textContent = storeMode() === 'cloud' ? (cfg.url || '').replace('https://', '') : '이 브라우저 (localStorage)';
}


function renderMyAccount() {
  const el = $('#myAccount');
  if (!el) return;
  const pwBtn = $('#btnMyPassword');
  if (!ST.user) {
    el.innerHTML = '<div><span>모드</span><b>이 브라우저 전용 (로그인 없음)</b></div>';
    if (pwBtn) pwBtn.hidden = true;
    return;
  }
  if (pwBtn) pwBtn.hidden = false;
  const list = PERMISSION_KEYS.filter((k) => ST.perms && ST.perms[k]).map((k) => PERMISSION_LABELS[k]);
  el.innerHTML =
    '<div><span>이름</span><b>' + esc((ST.perms && ST.perms.display_name) || '-') + '</b></div>' +
    '<div><span>이메일</span><b class="mono">' + esc(ST.user.email || '') + '</b></div>' +
    '<div><span>권한</span><b>' + esc(list.length ? list.join(', ') : '없음') + '</b></div>';
  const role = $('#myRoleInfo');
  if (role) role.textContent = ST.perms && ST.perms.is_admin ? '관리자' : '';
}

function openMyPasswordModal() {
  if (!ST.user || !ST.client) { toast('로컬 모드에서는 바꿀 비밀번호가 없습니다', 'err'); return; }
  const body = document.createElement('div');
  body.innerHTML =
    '<p class="muted">' + esc(ST.user.email) + ' 계정의 비밀번호를 바꿉니다. 바꾼 뒤에는 새 비밀번호로 로그인하세요.</p>' +
    '<div class="form-grid" style="margin-top:10px">' +
      '<label class="field"><span>새 비밀번호 (6자 이상)</span><input class="input mono" data-pass type="text" autocomplete="new-password" /></label>' +
    '</div>' +
    '<div class="form-actions"><button class="btn ghost small" data-gen type="button">임시 비밀번호 만들기</button></div>';
  const m = openModal({
    title: '비밀번호 변경',
    sub: ST.user.email,
    body: body,
    footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button><button class="btn primary" data-save>저장</button>'
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);
  $('[data-gen]', body).addEventListener('click', () => { $('[data-pass]', body).value = randomPassword(); });
  $('[data-save]', m.el).addEventListener('click', async () => {
    const pass = $('[data-pass]', body).value || '';
    if (pass.length < 6) { toast('비밀번호는 6자 이상으로 정하세요', 'err'); return; }
    const res = await ST.client.rpc('wms_change_my_password', { p_password: pass });
    if (res.error) { toast('바꾸지 못했습니다. ' + res.error.message, 'err', 5200); return; }
    if (!res.data || !res.data.ok) { toast('바꾸지 못했습니다. ' + ((res.data && res.data.error) || ''), 'err', 5200); return; }
    m.close();
    toast('비밀번호를 바꿨습니다', 'ok', 3200);
  });
}

async function resetData(scope) {
  const all = scope === 'all';
  if (all) { resetAllGuarded(); return; }
  if (!requirePerm('can_adjust_stock')) return;
  const ok = await confirmModal({
    title: '송장과 로그 정리',
    message: '송장, 품목, 로그를 지우고 모든 상품의 재고를 0으로 맞춥니다. 상품과 별칭은 남습니다.',
    danger: true,
    okText: '정리'
  });
  if (!ok) return;
  try {
    await ST.store.reset(scope);
    ST.current = null;
    ST.lastScan = null;
    await reload();
    renderCurrentView();
    toast('정리했습니다', 'ok');
  } catch (e) {
    toast('정리하지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
  }
}

/* 5초를 세고 나서야 눌리는 확인 버튼 */
function countdownConfirm(opts) {
  return new Promise((resolve) => {
    const m = openModal({
      title: opts.title,
      sub: opts.sub || '',
      size: 'narrow',
      body: '<p class="muted">' + esc(opts.message || '') + '</p>' +
        (opts.detail ? '<div class="error-box">' + esc(opts.detail) + '</div>' : ''),
      footer: '<button class="btn" data-cancel>취소</button><button class="btn danger" data-ok disabled>확인 (5)</button>',
      autofocus: false,
      onClose: () => { if (!done) resolve(false); }
    });
    let done = false;
    let left = 5;
    const okBtn = $('[data-ok]', m.el);
    const finish = (v) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      m.close();
      resolve(v);
    };
    $('[data-cancel]', m.el).addEventListener('click', () => finish(false));
    m.el.addEventListener('mousedown', (e) => { if (e.target === m.el) finish(false); });
    const timer = setInterval(() => {
      left -= 1;
      if (left <= 0) { clearInterval(timer); okBtn.disabled = false; okBtn.textContent = '확인'; }
      else okBtn.textContent = '확인 (' + left + ')';
    }, 1000);
    okBtn.addEventListener('click', () => finish(true));
  });
}

/* 전체 초기화는 화면에서 접힌 고급 위험 영역에만 있고, 문구 입력 → 경고 확인 → 5초 대기 확인을 모두 거쳐야 한다. */
async function resetAllGuarded() {
  if (!requirePerm('is_admin')) return;
  const input = $('#resetAllPhrase');
  const phrase = ((input && input.value) || '').trim();
  if (phrase !== '초기화') {
    toast("확인 문구에 초기화를 그대로 입력하세요", 'err', 4200);
    if (input) input.focus();
    return;
  }
  const ok = await confirmModal({
    title: '전체 초기화 (1/2)',
    message: '상품 ' + ST.products.length + '개, 별칭 ' + ST.aliases.length + '개, 송장 ' + ST.shipments.length + '건과 모든 로그를 지웁니다. 되돌릴 수 없습니다.',
    detail: '지금은 운영 데이터입니다. 먼저 엑셀 작업 → 전체 데이터 백업으로 파일을 받아 두었는지 확인하세요.',
    danger: true,
    okText: '계속'
  });
  if (!ok) return;
  const sure = await countdownConfirm({
    title: '전체 초기화 (2/2)',
    sub: '마지막 확인',
    message: '삭제 후에는 어떤 방법으로도 되돌릴 수 없습니다. 5초 뒤에 확인 버튼이 열립니다.',
    detail: '이 작업은 다른 기기의 재고와 출고 화면에도 즉시 반영됩니다.'
  });
  if (!sure) return;
  try {
    await ST.store.reset('all');
    ST.current = null;
    ST.lastScan = null;
    if (input) input.value = '';
    await reload();
    renderCurrentView();
    toast('전체 초기화했습니다', 'ok', 4000);
  } catch (e) {
    toast('초기화하지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
  }
}

function renderStoreError(err) {
  const wrap = $('#ticketWrap');
  if (!wrap) return;
  const detail = err && err.message ? err.message : String(err || '알 수 없는 오류');
  wrap.innerHTML = '<div class="ticket"><div class="empty-state">' +
    '<div class="es-icon">' + ICON.alert + '</div>' +
    '<div class="empty-title">데이터에 연결하지 못했습니다</div>' +
    '<div class="empty-sub">' + esc(detail) + '</div>' +
    '<div class="empty-sub">연결 정보는 코드에 고정되어 있습니다. 잠시 후 새로고침하거나 관리자에게 알려 주세요.</div>' +
    '<div class="empty-steps">' +
      '<button class="btn" data-act="retry-store">다시 연결</button>' +
      '<button class="btn ghost" data-act="goto-settings">설정 열기</button>' +
    '</div>' +
  '</div></div>';
}

/* ---------------- 카메라 ---------------- */

async function openCamera(onCode) {
  if (!window.Html5Qrcode) { toast('카메라 모듈을 불러오지 못했습니다', 'err'); return; }
  const el = document.createElement('div');
  el.className = 'camera-modal';
  el.innerHTML =
    '<div class="camera-top"><span class="ct-title">바코드 스캔</span><button class="icon-btn on-dark" data-close aria-label="닫기">' + ICON.x + '</button></div>' +
    '<div class="camera-view"><div id="cameraReader"></div><div class="camera-frame"></div></div>' +
    '<div class="camera-bottom">바코드를 사각형 안에 맞추세요. 인식되면 자동으로 입력됩니다.</div>';
  document.body.appendChild(el);
  modalDepth++;
  let scanner = null;
  let stopped = false;
  const cleanup = async () => {
    if (stopped) return;
    stopped = true;
    modalDepth = Math.max(0, modalDepth - 1);
    try { if (scanner) { await scanner.stop(); scanner.clear(); } } catch (e) {}
    el.remove();
    setTimeout(focusScan, 60);
  };
  el.querySelector('[data-close]').addEventListener('click', cleanup);
  try {
    const formats = window.Html5QrcodeSupportedFormats;
    const supported = formats ? [formats.CODE_128, formats.CODE_39, formats.EAN_13, formats.EAN_8, formats.UPC_A, formats.ITF, formats.QR_CODE] : undefined;
    scanner = new Html5Qrcode('cameraReader', supported ? { formatsToSupport: supported, verbose: false } : { verbose: false });
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: (w, h) => ({ width: Math.min(w * 0.86, 460), height: Math.min(h * 0.46, 240) }) },
      async (text) => {
        await cleanup();
        onCode(text);
      },
      () => {}
    );
  } catch (e) {
    const msg = e && e.name === 'NotAllowedError' ? '카메라 권한이 필요합니다' : '카메라를 열 수 없습니다. ' + (e && e.message ? e.message : '');
    toast(msg, 'err', 3600);
    cleanup();
  }
}

/* ---------------- 전역 바인딩 ---------------- */

function closeMenus() {
  $$('.menu').forEach((m) => { m.hidden = true; });
  $$('[aria-haspopup="menu"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

function toggleMenu(btn, menuId) {
  const menu = document.getElementById(menuId);
  if (!menu) return;
  const willOpen = menu.hidden;
  closeMenus();
  if (!willOpen) return;
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
}

async function signOutNow() {
  if (ST.client) { try { await ST.client.auth.signOut(); } catch (e) {} }
  location.reload();
}

function focusScan() {
  if (modalDepth > 0) return;
  if (!settings.autoFocus) return;
  if (ST.view !== 'outbound' && ST.view !== 'inbound') return;
  const el = ST.view === 'inbound' ? $('#inScanInput') : $('#scanInput');
  if (!el) return;
  const active = document.activeElement;
  if (active && active !== el) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (active.isContentEditable) return;
  }
  if (active !== el) { try { el.focus({ preventScroll: true }); } catch (e) {} }
}

function bindGlobal() {
  $$('.tab, .tabbtn[data-view]').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));
  const sbBtn = $('#btnSyncBlocked');
  if (sbBtn) sbBtn.addEventListener('click', openSyncBlockedModal);
  $('#btnLogout').addEventListener('click', signOutNow);
  $('#authForm').addEventListener('submit', handleLogin);
  $('#brandHome').addEventListener('click', () => setView('outbound'));
  $('#brandHome').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') setView('outbound'); });

  /* 드롭다운 메뉴(더보기·라벨 출력·엑셀 작업). 한 번에 하나만 열린다. */
  const MENU_BTNS = ['btnOutMore', 'btnLabelMenu', 'btnExcelMenu', 'btnStockMore'];
  MENU_BTNS.forEach((id) => {
    const btn = $('#' + id);
    if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(btn, btn.id === 'btnOutMore' ? 'menuOutMore' : btn.id === 'btnLabelMenu' ? 'menuLabel' : btn.id === 'btnExcelMenu' ? 'menuExcel' : 'menuStockMore'); });
  });
  $$('.menu').forEach((m) => m.addEventListener('click', (e) => { if (e.target.closest('.menu-item')) closeMenus(); }));
  document.addEventListener('click', (e) => { if (!e.target.closest('.menu-wrap')) closeMenus(); });

  /* 모바일 더보기 시트(계정·설정·로그아웃) */
  const sheet = $('#mobileMenu');
  const sheetBtn = $('#btnMobileMenu');
  if (sheetBtn && sheet) {
    sheetBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      sheet.hidden = !sheet.hidden;
      sheetBtn.setAttribute('aria-expanded', sheet.hidden ? 'false' : 'true');
    });
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet) { sheet.hidden = true; sheetBtn.setAttribute('aria-expanded', 'false'); }
    });
    $('#sheetAccounts').addEventListener('click', () => { sheet.hidden = true; setView('accounts'); });
    $('#sheetSettings').addEventListener('click', () => { sheet.hidden = true; setView('settings'); });
    $('#sheetLogout').addEventListener('click', signOutNow);
  }

  $('#btnUpload').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    handleFile(file);
  });
  $('#btnRefresh').addEventListener('click', async () => {
    try { await reload(); renderCurrentView(); toast('새로고침했습니다'); }
    catch (err) { toast('새로고침하지 못했습니다', 'err'); }
  });

  const scanInput = $('#scanInput');
  scanInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const value = scanInput.value;
    scanInput.value = '';
    handleScan(value);
  });
  $('#btnCamera').addEventListener('click', () => openCamera((code) => { handleScan(code); }));
  $('#btnSound').addEventListener('click', () => {
    settings.sound = !settings.sound;
    saveSettings();
    renderScanState();
    if (settings.sound) sndOk();
  });

  /* 첫 화면 목록: 필터 칩·현황 칸·검색·정렬 */
  const pickFilter = (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    ST.listFilter = btn.dataset.filter;
    renderOutbound();
  };
  $('#outKpi').addEventListener('click', pickFilter);
  $('#listChips').addEventListener('click', pickFilter);
  $('#listSearch').addEventListener('input', debounce((e) => { ST.listQuery = e.target.value; renderOutbound(); }, 120));
  $('#listSort').addEventListener('change', (e) => { ST.listSort = e.target.value; renderOutbound(); });
  $('#outRows').addEventListener('click', (e) => {
    /* 체크박스·그 라벨을 누를 때는 티켓을 열지 않는다(행 클릭과 서로 간섭 금지) */
    if (e.target.closest('.olrow-check, [data-logen-pick]')) { e.stopPropagation(); return; }
    const row = e.target.closest('[data-ship]');
    if (row) loadShipment(row.dataset.ship);
  });
  $('#outRows').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.olrow-check, [data-logen-pick]')) return;
    const row = e.target.closest('[data-ship]');
    if (!row) return;
    e.preventDefault();
    loadShipment(row.dataset.ship);
  });
  /* 로젠 엑셀 선택 체크박스: 바뀌면 선택 집합에 넣고 버튼·전체 선택 상태만 다시 맞춘다(목록 재렌더 없음) */
  $('#outRows').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-logen-pick]');
    if (!cb) return;
    const key = cb.dataset.logenPick;
    if (cb.checked) ST.logenPicked.add(key); else ST.logenPicked.delete(key);
    saveLogenPicked();
    const row = cb.closest('.olrow');
    if (row) row.classList.toggle('picked', cb.checked);
    renderLogenButton();
  });
  const retPanelEl = $('#returnPanel');
  if (retPanelEl) {
    retPanelEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ret]');
      if (!btn) return;
      e.preventDefault();
      resolveReturn(btn.dataset.ret, btn.dataset.act);
    });
  }

  $('#btnCloseDay').addEventListener('click', () => closeDay());
  $('#btnReopenDay').addEventListener('click', () => reopenDay());
  const logenBtn = $('#btnLogenExcel');
  if (logenBtn) logenBtn.addEventListener('click', () => downloadLogenExcel(false));
  const logenSelBtn = $('#btnLogenSelected');
  if (logenSelBtn) logenSelBtn.addEventListener('click', () => downloadLogenExcel(true));
  const logenAllBox = $('#chkLogenAll');
  if (logenAllBox) logenAllBox.addEventListener('change', () => {
    /* 전체 선택은 지금 보이는 필터·검색과 상관없이 송장 대기(로젠 대상) 전체를 대상으로 한다 */
    if (logenAllBox.checked) {
      logenTargets(ST.shipments || []).forEach((s) => { const k = shipmentKey(s); if (k) ST.logenPicked.add(k); });
    } else {
      ST.logenPicked.clear();
    }
    saveLogenPicked();
    renderOutbound();
  });
  const ablyBtn = $('#btnAblyPaste');
  if (ablyBtn) ablyBtn.addEventListener('click', openAblyPasteModal);

  $('#scanMiss').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'miss-close') { ST.scanMiss = null; renderScanMiss(); return; }
    if (act === 'miss-refresh') {
      try { await reload(); } catch (err) {}
      ST.scanMiss = null;
      renderOutbound();
      toast('목록을 새로고침했습니다');
      return;
    }
    if (act === 'miss-search') {
      ST.scanMiss = null;
      ST.listFilter = 'wait';
      ST.listQuery = '';
      renderOutbound();
      const el = $('#listSearch');
      if (el) { el.value = ''; el.focus(); }
      toast('송장 대기 목록에서 수하인으로 찾아보세요', 'ok', 3200);
    }
  });

  $('#ticketWrap').addEventListener('keydown', (e) => {
    const input = e.target.closest('[data-dispatch-tracking]');
    if (!input) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      registerDispatch();
    }
  });
  $('#ticketWrap').addEventListener('input', (e) => {
    const input = e.target.closest('[data-dispatch-tracking]');
    if (input) ST.dispatchValue = input.value;
  });

  $('#ticketWrap').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'undo') undoLastScan();
    else if (act === 'manual') openManualQty();
    else if (act === 'map') {
      if (!ST.current) return;
      const target = ST.current.items.find((i) => !i.sku);
      if (target) mapItemSku(target);
    }
    else if (act === 'mcomplete') finishShipmentManual();
    else if (act === 'ably-issue') markAblyTrackingIssued();
    else if (act === 'dispatch') registerDispatch();
    else if (act === 'goto-settings') setView('settings');
    else if (act === 'retry-store') { initStore(); }
    else if (act === 'clear') {
      if (!ST.current) return;
      ST.current = null; ST.lastScan = null; renderOutbound(); toast('검수를 초기화했습니다'); setTimeout(focusScan, 30);
    }
  });

  const inScan = $('#inScanInput');
  inScan.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const value = inScan.value;
    inScan.value = '';
    handleInScan(value);
  });
  $('#btnInCamera').addEventListener('click', () => openCamera((code) => handleInScan(code)));
  $('#btnBulkIn').addEventListener('click', bulkReceive);
  $('#btnInMore').addEventListener('click', () => setView('logs'));

  $('#stockSearch').addEventListener('input', debounce((e) => { ST.stockSearch = e.target.value; renderStock(); }, 120));
  $('#stockSort').addEventListener('change', (e) => { ST.stockSort = e.target.value; renderStock(); });
  /* 기종을 바꾸면 그 기종에 없는 색상·용량은 renderStock 안 pruneStockFilter 가 '전체'로 되돌린다 */
  $('#stockFilterModel').addEventListener('change', (e) => { ST.stockFilter.model = e.target.value; renderStock(); });
  $('#stockFilterColor').addEventListener('change', (e) => { ST.stockFilter.color = e.target.value; renderStock(); });
  $('#stockFilterCapacity').addEventListener('change', (e) => { ST.stockFilter.capacity = e.target.value; renderStock(); });
  $('#stockFilterInStock').addEventListener('change', (e) => { ST.stockFilter.inStock = e.target.checked; renderStock(); });
  $('#btnStockFilterReset').addEventListener('click', resetStockFilters);
  $('#btnProductNew').addEventListener('click', () => openProductModal(null));
  $('#btnLabelAll').addEventListener('click', () => {
    if (!requirePerm('can_print_label')) return;
    /* 지금 화면에 보이는 목록(필터·검색 적용 후) 그대로 라벨을 연다 */
    const list = (ST.stockRows || []).slice();
    if (!list.length) { toast('출력할 상품이 없습니다', 'err'); return; }
    labelPrinter.open(list);
  });
  $('#btnLabelSelected').addEventListener('click', () => {
    if (!requirePerm('can_print_label')) return;
    const list = ST.products.filter((p) => ST.picked.has(p.sku));
    if (!list.length) { toast('상품을 선택하세요', 'err'); return; }
    labelPrinter.open(list);
  });
  $('#btnStockExport').addEventListener('click', exportStock);
  $('#btnStockRestore').addEventListener('click', () => $('#restoreInput').click());
  $('#btnStockDownloadExcel').addEventListener('click', downloadStockExcel);
  $('#btnStockUpload').addEventListener('click', () => $('#stockUploadInput').click());
  $('#stockUploadInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    openStockUpload(file).catch((err) => toast('엑셀을 처리하지 못했습니다', 'err'));
  });
  $('#restoreInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    restoreStock(file);
  });

  $('#stockTable').addEventListener('change', (e) => {
    const all = e.target.closest('[data-pick-all]');
    if (all) {
      (ST.stockRows || []).forEach((p) => {
        if (all.checked) ST.picked.add(p.sku); else ST.picked.delete(p.sku);
      });
      syncPickUi();
      return;
    }
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      if (pick.checked) ST.picked.add(pick.dataset.sku); else ST.picked.delete(pick.dataset.sku);
      syncPickUi();
    }
  });
  $('#stockTable').addEventListener('click', async (e) => {
    const row = e.target.closest('tr[data-sku]');
    if (!row) return;
    const sku = row.dataset.sku;
    const product = ST.products.find((p) => p.sku === sku);
    if (!product) return;
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'aliases') {
      ST.expandedSku = ST.expandedSku === sku ? null : sku;
      renderStock();
    } else if (act.dataset.act === 'label') openLabelFor(product);
    else if (act.dataset.act === 'adjust') openAdjustModal(product);
    else if (act.dataset.act === 'edit') openProductModal(product);
    else if (act.dataset.act === 'del-alias') {
      try {
        await ST.store.deleteAlias(act.dataset.id);
        await reload();
        renderStock();
        toast('별칭을 삭제했습니다');
      } catch (err) {
        toast('별칭을 삭제하지 못했습니다. ' + (err && err.message ? err.message : ''), 'err', 4000);
      }
    } else if (act.dataset.act === 'add-alias') addAliasFromInput(sku);
  });
  $('#stockTable').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const input = e.target.closest('[data-alias-input]');
    if (!input) return;
    const row = input.closest('tr.alias-cell');
    const prev = row && row.previousElementSibling;
    if (prev && prev.dataset.sku) addAliasFromInput(prev.dataset.sku);
  });

  $('#logType').addEventListener('change', (e) => { ST.logs.type = e.target.value; ST.logs.page = 0; refreshLogs(); });
  $('#logFrom').addEventListener('change', (e) => { ST.logs.from = e.target.value; ST.logs.page = 0; refreshLogs(); });
  $('#logTo').addEventListener('change', (e) => { ST.logs.to = e.target.value; ST.logs.page = 0; refreshLogs(); });
  $('#logSearch').addEventListener('input', debounce((e) => { ST.logs.q = e.target.value; ST.logs.page = 0; refreshLogs(); }, 320));
  $('#btnLogToday').addEventListener('click', () => {
    const t = todayKey();
    ST.logs.from = t; ST.logs.to = t; ST.logs.page = 0;
    $('#logFrom').value = t; $('#logTo').value = t;
    refreshLogs();
  });
  $('#btnLogExport').addEventListener('click', exportLogs);
  $('#logPager').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pg]');
    if (!btn) return;
    if (btn.dataset.pg === 'prev') ST.logs.page = Math.max(0, ST.logs.page - 1);
    else ST.logs.page += 1;
    refreshLogs();
  });

  $('#setSound').addEventListener('change', (e) => { settings.sound = e.target.checked; saveSettings(); if (settings.sound) sndOk(); renderScanState(); });
  $('#setVolume').addEventListener('input', (e) => { settings.volume = Number(e.target.value); saveSettings(); });
  $('#setVolume').addEventListener('change', () => sndOk());
  $('#setAutoFocus').addEventListener('change', (e) => { settings.autoFocus = e.target.checked; saveSettings(); focusScan(); });
  $('#setVibe').addEventListener('change', (e) => { settings.vibrate = e.target.checked; saveSettings(); });
  $('#setAutoNext').addEventListener('change', (e) => { settings.autoNext = e.target.checked; saveSettings(); });
  $('#btnResetData').addEventListener('click', () => resetData('data'));
  $('#btnResetAll').addEventListener('click', () => resetAllGuarded());
  $('#btnGoAccounts').addEventListener('click', () => setView('accounts'));
  $('#btnStockUnlinked').addEventListener('click', () => {
    const list = ST.products.filter((p) => (p.stock || 0) <= 0 || aliasesOf(p.sku).length === 0);
    ST.stockSearch = '';
    ST.stockFilter = { model: '', color: '', capacity: '', inStock: false };
    ST.stockSort = 'stock';
    const search = $('#stockSearch');
    if (search) search.value = '';
    const sort = $('#stockSort');
    if (sort) sort.value = 'stock';
    renderStock();
    toast('재고 0 또는 송장 별칭 없는 SKU ' + list.length + '개를 위로 모았습니다', 'ok', 3600);
  });

  $('#btnAccountsRefresh').addEventListener('click', () => loadAccounts());
  $('#btnUserNew').addEventListener('click', openNewUserModal);
  $('#btnMyPassword').addEventListener('click', openMyPasswordModal);
  $('#btnMyLogout').addEventListener('click', async () => {
    if (ST.client) { try { await ST.client.auth.signOut(); } catch (e) {} }
    location.reload();
  });
  $('#accountsTable').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-perm-key]');
    if (!cb) return;
    saveUserPerm(cb.dataset.uid, cb.dataset.permKey, cb.checked);
  });
  $('#accountsTable').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pw]');
    if (!btn) return;
    const row = btn.closest('[data-uid]');
    if (!row) return;
    const user = ST.accounts.find((u) => u.user_id === row.dataset.uid);
    if (user) openPasswordModal(user);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const backs = $$('.modal-backdrop');
      if (backs.length) return;
      if (ST.view === 'outbound' && ST.current) {
        ST.current = null; ST.lastScan = null; renderOutbound();
      }
      return;
    }
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (!typing && (e.key === 'F2' || e.key === '/')) {
      e.preventDefault();
      focusScan();
    }
  });

  document.addEventListener('pointerdown', () => { getAudio(); }, { once: true });
  document.addEventListener('keydown', () => { getAudio(); }, { once: true });

  document.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || Array.from(e.dataTransfer.types || []).indexOf('Files') === -1) return;
    e.preventDefault();
    document.querySelector('.main').classList.add('dragging');
  });
  document.addEventListener('dragleave', (e) => {
    if (e.target === document.documentElement) document.querySelector('.main').classList.remove('dragging');
  });
  document.addEventListener('drop', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    document.querySelector('.main').classList.remove('dragging');
    const file = e.dataTransfer.files[0];
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { toast('엑셀 파일만 올릴 수 있습니다', 'err'); return; }
    if (ST.view !== 'outbound') setView('outbound');
    handleFile(file);
  });

  setInterval(focusScan, 900);
  bindBotUI();
  bindSaleAlerts();
}

/* ---------------- 계정/권한 (관리자) ---------------- */

async function loadAccounts() {
  if (!ST.client || !can('is_admin')) return;
  try {
    const res = await ST.client.rpc('wms_admin_list_users');
    if (res.error) throw res.error;
    const data = res.data;
    if (!data || data.ok === false) {
      ST.accounts = [];
      const meta = $('#accountsMeta');
      if (meta) meta.textContent = data && data.error === 'forbidden' ? '관리자 권한이 없습니다' : '목록을 불러오지 못했습니다';
      renderAccounts();
      return;
    }
    ST.accounts = data.users || [];
    renderAccounts();
  } catch (e) {
    ST.accounts = [];
    toast('직원 목록을 불러오지 못했습니다. ' + (e && e.message ? e.message : ''), 'err', 4200);
    renderAccounts();
  }
}

function permSwitch(user, key) {
  const on = !!user[key];
  const uid = esc(user.user_id);
  return '<label class="switch perm-switch"><input type="checkbox" data-uid="' + uid + '" data-perm-key="' + esc(key) + '"' +
    (on ? ' checked' : '') + ' aria-label="' + esc(PERMISSION_LABELS[key] || key) + '" /><span></span></label>';
}

function renderAccounts() {
  const table = $('#accountsTable');
  if (!table) return;
  const meta = $('#accountsMeta');
  if (meta) meta.textContent = ST.accounts.length ? ST.accounts.length + '개 계정 / 권한을 바꾸면 바로 저장됩니다' : '등록된 계정이 없습니다';
  if (!ST.accounts.length) {
    table.innerHTML = '<tbody><tr><td><div class="empty-line">계정이 없습니다. 직원 추가로 만들어 주세요.</div></td></tr></tbody>';
    return;
  }
  const head = '<thead><tr><th>직원</th><th>마지막 로그인</th>' +
    PERMISSION_KEYS.map((k) => '<th class="num">' + PERMISSION_LABELS[k] + '</th>').join('') +
    '<th class="num">활성</th><th class="actions">관리</th></tr></thead>';
  const rows = ST.accounts.map((u) => {
    const self = ST.user && u.user_id === ST.user.id;
    return '<tr data-uid="' + esc(u.user_id) + '"' + (u.is_active ? '' : ' class="inactive"') + '>' +
      '<td><div class="name">' + esc(u.display_name || '(이름 없음)') + (self ? ' <span class="badge neutral">나</span>' : '') +
        (u.is_admin ? ' <span class="badge blue">관리자</span>' : '') + '</div>' +
        '<div class="sub mono">' + esc(u.email) + '</div></td>' +
      '<td class="mono dim">' + (u.last_sign_in_at ? esc(fmtDateTime(u.last_sign_in_at)) : '-') + '</td>' +
      PERMISSION_KEYS.map((k) => '<td class="num">' + permSwitch(u, k) + '</td>').join('') +
      '<td class="num">' + permSwitch(u, 'is_active') + '</td>' +
      '<td class="actions"><button class="btn small ghost" data-pw>비밀번호</button></td>' +
    '</tr>';
  }).join('');
  table.innerHTML = head + '<tbody>' + rows + '</tbody>';
}

async function saveUserPerm(uid, key, value) {
  if (!requirePerm('is_admin')) return;
  const row = ST.accounts.find((u) => u.user_id === uid);
  const patch = {};
  patch[key] = value;
  const res = await ST.client.from('user_permissions').update(patch).eq('user_id', uid);
  if (res.error) {
    toast('저장하지 못했습니다. ' + (res.error.message || ''), 'err', 5200);
    await loadAccounts();
    return;
  }
  if (row) row[key] = value;
  if (ST.user && uid === ST.user.id) {
    ST.perms[key] = value;
    if (key === 'is_admin') { applyPermissions(); if (!value && ST.view === 'accounts') setView(firstAllowedView()); }
  }
  const label = PERMISSION_LABELS[key] || (key === 'is_active' ? '활성' : key);
  toast(label + (value ? ' 켬' : ' 끔'), 'ok', 1500);
  renderAccounts();
}

function randomPassword() {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  const buf = new Uint32Array(10);
  (window.crypto || window.msCrypto).getRandomValues(buf);
  for (let i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length];
  return out + 'A1';
}

function openNewUserModal() {
  if (!requirePerm('is_admin')) return;
  const defaults = { can_outbound: true, can_inbound: true, can_print_label: true, can_adjust_stock: false, can_manage_products: false, is_admin: false };
  const body = document.createElement('div');
  body.innerHTML =
    '<div class="form-grid">' +
      '<label class="field span2"><span>이메일 (로그인 아이디)</span><input class="input mono" data-email type="email" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="name@analo.co.kr" /></label>' +
      '<label class="field"><span>이름</span><input class="input" data-name placeholder="예: 김실장" /></label>' +
      '<label class="field"><span>초기 비밀번호 (6자 이상)</span><input class="input mono" data-pass type="text" autocomplete="new-password" /></label>' +
    '</div>' +
    '<div class="form-actions" style="margin-top:8px"><button class="btn ghost small" data-gen type="button">임시 비밀번호 만들기</button>' +
      '<span class="dim small">직원에게 직접 전달하세요. 직원이 바꿀 수는 없고, 관리자가 다시 정해 줄 수 있습니다.</span></div>' +
    '<div class="hr"></div>' +
    '<div class="perm-grid">' +
      PERMISSION_KEYS.map((k) => '<label class="lv-check"><input type="checkbox" data-perm-key="' + k + '"' +
        (defaults[k] ? ' checked' : '') + ' /> ' + PERMISSION_LABELS[k] + '</label>').join('') +
    '</div>' +
    '<div class="muted small" style="margin-top:8px">재고 수정과 상품 관리는 기본으로 꺼 둡니다. 계정/권한 화면에서 나중에 바꿀 수 있습니다.</div>';
  const m = openModal({
    title: '직원 추가',
    sub: '계정을 만들면 바로 로그인할 수 있습니다',
    body: body,
    footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button><button class="btn primary" data-create>등록</button>'
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);
  $('[data-gen]', body).addEventListener('click', () => { $('[data-pass]', body).value = randomPassword(); });
  $('[data-create]', m.el).addEventListener('click', async () => {
    const email = ($('[data-email]', body).value || '').trim().toLowerCase();
    const name = ($('[data-name]', body).value || '').trim();
    const pass = $('[data-pass]', body).value || '';
    if (!email || email.indexOf('@') < 1) { toast('이메일을 확인하세요', 'err'); return; }
    if (pass.length < 6) { toast('비밀번호는 6자 이상으로 정하세요', 'err'); return; }
    const args = { p_email: email, p_password: pass, p_display_name: name, p_is_active: true };
    PERMISSION_KEYS.forEach((k) => { args['p_' + k] = !!$('[data-perm-key="' + k + '"]', body).checked; });
    const btn = $('[data-create]', m.el);
    btn.disabled = true; btn.textContent = '등록 중';
    const res = await ST.client.rpc('wms_admin_create_user', args);
    btn.disabled = false; btn.textContent = '등록';
    if (res.error) { toast('계정을 만들지 못했습니다. ' + res.error.message, 'err', 5200); return; }
    const data = res.data || {};
    if (!data.ok) {
      const map = { email_exists: '이미 등록된 이메일입니다', bad_email: '이메일 형식이 아닙니다', weak_password: '비밀번호는 6자 이상이어야 합니다', forbidden: '관리자 권한이 없습니다' };
      toast(map[data.error] || (data.message || '계정을 만들지 못했습니다'), 'err', 5200);
      return;
    }
    m.close();
    toast(email + ' 계정을 만들었습니다', 'ok', 3600);
    await loadAccounts();
  });
}

function openPasswordModal(user) {
  if (!requirePerm('is_admin')) return;
  const body = document.createElement('div');
  body.innerHTML =
    '<p class="muted">' + esc(user.display_name || user.email) + ' 의 새 비밀번호를 정합니다. 이미 로그인해 있던 기기는 그대로 동작합니다.</p>' +
    '<div class="form-grid" style="margin-top:10px">' +
      '<label class="field"><span>새 비밀번호 (6자 이상)</span><input class="input mono" data-pass type="text" autocomplete="new-password" /></label>' +
    '</div>' +
    '<div class="form-actions"><button class="btn ghost small" data-gen type="button">임시 비밀번호 만들기</button></div>';
  const m = openModal({
    title: '비밀번호 변경',
    sub: user.email,
    body: body,
    footer: '<span class="spacer"></span><button class="btn" data-cancel>취소</button><button class="btn primary" data-save>저장</button>'
  });
  $('[data-cancel]', m.el).addEventListener('click', m.close);
  $('[data-gen]', body).addEventListener('click', () => { $('[data-pass]', body).value = randomPassword(); });
  $('[data-save]', m.el).addEventListener('click', async () => {
    const pass = $('[data-pass]', body).value || '';
    if (pass.length < 6) { toast('비밀번호는 6자 이상으로 정하세요', 'err'); return; }
    const res = await ST.client.rpc('wms_admin_set_password', { p_user_id: user.user_id, p_password: pass });
    if (res.error) { toast('바꾸지 못했습니다. ' + res.error.message, 'err', 5200); return; }
    if (!res.data || !res.data.ok) { toast('바꾸지 못했습니다. ' + ((res.data && res.data.error) || ''), 'err', 5200); return; }
    m.close();
    toast(user.email + ' 비밀번호를 바꿨습니다', 'ok', 3600);
  });
}

/* ---------------- 로그인 ---------------- */

function showGate(message) {
  document.body.classList.add('auth-locked');
  const gate = $('#authGate');
  if (gate) gate.hidden = false;
  const err = $('#authError');
  if (err) { err.hidden = !message; err.textContent = message || ''; }
  setTimeout(() => { const el = $('#authEmail'); if (el && !el.value) { try { el.focus(); } catch (e) {} } }, 80);
}

function hideGate() {
  document.body.classList.remove('auth-locked');
  const gate = $('#authGate');
  if (gate) gate.hidden = true;
}

function paintUser() {
  const chip = $('#userChip');
  if (!chip) return;
  chip.hidden = !ST.user;
  if (!ST.user) return;
  const name = (ST.perms && ST.perms.display_name) || (ST.user.email || '').split('@')[0];
  $('#userName').textContent = name;
  $('#userEmail').textContent = ST.user.email || '';
}

async function signOutWithMessage(message) {
  try { await ST.client.auth.signOut(); } catch (e) {}
  ST.perms = null;
  ST.user = null;
  ST.syncBlocked = [];
  ST.syncBlockModal = null;
  renderSyncBlockBanner();
  if (ST.store && ST.store.dispose) { try { ST.store.dispose(); } catch (e) {} }
  ST.store = null;
  showGate(message);
}

async function afterEnter() {
  try {
    const t = todayKey();
    ST.logs.from = t; ST.logs.to = t;
    const fromEl = $('#logFrom'); const toEl = $('#logTo');
    if (fromEl) fromEl.value = t;
    if (toEl) toEl.value = t;
  } catch (e) {}
  try {
    const wanted = new URLSearchParams(location.search).get('tracking');
    if (wanted) {
      const ship = findShipmentByCode(wanted);
      if (ship && ship.status === 'pending') await loadShipment(ship);
      else if (ship) toast('이미 출고 완료된 송장입니다', 'err');
      else toast('명세에 없는 운송장번호입니다', 'err');
    }
  } catch (e) {}
  setTimeout(focusScan, 200);
}

async function loadSessionAndEnter() {
  const res = await ST.client.auth.getSession();
  const session = res && res.data && res.data.session;
  if (!session || !session.user) { showGate(); return; }
  const user = session.user;
  let row = null;
  try {
    row = await fetchPermissions(ST.client, user.id);
  } catch (e) {
    showGate('권한 정보를 읽지 못했습니다. 잠시 후 새로고침해 주세요.');
    return;
  }
  if (!row) { await signOutWithMessage('등록되지 않은 계정입니다. 관리자에게 계정 등록을 요청하세요.'); return; }
  if (!row.is_active) { await signOutWithMessage('비활성화된 계정입니다. 관리자에게 문의하세요.'); return; }
  ST.user = { id: user.id, email: user.email };
  ST.perms = row;
  hideGate();
  paintUser();
  applyPermissions();
  if (!viewAllowed(ST.view)) ST.view = firstAllowedView();
  await initStore();
  setView(ST.view);
  await afterEnter();
}

async function handleLogin(event) {
  if (event) event.preventDefault();
  if (!ST.client) return;
  const email = ($('#authEmail').value || '').trim();
  const pass = $('#authPass').value || '';
  const errEl = $('#authError');
  const btn = $('#authSubmit');
  if (!email || !pass) {
    if (errEl) { errEl.hidden = false; errEl.textContent = '이메일과 비밀번호를 입력하세요.'; }
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = '로그인 중'; }
  if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
  const res = await ST.client.auth.signInWithPassword({ email: email, password: pass });
  if (btn) { btn.disabled = false; btn.textContent = '로그인'; }
  if (res.error) {
    if (errEl) { errEl.hidden = false; errEl.textContent = loginErrorMessage(res.error); }
    return;
  }
  $('#authPass').value = '';
  await loadSessionAndEnter();
}

/* ---------------- 시작 ---------------- */

async function init() {
  bindGlobal();
  bindTalktalkUI();
  bindForecastUI();
  startDayWatch();
  startBotWatch();
  if (cfg.url && cfg.key && window.supabase) {
    ST.client = createWmsClient(cfg.url, cfg.key);
    ST.client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        ST.perms = null;
        ST.user = null;
        showGate();
      } else if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        /* 1시간 JWT 가 갱신되면 Realtime 소켓에도 새 토큰을 넣고, 끊긴 사이 변경을 바로 따라잡는다. */
        try {
          const p = ST.client.realtime && typeof ST.client.realtime.setAuth === 'function'
            ? ST.client.realtime.setAuth(session && session.access_token) : null;
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (e) {}
        if (event === 'TOKEN_REFRESHED') setTimeout(() => { pollNow(); checkRealtimeHealth(false); }, 0);
      }
    });
    await loadSessionAndEnter();
    return;
  }
  // 로컬 모드: 로그인 없이 이 브라우저에만 저장
  ST.perms = LOCAL_PERMISSIONS;
  hideGate();
  paintUser();
  applyPermissions();
  await initStore();
  setView('outbound');
  await afterEnter();
}

document.addEventListener('DOMContentLoaded', init);
