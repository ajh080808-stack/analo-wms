/* 데이터 계층
   - local: 브라우저 저장소만 사용하는 오프라인 모드
   - cloud: Supabase(실시간) 모드, 같은 인터페이스
   화면 코드는 어느 모드인지 몰라도 되게 맞춰 둔다. */

import { isAblyManualOrder } from './active.js';
import { postDispatch, normalizeTrackingInput, isValidTracking, dispatchChannelLabel } from './dispatch.js';

const KEY = 'analo.wms.v1';

/* 로컬 모드의 자동 발주·취소 봇 상태(운영은 public.bot_settings · bot_action_logs, 마이그레이션 012).
   운영 기본값과 같게 발주·취소는 OFF, ntfy 알림은 ON 에서 시작한다. */
const BOT_KEY = 'analo.bot.v1';
function loadLocalBot() {
  const defaults = { id: 1, auto_confirm_enabled: false, auto_cancel_enabled: false, ntfy_enabled: true, updated_at: null };
  try {
    const raw = localStorage.getItem(BOT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const settings = Object.assign(defaults, (parsed && parsed.settings) || {});
    const logs = Array.isArray(parsed && parsed.logs) ? parsed.logs : [];
    return { settings: settings, logs: logs };
  } catch (e) {
    return { settings: defaults, logs: [] };
  }
}
function saveLocalBot(bot) {
  try { localStorage.setItem(BOT_KEY, JSON.stringify(bot)); } catch (e) {}
}

function nowIso() { return new Date().toISOString(); }
function uid(prefix) { return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
export function localDateKey(value) {
  const d = value ? new Date(value) : new Date();
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

/* ---------------- 송장 정체 키 ----------------
   운영 DB shipments 는 PK 가 shipment_id 이고 tracking_no 는 나중에 채워지는 nullable 값이다.
   '송장 대기'(tracking_no null) 주문이 여러 건이면 tracking_no 로는 서로 구분할 수 없어
   품목이 한데 합쳐진다. 그래서 화면·저장소 모두 shipment_id 를 먼저 키로 쓰고,
   shipment_id 가 없는 로컬 모드·옛 행만 tracking_no 로 구분한다. */

export function shipmentKey(ship) {
  if (!ship) return '';
  if (ship.shipment_id != null && ship.shipment_id !== '') return 'id:' + String(ship.shipment_id);
  const t = ship.tracking_no == null ? '' : String(ship.tracking_no);
  return t ? 'tr:' + t : '';
}

/* 품목 한 행이 이 송장 것인지. 양쪽에 shipment_id 가 있으면 그것으로 비교하고,
   없으면 tracking_no(빈 값 제외)로 비교한다. */
export function itemBelongsToShipment(item, ship) {
  if (!item || !ship) return false;
  if (ship.shipment_id != null && ship.shipment_id !== '' && item.shipment_id != null && item.shipment_id !== '') {
    return String(item.shipment_id) === String(ship.shipment_id);
  }
  const t = ship.tracking_no == null ? '' : String(ship.tracking_no);
  if (!t) return false;
  return String(item.tracking_no == null ? '' : item.tracking_no) === t;
}

/* ---------------- 자동 폴링·재연결 도우미 (2026-12-24) ----------------
   Realtime WebSocket 이 끊겨도 20초 폴링으로 새 주문을 따라잡기 위한 순수 함수.
   - snapshotSignature: 다시 읽은 데이터(송장·품목·상품·별칭·반품)가 정말 달라졌는지만 싸게 비교한다.
     같으면 저장소가 emit() 를 하지 않으므로 화면 재렌더·스크롤 점프·포커스 유실이 없다.
   - pendingShipmentKeys / newPendingShipmentKeys: 초기 로드 뒤 새로 생긴 '송장 대기(pending)' 송장만 고른다.
   - nextReconnectDelay: Realtime 재구독 백오프 2s → 4s → 8s → 16s → 최대 30s. */

function fnv1a(text) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16);
}

function sigField(v) { return v == null ? '' : String(v); }

/* 데이터 묶음의 가벼운 시그니처(해시 + 행 수). 표시·동작에 영향을 주는 열만 본다. */
export function snapshotSignature(snap) {
  const s = snap || {};
  const shipments = Array.isArray(s.shipments) ? s.shipments : [];
  const items = Array.isArray(s.items) ? s.items : [];
  const products = Array.isArray(s.products) ? s.products : [];
  const aliases = Array.isArray(s.aliases) ? s.aliases : [];
  const returns = Array.isArray(s.returns) ? s.returns : [];
  const lines = [];
  shipments.forEach((r) => {
    if (!r) return;
    lines.push(['S', sigField(r.shipment_id), sigField(r.tracking_no), sigField(r.status),
      r.awaiting_tracking ? '1' : '0', sigField(r.completed_at), sigField(r.created_at), sigField(r.updated_at),
      sigField(r.store_id), sigField(r.source_mode), sigField(r.order_no), sigField(r.recipient),
      sigField(r.total_qty), Array.isArray(r.tags) ? r.tags.join(',') : ''].join('|'));
  });
  items.forEach((r) => {
    if (!r) return;
    lines.push(['I', sigField(r.id), sigField(r.shipment_id), sigField(r.tracking_no), sigField(r.sku),
      sigField(r.required_qty), sigField(r.scanned_qty), r.is_canceled ? '1' : '0', r.is_addition ? '1' : '0',
      sigField(r.tag), sigField(r.clean_item_name)].join('|'));
  });
  products.forEach((r) => {
    if (!r) return;
    lines.push(['P', sigField(r.sku), sigField(r.stock), sigField(r.name), sigField(r.updated_at)].join('|'));
  });
  aliases.forEach((r) => {
    if (!r) return;
    lines.push(['A', sigField(r.id), sigField(r.alias_name), sigField(r.sku)].join('|'));
  });
  returns.forEach((r) => {
    if (!r) return;
    lines.push(['R', sigField(r.id), sigField(r.status), sigField(r.sku), sigField(r.action)].join('|'));
  });
  const counts = [shipments.length, items.length, products.length, aliases.length, returns.length].join(':');
  return fnv1a(lines.join('\n')) + ':' + counts;
}

/* 지금 '송장 대기(pending)' 인 송장 키(shipment_id 우선, 없으면 tracking_no) 목록 */
export function pendingShipmentKeys(shipments) {
  const out = [];
  (shipments || []).forEach((s) => {
    if (!s || String(s.status || '') !== 'pending') return;
    const key = shipmentKey(s);
    if (key && out.indexOf(key) === -1) out.push(key);
  });
  return out;
}

/* 이전에 본 pending 키 집합에 없던 새 송장 키만 */
export function newPendingShipmentKeys(prevKeys, shipments) {
  const prev = prevKeys instanceof Set ? prevKeys : new Set(prevKeys || []);
  return pendingShipmentKeys(shipments).filter((k) => !prev.has(k));
}

export const REALTIME_BACKOFF_MS = Object.freeze([2000, 4000, 8000, 16000, 30000]);

/* attempt 0 → 2s, 1 → 4s, 2 → 8s, 3 → 16s, 4 이상 → 최대 30s */
export function nextReconnectDelay(attempt) {
  const list = REALTIME_BACKOFF_MS;
  const n = Math.max(0, Math.floor(Number(attempt) || 0));
  return list[Math.min(n, list.length - 1)];
}

/* 목록에서 대상 송장 찾기. 송장 객체, shipmentKey() 문자열('id:44' / 'tr:123...'),
   또는 옛 호출처럼 tracking_no 문자열을 모두 받는다. */
export function resolveShipment(list, target) {
  if (!target) return null;
  const ships = list || [];
  if (typeof target === 'string') {
    if (target.indexOf('id:') === 0) {
      const id = target.slice(3);
      return ships.find((s) => s.shipment_id != null && String(s.shipment_id) === id) || null;
    }
    if (target.indexOf('tr:') === 0) {
      const tr = target.slice(3);
      return tr ? ships.find((s) => s.tracking_no != null && String(s.tracking_no) === tr) || null : null;
    }
    return ships.find((s) => s.tracking_no != null && String(s.tracking_no) === target) || null;
  }
  if (target.shipment_id != null && target.shipment_id !== '') {
    return ships.find((s) => s.shipment_id != null && String(s.shipment_id) === String(target.shipment_id)) || null;
  }
  const t = target.tracking_no == null ? '' : String(target.tracking_no);
  if (!t) return null;
  return ships.find((s) => s.tracking_no != null && String(s.tracking_no) === t) || null;
}

function emptyDb() {
  return { v: 1, products: [], aliases: [], shipments: [], items: [], logs: [], seq: { item: 0, log: 0, alias: 0, shipment: 0 } };
}

/* ---------------- local ---------------- */

export function createLocalStore(opts) {
  const options = opts || {};
  const syncUrl = String(options.syncUrl || '').replace(/\/+$/, '');
  const listeners = [];
  let db = load();
  let channel = null;
  try {
    channel = new BroadcastChannel('analo-wms');
    channel.onmessage = () => { db = load(); emit(); };
  } catch (e) { channel = null; }
  window.addEventListener('storage', (e) => { if (e.key === KEY) { db = load(); emit(); } });

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return emptyDb();
      const parsed = JSON.parse(raw);
      const base = emptyDb();
      return Object.assign(base, parsed, { seq: Object.assign(base.seq, parsed.seq || {}) });
    } catch (e) { return emptyDb(); }
  }
  function save(broadcast) {
    localStorage.setItem(KEY, JSON.stringify(db));
    if (broadcast !== false && channel) { try { channel.postMessage('sync'); } catch (e) {} }
  }
  function emit() { listeners.forEach((fn) => { try { fn(); } catch (e) {} }); }

  function buildShipmentView(target, sources) {
    const src = sources || db;
    const s = resolveShipment(src.shipments, target);
    if (!s) return null;
    const items = src.items
      .filter((x) => itemBelongsToShipment(x, s))
      .sort((a, b) => a.id - b.id);
    return { shipment: s, items: items };
  }

  return {
    mode: 'local',
    async load() { db = load(); return this.snapshot(); },
    /* 로컬 모드는 BroadcastChannel·storage 이벤트로 바로 반영되고 서버 폴링이 없다. */
    async pollRefresh() { return { changed: false, newPending: [] }; },
    checkRealtime() {},
    async loadBot() {
      const b = loadLocalBot();
      return {
        settings: Object.assign({}, b.settings),
        logs: b.logs.slice().sort((a, c) => ((Number(c && c.id) || 0) - (Number(a && a.id) || 0)))
      };
    },
    async setBotSettings(patch) {
      const b = loadLocalBot();
      const p = patch || {};
      if (p.auto_confirm_enabled !== undefined) b.settings.auto_confirm_enabled = !!p.auto_confirm_enabled;
      if (p.auto_cancel_enabled !== undefined) b.settings.auto_cancel_enabled = !!p.auto_cancel_enabled;
      if (p.ntfy_enabled !== undefined) b.settings.ntfy_enabled = !!p.ntfy_enabled;
      b.settings.updated_at = nowIso();
      saveLocalBot(b);
      return {
        ok: true,
        auto_confirm_enabled: b.settings.auto_confirm_enabled,
        auto_cancel_enabled: b.settings.auto_cancel_enabled,
        ntfy_enabled: b.settings.ntfy_enabled,
        updated_at: b.settings.updated_at
      };
    },
    snapshot() {
      return {
        products: db.products.slice(),
        aliases: db.aliases.slice(),
        shipments: db.shipments.slice(),
        items: db.items.slice(),
        // 반품 완료 확인 대기는 운영 DB(클라우드)에만 있다. 로컬 모드는 항상 비어 있다.
        returns: []
      };
    },
    onChange(fn) { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; },

    async upsertProduct(p) {
      const cur = db.products.find((x) => x.sku === p.sku);
      if (cur) {
        Object.assign(cur, { name: p.name, memo: p.memo == null ? cur.memo : p.memo, updated_at: nowIso() });
        if (p.stock != null && p.stock !== cur.stock) cur.stock = p.stock;
      } else {
        db.products.push({
          sku: p.sku, name: p.name, stock: p.stock || 0, memo: p.memo || '',
          created_at: nowIso(), updated_at: nowIso()
        });
      }
      save(); emit();
      return db.products.find((x) => x.sku === p.sku);
    },
    async deleteProduct(sku) {
      db.products = db.products.filter((x) => x.sku !== sku);
      db.aliases = db.aliases.filter((a) => a.sku !== sku);
      save(); emit();
    },
    async addAlias(aliasName, sku) {
      const name = String(aliasName || '').trim();
      if (!name) return null;
      const dup = db.aliases.find((a) => a.alias_name === name);
      if (dup) {
        if (dup.sku !== sku) { dup.sku = sku; save(); emit(); }
        return dup;
      }
      const row = { id: ++db.seq.alias, alias_name: name, sku: sku, created_at: nowIso() };
      db.aliases.push(row); save(); emit();
      return row;
    },
    async deleteAlias(id) {
      db.aliases = db.aliases.filter((a) => String(a.id) !== String(id));
      save(); emit();
    },

    /* 송장 등록 및 발송처리 (로컬 모드)
       운영은 analo-sync 가 쇼핑몰 발송처리를 하고 DB 를 바꾼다. 로컬 모드에서는 서버가 있으면
       같이 부러 보고(주소만 있으면), 응답이 성공이면 이 브라우저 저장소에도 같은 규칙으로 반영한다.
       재고는 건드리지 않는다(출고 확정 때만 움직인다). */
    async registerDispatch(target, trackingNo) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, status: 0, code: 'not_found', message: '주문을 찾지 못했습니다' };
      const tracking = normalizeTrackingInput(trackingNo);
      if (!isValidTracking(tracking)) {
        return { ok: false, status: 0, code: 'bad_tracking', message: '송장번호는 숫자 8~14자리입니다' };
      }
      const dup = db.shipments.find((s) => s !== ship && normalizeTrackingInput(s.tracking_no) === tracking);
      if (dup) {
        return { ok: false, status: 0, code: 'duplicate_tracking', message: '같은 송장번호가 다른 주문에 이미 있습니다' };
      }
      let server = null;
      if (syncUrl && ship.shipment_id != null) {
        server = await postDispatch({ syncUrl: syncUrl, shipmentId: ship.shipment_id, trackingNo: tracking });
        if (!server.ok) return server;
      }
      const now = nowIso();
      ship.tracking_no = tracking;
      ship.awaiting_tracking = false;
      ship.tracking_registered_at = now;
      ship.created_at = now;
      if (!ship.carrier_name) ship.carrier_name = '로젠택배';
      ship.carrier_code = ship.carrier_code || 'KGB';
      ship.updated_at = now;
      db.items.forEach((it) => {
        const sameShipment = it.shipment_id != null && String(it.shipment_id) === String(ship.shipment_id);
        /* 옛 로컬 데이터(shipment_id 없음)는 주문번호로만 같은 건을 찾는다. 관계없는 품목은 건드리지 않는다. */
        const legacy = it.shipment_id == null && ship.shipment_id == null
          && String(it.order_id || '') === String(ship.order_no || '');
        if (sameShipment || legacy) it.tracking_no = tracking;
      });
      save(); emit();
      const label = dispatchChannelLabel(ship) || '쇼핑몰';
      return {
        ok: true,
        status: server ? server.status : 0,
        code: 'ok',
        message: server ? server.message : label + ' 발송처리 완료(로컬 모드: 이 브라우저에만 반영)'
      };
    },

    async importShipments(list, batchLabel) {
      const result = { imported: 0, updated: 0, skipped: 0, skippedList: [] };
      list.forEach((ship) => {
        const existing = db.shipments.find((s) => s.tracking_no === ship.tracking_no);
        if (existing && existing.status === 'completed') {
          result.skipped++;
          result.skippedList.push({ tracking_no: ship.tracking_no, reason: '이미 출고 완료' });
          return;
        }
        db.items = db.items.filter((i) => i.tracking_no !== ship.tracking_no);
        const record = {
          tracking_no: ship.tracking_no,
          recipient: ship.recipient || '',
          total_qty: ship.total_qty,
          status: 'pending',
          tags: ship.tags || [],
          batch_label: batchLabel || '',
          center: ship.center || '',
          order_no: ship.order_no || '',
          completed_at: null,
          created_at: existing ? existing.created_at : (ship.created_at || nowIso())
        };
        if (existing) {
          Object.assign(existing, record);
          result.updated++;
        } else {
          db.shipments.push(record);
          result.imported++;
        }
        ship.items.forEach((it) => {
          db.items.push({
            id: ++db.seq.item,
            tracking_no: ship.tracking_no,
            raw_item_name: it.raw_item_name,
            clean_item_name: it.clean_item_name,
            tag: it.tag || '',
            sku: it.sku || null,
            required_qty: it.required_qty,
            scanned_qty: 0
          });
        });
      });
      save(); emit();
      return result;
    },

    async getShipment(target) { return buildShipmentView(target); },

    async scanItem(target, itemId) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      if (ship.status !== 'pending') return { ok: false, error: 'already_completed' };
      const item = db.items.find((i) => String(i.id) === String(itemId) && itemBelongsToShipment(i, ship));
      if (!item) return { ok: false, error: 'item_not_found' };
      if (item.scanned_qty >= item.required_qty) return { ok: false, error: 'over_qty', item: item };
      item.scanned_qty += 1;
      save(); emit();
      const remaining = db.items.filter((i) => itemBelongsToShipment(i, ship) && i.scanned_qty < i.required_qty).length;
      return { ok: true, item: item, remaining: remaining, completed: remaining === 0 };
    },

    async assignItemSku(target, itemId, sku) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      const item = db.items.find((i) => String(i.id) === String(itemId) && itemBelongsToShipment(i, ship));
      if (!item) return { ok: false, error: 'item_not_found' };
      item.sku = sku;
      save(); emit();
      return { ok: true };
    },

    async setItemQty(target, itemId, qty) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      const item = db.items.find((i) => String(i.id) === String(itemId) && itemBelongsToShipment(i, ship));
      if (!item) return { ok: false, error: 'item_not_found' };
      item.scanned_qty = Math.max(0, Math.min(999, parseInt(qty, 10) || 0));
      save(); emit();
      const remaining = db.items.filter((i) => itemBelongsToShipment(i, ship) && i.scanned_qty < i.required_qty).length;
      return { ok: true, item: item, remaining: remaining, completed: remaining === 0 };
    },

    async completeShipment(target) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      if (ship.status === 'completed') return { ok: false, error: 'already_completed' };
      /* 에이블리 수동 주문은 등록(registerManualOrder) 때 이미 재고에서 빠졌다.
         출고 완료 때 다시 빼면 이중 차감이므로 상태·기록만 정리한다.
         로컬에는 예약(reserved) 개념이 없어서, 송장번호를 나중에 적은 주문(포장 대기로 넘기기)도
         isAblyManualOrder(송장번호 없음)로는 구분되지 않는다. 그래서 store_id ABLY% + source_mode MANUAL 로 판단한다. */
      const storeId = String(ship.store_id == null ? '' : ship.store_id).trim().toLowerCase();
      const ablyManual = storeId.startsWith('ably') && String(ship.source_mode || '').toUpperCase() === 'MANUAL';
      const items = db.items.filter((i) => itemBelongsToShipment(i, ship));
      const tracking = ship.tracking_no == null ? '' : ship.tracking_no;
      const bySku = new Map();
      items.forEach((i) => {
        if (!i.sku) return;
        const cur = bySku.get(i.sku) || { qty: 0, name: i.clean_item_name };
        cur.qty += i.required_qty;
        bySku.set(i.sku, cur);
      });
      bySku.forEach((v, sku) => {
        const product = db.products.find((p) => p.sku === sku);
        if (!product) return;
        if (!ablyManual) {
          product.stock = (product.stock || 0) - v.qty;
          product.updated_at = nowIso();
        }
        db.logs.push({
          id: ++db.seq.log, type: 'OUT', tracking_no: tracking, recipient: ship.recipient,
          sku: sku, product_name: product.name, qty_change: -v.qty, stock_after: product.stock,
          note: '출고 검수 완료', created_at: nowIso()
        });
      });
      ship.status = 'completed';
      ship.awaiting_tracking = false;
      ship.completed_at = nowIso();
      save(); emit();
      return { ok: true, tracking_no: tracking, shipment_id: ship.shipment_id };
    },

    /* 수동 출고 완료 (바코드 없이)
       바코드를 찍을 수 없는 날, 눈으로 확인한 사람이 버튼 한 번으로 끝낼 수 있게 한다.
       품목 수량을 필요 수량까지 채운 뒤 기존 출고 확정과 같은 경로로 상태·재고를 정산한다.
       송장번호 없는 에이블리 수동 주문(ABLY%)도 송장번호 없이 완료할 수 있다. */
    async completeShipmentManual(target) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      const noTracking = ship.tracking_no == null || ship.tracking_no === '';
      if (noTracking && !isAblyManualOrder(ship)) return { ok: false, error: 'tracking_missing' };
      if (ship.status === 'completed') return { ok: false, error: 'already_completed' };
      db.items.forEach((i) => {
        if (!itemBelongsToShipment(i, ship)) return;
        if (i.scanned_qty < i.required_qty) i.scanned_qty = i.required_qty;
      });
      save(); emit();
      return this.completeShipment(ship);
    },

    /* 에이블리 수동 주문 '포장 대기로 넘기기 (송장 출력 완료)' — 로컬 모드
       로젠에 등록하고 송장을 뽑은 뒤 누르는 버튼이다. awaiting_tracking 만 false 로 바꿔
       목록에서 '송장 대기' → '검수 가능'으로 옮기고 로젠 엑셀 대상에서 빼다.
       송장번호를 적었으면 tracking_no 와 그 주문 품목에도 같이 넣는다.
       재고는 건드리지 않는다(등록 때 이미 빠져 있고, 차감은 수동 출고 완료 때 한 번). */
    async markAblyTrackingIssued(target, trackingNo) {
      const ship = resolveShipment(db.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_shipment' };
      const storeId = String(ship.store_id == null ? '' : ship.store_id).trim().toLowerCase();
      if (!storeId.startsWith('ably')) return { ok: false, error: 'not_ably_order' };
      if (String(ship.status) === 'completed') return { ok: false, error: 'already_completed' };
      const tracking = String(trackingNo == null ? '' : trackingNo).trim();
      if (tracking && db.shipments.some((s) => String(s.shipment_id) !== String(ship.shipment_id)
        && String(s.tracking_no == null ? '' : s.tracking_no).trim() === tracking)) {
        return { ok: false, error: 'duplicate_tracking' };
      }
      ship.awaiting_tracking = false;
      if (tracking) {
        ship.tracking_no = tracking;
        db.items.forEach((i) => { if (itemBelongsToShipment(i, ship)) i.tracking_no = tracking; });
      }
      ship.updated_at = nowIso();
      save(); emit();
      return {
        ok: true, shipment_id: ship.shipment_id, store_id: ship.store_id,
        tracking_no: ship.tracking_no, awaiting_tracking: false
      };
    },

    /* 에이블리 주문 붙여넣기 등록 (로컬 모드)
       운영과 같은 모양의 송장 대기 행(store_id ABLY_MANUAL, source_mode MANUAL, tracking_no null)을
       만들고 재고를 차감한다. 로컬에는 예약(reserved) 개념이 없으므로 stock 에서 바로 뺀다. */
    async registerManualOrder(order) {
      const o = order || {};
      const storeId = String(o.store_id || 'ABLY_MANUAL').trim().toUpperCase() || 'ABLY_MANUAL';
      const orderNo = String(o.order_no || '').trim();
      const sku = String(o.sku || '').trim();
      const qty = parseInt(o.qty, 10) || 0;
      const recipient = String(o.recipient || '').trim();
      if (!orderNo) return { ok: false, error: 'order_no_missing' };
      if (!recipient) return { ok: false, error: 'recipient_missing' };
      if (!sku) return { ok: false, error: 'unknown_sku' };
      if (qty < 1) return { ok: false, error: 'bad_qty' };
      if (db.shipments.some((s) => String(s.order_no || '') === orderNo && String(s.store_id || '').toUpperCase().indexOf('ABLY') === 0)) {
        return { ok: false, error: 'duplicate_order' };
      }
      const product = db.products.find((p) => p.sku === sku);
      if (!product) return { ok: false, error: 'unknown_sku' };
      const memo = String(o.shipping_memo || '').trim() === '-' ? '' : String(o.shipping_memo || '').trim();
      const sid = (db.seq.shipment || 0) + 1;
      db.seq.shipment = sid;
      db.shipments.push({
        shipment_id: sid, tracking_no: null,
        recipient: recipient, recipient_phone: String(o.recipient_phone || '').trim(),
        recipient_address: String(o.recipient_address || '').trim(), shipping_memo: memo,
        total_qty: qty, status: 'pending', tags: [], batch_label: '', center: '',
        awaiting_tracking: true, store_id: storeId, source_mode: 'MANUAL',
        order_no: orderNo, completed_at: null, created_at: nowIso(), updated_at: nowIso()
      });
      db.items.push({
        id: ++db.seq.item, shipment_id: sid, tracking_no: null,
        order_item_id: null, order_id: orderNo, item_source: 'MANUAL',
        sku: sku, raw_item_name: product.name, clean_item_name: product.name,
        tag: '', required_qty: qty, scanned_qty: 0, is_addition: false, is_canceled: false
      });
      const before = product.stock || 0;
      product.stock = Math.max(0, before - qty);
      product.updated_at = nowIso();
      db.logs.push({
        id: ++db.seq.log, type: 'ADJUST', tracking_no: '', recipient: recipient, sku: sku,
        product_name: product.name, qty_change: product.stock - before, stock_after: product.stock,
        note: '에이블리 주문 등록 (' + orderNo + ')', created_at: nowIso()
      });
      save(); emit();
      return {
        ok: true, shipment_id: sid, store_id: storeId, order_no: orderNo, sku: sku,
        product_name: product.name, qty: qty, recipient: recipient,
        stock: product.stock, reserved_qty: qty, outbox_pushed: 0
      };
    },

    /* 반품 확인은 운영 DB 기능이다(로컬에는 반품 대기 자체가 없다). */
    async resolveReturn() {
      return { ok: false, error: 'cloud_only' };
    },

    /* 재고 동기화 보류는 운영 DB(analo-sync) 기능이다 — 로컬에는 없다. */
    async loadBlockedSync() {
      return { ok: true, items: [], unavailable: false };
    },
    async approveBlocked() {
      return { ok: false, error: 'cloud_only' };
    },

    async receive(sku, qty, note) {
      const product = db.products.find((p) => p.sku === sku);
      if (!product) return { ok: false, error: 'unknown_sku' };
      const n = parseInt(qty, 10) || 0;
      if (n === 0) return { ok: false, error: 'zero_qty' };
      product.stock = (product.stock || 0) + n;
      product.updated_at = nowIso();
      const log = {
        id: ++db.seq.log, type: 'IN', tracking_no: '', recipient: '', sku: sku,
        product_name: product.name, qty_change: n, stock_after: product.stock,
        note: note || '입고', created_at: nowIso()
      };
      db.logs.push(log);
      save(); emit();
      return { ok: true, stock: product.stock, log: log, product: product };
    },

    async adjust(sku, newStock, note) {
      const product = db.products.find((p) => p.sku === sku);
      if (!product) return { ok: false, error: 'unknown_sku' };
      const target = parseInt(newStock, 10);
      if (isNaN(target)) return { ok: false, error: 'bad_qty' };
      const diff = target - (product.stock || 0);
      if (diff === 0) return { ok: true, stock: product.stock, unchanged: true };
      product.stock = target;
      product.updated_at = nowIso();
      const log = {
        id: ++db.seq.log, type: 'ADJUST', tracking_no: '', recipient: '', sku: sku,
        product_name: product.name, qty_change: diff, stock_after: target,
        note: note || '재고 실사 조정', created_at: nowIso()
      };
      db.logs.push(log);
      save(); emit();
      return { ok: true, stock: target, log: log, product: product };
    },

    /* 엑셀 일괄 수정: 항목마다 목표 수량을 넣고 조정 로그를 남긴다. */
    async applyStockEdits(items, note) {
      const label = note || '엑셀 일괄 수정';
      const done = [];
      let changed = 0;
      let before = 0;
      let after = 0;
      (items || []).forEach((it) => {
        const product = db.products.find((p) => p.sku === it.sku);
        if (!product) return;
        const target = parseInt(it.qty, 10);
        if (isNaN(target)) return;
        const old = product.stock || 0;
        const diff = target - old;
        before += old; after += target;
        done.push({ sku: it.sku, before: old, after: target, delta: diff });
        if (diff === 0) return;
        product.stock = target;
        product.updated_at = nowIso();
        db.logs.push({
          id: ++db.seq.log, type: 'ADJUST', tracking_no: '', recipient: '', sku: it.sku,
          product_name: product.name, qty_change: diff, stock_after: target,
          note: label, created_at: nowIso()
        });
        changed += 1;
      });
      save(); emit();
      return {
        ok: true, changed: changed, unchanged: done.length - changed,
        total_before: before, total_after: after, total_delta: after - before, items: done
      };
    },

    async getLogs(filter) {
      const f = filter || {};
      let rows = db.logs.slice();
      if (f.type) rows = rows.filter((l) => l.type === f.type);
      if (f.from) rows = rows.filter((l) => localDateKey(l.created_at) >= f.from);
      if (f.to) rows = rows.filter((l) => localDateKey(l.created_at) <= f.to);
      if (f.q) {
        const q = String(f.q).toLowerCase();
        rows = rows.filter((l) => [l.tracking_no, l.recipient, l.sku, l.product_name, l.note]
          .some((v) => String(v || '').toLowerCase().includes(q)));
      }
      rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      return { rows: rows, total: rows.length };
    },

    async reset(scope) {
      db.shipments = [];
      db.items = [];
      db.logs = [];
      if (scope === 'all') { db.products = []; db.aliases = []; }
      else {
        db.products.forEach((p) => { p.stock = 0; });
      }
      save(); emit();
      return { ok: true };
    },

    async importMaster(products, aliases) {
      const res = { products: 0, aliases: 0 };
      (products || []).forEach((p) => {
        if (!p || !p.sku) return;
        const cur = db.products.find((x) => x.sku === p.sku);
        if (cur) {
          if (p.name) cur.name = p.name;
          if (p.memo != null) cur.memo = p.memo;
          if (p.stock != null) cur.stock = p.stock;
          cur.updated_at = nowIso();
        } else {
          db.products.push({
            sku: p.sku, name: p.name || p.sku, stock: p.stock || 0, memo: p.memo || '',
            created_at: nowIso(), updated_at: nowIso()
          });
        }
        res.products += 1;
      });
      (aliases || []).forEach((a) => {
        if (!a || !a.alias_name || !a.sku) return;
        const dup = db.aliases.find((x) => x.alias_name === a.alias_name);
        if (dup) dup.sku = a.sku;
        else db.aliases.push({ id: ++db.seq.alias, alias_name: a.alias_name, sku: a.sku, created_at: nowIso() });
        res.aliases += 1;
      });
      save(); emit();
      return res;
    },

    async backup() {
      return { products: db.products.slice(), aliases: db.aliases.slice() };
    }
  };
}

/* ---------------- cloud (Supabase) ---------------- */

export function createCloudStore(url, anonKey, opts) {
  const options = opts || {};
  const syncUrl = String(options.syncUrl || '').replace(/\/+$/, '');
  const getToken = typeof options.getToken === 'function' ? options.getToken : null;
  const client = (opts && opts.client) || supabase.createClient(url, anonKey, { auth: { persistSession: false } });
  const listeners = [];
  const data = { products: [], aliases: [], shipments: [], items: [], returns: [] };
  let loaded = false;
  let timer = null;
  /* 폴링 비교용 기준 시그니처와 마지막으로 본 pending 송장 키 */
  let sig = '';
  let sigReady = false;
  let pendingKeys = new Set();
  /* adopt 마다 +1. 폴링이 읽는 사이 다른 경로(refresh)가 더 새 데이터를 넣었으면 묵은 결과로 덮지 않는다. */
  let fetchSeq = 0;

  function emit() { listeners.forEach((fn) => { try { fn(); } catch (e) {} }); }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => { store.refresh().then(emit).catch(() => emit()); }, 250);
  }

  async function must(promise, label) {
    const res = await promise;
    if (res.error) {
      const err = new Error(res.error.message || 'Supabase 오류');
      err.code = res.error.code;
      err.detail = res.error.details || res.error.hint || '';
      err.label = label;
      throw err;
    }
    return res.data;
  }

  /* RPC 자체가 없는 DB(마이그레이션 전)인지 */
  function missingFunction(error) {
    if (!error) return false;
    if (error.code === 'PGRST202' || error.code === '42883') return true;
    return /could not find the function|function .* does not exist/i.test(error.message || '');
  }

  /* wms_excel_apply_stock 이 없는 DB용 대체 경로.
     한 건씩 기존 RPC를 부르므로 도중에 실패하면 앞의 건만 반영된 상태가 남는다.
     그래서 몇 건이 반영됐는지를 오류에 담아 화면이 그대로 알 수 있게 한다. */
  async function applyStockOneByOne(list, label) {
    const done = [];
    let before = 0;
    let after = 0;
    let used = '';
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      let res = await client.rpc('wms_sync_adjust_physical', {
        p_sku: it.sku, p_new_physical: Number(it.qty), p_expected_version: null,
        p_note: label, p_force: true, p_warehouse: 'WH_MAIN'
      });
      if (res.error && missingFunction(res.error)) {
        res = await client.rpc('wms_adjust', { p_sku: it.sku, p_new_stock: Number(it.qty), p_note: label });
        used = 'wms_adjust';
      } else if (!res.error) {
        used = 'wms_sync_adjust_physical';
      }
      if (res.error) {
        const err = new Error(res.error.message || '재고를 반영하지 못했습니다');
        err.applied = done.length;
        throw err;
      }
      const data = res.data || {};
      if (data.ok === false) {
        const err = new Error(data.error || '재고를 반영하지 못했습니다');
        err.applied = done.length;
        err.rpc = data;
        throw err;
      }
      if (!data.unchanged) {
        done.push({ sku: it.sku, before: it.expected, after: it.qty, delta: Number(it.qty) - Number(it.expected) });
      }
      before += Number(it.expected) || 0;
      after += Number(it.qty) || 0;
    }
    return {
      ok: true, fallback: used, changed: done.length, unchanged: list.length - done.length,
      total_before: before, total_after: after, total_delta: after - before, items: done
    };
  }

  /* 반품 완료 확인 대기 (마이그레이션 005).
     표가 아직 없는 DB(마이그레이션 전)에서는 화면이 깨지지 않도록 빈 목록으로 둔다. */
  async function loadReturns() {
    const res = await client.from('return_review_queue')
      .select('*')
      .order('returned_at', { ascending: true })
      .limit(200);
    // 대기(pending)만 화면에 쓴다. 필터를 서버에 맡기지 않고 여기서 거른다(테스트 대역·구버전 호환).
    if (!res.error) return (res.data || []).filter((r) => String(r.status || 'pending') === 'pending');
    const code = res.error.code || '';
    const msg = res.error.message || '';
    // 표가 없는 DB(마이그레이션 전)이거나 이 계정에 조회 권한이 없으면 빈 목록으로 둔다.
    // (권한이 없는 계정은 어차피 반품을 처리할 수 없고, 목록 하나 때문에 화면 전체가 죽으면 안 된다)
    if (code === 'PGRST205' || code === '42P01' || code === '42501'
      || /does not exist|Could not find the table|permission denied/i.test(msg)) {
      return [];
    }
    throw new Error(msg || '반품 대기 목록을 읽지 못했습니다');
  }

  async function fetchAll() {
    const [products, aliases, shipments, items] = await Promise.all([
      must(client.from('products').select('*').order('sku'), 'products'),
      must(client.from('product_aliases').select('*').order('id'), 'product_aliases'),
      must(client.from('shipments').select('*').order('created_at', { ascending: false }).limit(2000), 'shipments'),
      must(client.from('shipment_items').select('*').order('id').limit(8000), 'shipment_items')
    ]);
    const returns = await loadReturns();
    return {
      products: products || [], aliases: aliases || [], shipments: shipments || [],
      items: items || [], returns: returns || []
    };
  }

  function adopt(next) {
    data.products = next.products || [];
    data.aliases = next.aliases || [];
    data.shipments = next.shipments || [];
    data.items = next.items || [];
    data.returns = next.returns || [];
    sig = snapshotSignature(data);
    pendingKeys = new Set(pendingShipmentKeys(data.shipments));
    sigReady = true;
    loaded = true;
    fetchSeq += 1;
  }

  function clearRealtimeTimer() {
    if (store._rtTimer) { clearTimeout(store._rtTimer); store._rtTimer = null; }
  }
  function removeOldChannel() {
    const old = store._channel;
    store._channel = null;
    if (!old) return;
    try {
      const p = client.removeChannel(old);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }
  function resubscribeRealtime() {
    if (store._rtDisposed) return;
    removeOldChannel();
    store.ensureRealtime();
  }
  function scheduleRealtimeReconnect() {
    if (store._rtDisposed || store._rtTimer) return;
    const delay = nextReconnectDelay(store._rtAttempt);
    store._rtAttempt = (store._rtAttempt || 0) + 1;
    store._rtTimer = setTimeout(() => {
      store._rtTimer = null;
      resubscribeRealtime();
    }, delay);
  }
  function handleRealtimeStatus(status) {
    const s = String(status || '').toUpperCase();
    store._rtStatus = s || 'UNKNOWN';
    if (s === 'SUBSCRIBED') {
      store._rtDown = false;
      store._rtAttempt = 0;
      clearRealtimeTimer();
      /* (재)구독이 붙으면 한 번 조용히 다시 읽어 끊긴 사이 놓친 변경을 따라잡는다.
         바뀐 게 없으면 pollRefresh 가 emit 하지 않으므로 화면은 깜빡이지 않는다. */
      if (loaded) store.pollRefresh().catch(() => {});
      return;
    }
    if (s === 'CLOSED' || s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') {
      store._rtDown = true;
      scheduleRealtimeReconnect();
    }
  }

  const store = {
    mode: 'cloud',
    client: client,
    async load() { await store.refresh(); return store.snapshot(); },
    snapshot() {
      return {
        products: data.products.slice(),
        aliases: data.aliases.slice(),
        shipments: data.shipments.slice(),
        items: data.items.slice(),
        returns: data.returns.slice()
      };
    },
    async refresh() {
      adopt(await fetchAll());
    },
    /* 20초 자동 폴링용: 다시 읽어 시그니처가 바뀐 경우에만 데이터를 갈아끼우고 emit 한다.
       바뀐 게 없으면 emit 을 부르지 않는다(화면 재렌더·스크롤 점프 0).
       초기 로드(load) 이후 새로 생긴 '송장 대기' 송장 키를 newPending 으로 돌려준다. */
    async pollRefresh() {
      const startedAt = fetchSeq;
      const next = await fetchAll();
      /* 읽는 사이 다른 refresh 가 더 새 데이터를 반영했으면 이 결과는 버린다(다음 주기에 다시 본다). */
      if (fetchSeq !== startedAt) return { changed: false, stale: true, newPending: [], signature: sig };
      const nextSig = snapshotSignature(next);
      if (!sigReady) {
        adopt(next);
        return { changed: false, baseline: true, newPending: [], signature: nextSig };
      }
      if (nextSig === sig) return { changed: false, newPending: [], signature: nextSig };
      const freshPending = newPendingShipmentKeys(pendingKeys, next.shipments);
      adopt(next);
      emit();
      return { changed: true, newPending: freshPending, signature: nextSig };
    },
    onChange(fn) {
      listeners.push(fn);
      store.ensureRealtime();
      return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },
    ensureRealtime() {
      if (store._channel || store._rtDisposed) return;
      let ch = null;
      try { ch = client.channel('analo-wms'); } catch (e) { return; }
      if (!ch || typeof ch.on !== 'function') return;
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: 'shipments' }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'shipment_items' }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'product_aliases' }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'return_review_queue' }, schedule);
      store._channel = ch;
      store._rtStatus = 'CONNECTING';
      try { ch.subscribe((status) => handleRealtimeStatus(status)); } catch (e) {}
    },
    /* 탭 복귀·온라인 때 채널 상태를 점검한다. force 면 즉시 새 채널로 다시 붙는다. */
    checkRealtime(force) {
      if (store._rtDisposed) return;
      if (!store._channel) { store.ensureRealtime(); return; }
      const st = String(store._rtStatus || '').toUpperCase();
      const bad = st === 'CLOSED' || st === 'CHANNEL_ERROR' || st === 'TIMED_OUT';
      if (!force && !bad) return;
      if (!force && store._rtTimer) return;
      clearRealtimeTimer();
      store._rtAttempt = 0;
      store._rtDown = true;
      resubscribeRealtime();
    },
    realtimeStatus() { return store._rtStatus || ''; },

    async upsertProduct(p) {
      await must(client.from('products').upsert({
        sku: p.sku, name: p.name, memo: p.memo || '',
        ...(p.stock != null ? { stock: p.stock } : {}),
        updated_at: nowIso()
      }, { onConflict: 'sku' }), 'products.upsert');
      await store.refresh(); emit();
      return data.products.find((x) => x.sku === p.sku);
    },
    async deleteProduct(sku) {
      await must(client.from('products').delete().eq('sku', sku), 'products.delete');
      await store.refresh(); emit();
    },
    async addAlias(aliasName, sku) {
      const name = String(aliasName || '').trim();
      if (!name) return null;
      await must(client.from('product_aliases').upsert({ alias_name: name, sku: sku }, { onConflict: 'alias_name' }), 'aliases.upsert');
      await store.refresh(); emit();
      return data.aliases.find((a) => a.alias_name === name);
    },
    async deleteAlias(id) {
      await must(client.from('product_aliases').delete().eq('id', id), 'aliases.delete');
      await store.refresh(); emit();
    },

    /* 송장 등록 및 발송처리 (클라우드 모드)
       서버(analo-sync) POST /wms/dispatch 가 쇼핑몰 발송처리를 하고 shipments 만 바꿈다.
       화면은 성공 뒤 Supabase 에서 다시 읽어 '검수 가능' 상태를 보여 준다(재고는 그대로). */
    async registerDispatch(target, trackingNo) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, status: 0, code: 'not_found', message: '주문을 찾지 못했습니다' };
      if (ship.shipment_id == null || ship.shipment_id === '') {
        return { ok: false, status: 0, code: 'unknown_shipment', message: '이 주문은 아직 서버에 등록되지 않았습니다' };
      }
      const tracking = normalizeTrackingInput(trackingNo);
      if (!isValidTracking(tracking)) {
        return { ok: false, status: 0, code: 'bad_tracking', message: '송장번호는 숫자 8~14자리입니다' };
      }
      let token = '';
      if (getToken) {
        try { token = (await getToken()) || ''; } catch (e) { token = ''; }
      }
      if (!token) {
        return { ok: false, status: 401, code: 'unauthorized', message: '로그인이 만료되었습니다. 다시 로그인한 뒤 시도해 주세요' };
      }
      const res = await postDispatch({
        syncUrl: syncUrl,
        token: token,
        shipmentId: ship.shipment_id,
        trackingNo: tracking
      });
      if (!res.ok) return res;
      await store.refresh(); emit();
      return res;
    },

    async importShipments(list, batchLabel) {
      const payload = list.map((s) => ({
        tracking_no: s.tracking_no, recipient: s.recipient || '', total_qty: s.total_qty,
        tags: s.tags || [], center: s.center || '', order_no: s.order_no || '',
        items: s.items.map((i) => ({
          raw_item_name: i.raw_item_name, clean_item_name: i.clean_item_name,
          tag: i.tag || '', sku: i.sku, required_qty: i.required_qty
        }))
      }));
      const res = await must(client.rpc('wms_import_batch', { p_batch: batchLabel || '', p_shipments: payload }), 'wms_import_batch');
      await store.refresh(); emit();
      return res || { imported: 0, updated: 0, skipped: 0, skippedList: [] };
    },

    async getShipment(target) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return null;
      return {
        shipment: ship,
        items: data.items.filter((i) => itemBelongsToShipment(i, ship)).sort((a, b) => a.id - b.id)
      };
    },

    /* 스캔·수량 수정·출고 확정 RPC 는 지금도 실제 송장번호(p_tracking)로 행을 찾는다.
       송장번호가 아직 없는(미등록) 주문은 RPC 가 찾지 못하므로, 호출하지 않고 안내용 오류를 돌려준다.
       송장번호가 붙으면 같은 shipment_id 행에 tracking_no 가 채워지고 그때부터 그대로 동작한다. */
    async scanItem(target, itemId) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      if (ship.tracking_no == null || ship.tracking_no === '') return { ok: false, error: 'tracking_missing' };
      const res = await must(client.rpc('wms_scan_item', { p_tracking: ship.tracking_no, p_item_id: Number(itemId) }), 'wms_scan_item');
      if (!res) return { ok: false, error: 'no_result' };
      if (res.ok) {
        const idx = data.items.findIndex((i) => String(i.id) === String(itemId));
        if (idx >= 0 && res.item) data.items[idx] = res.item;
        timer = null;
      }
      emit();
      return res;
    },

    async assignItemSku(target, itemId, sku) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      let q = client.from('shipment_items').update({ sku: sku }).eq('id', Number(itemId));
      if (ship.shipment_id != null && ship.shipment_id !== '') q = q.eq('shipment_id', ship.shipment_id);
      else q = q.eq('tracking_no', ship.tracking_no);
      await must(q, 'items.assignSku');
      await store.refresh(); emit();
      return { ok: true };
    },

    async setItemQty(target, itemId, qty) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      if (ship.tracking_no == null || ship.tracking_no === '') return { ok: false, error: 'tracking_missing' };
      const res = await must(client.rpc('wms_set_item_qty', { p_tracking: ship.tracking_no, p_item_id: Number(itemId), p_qty: Number(qty) }), 'wms_set_item_qty');
      await store.refresh(); emit();
      return res;
    },

    async completeShipment(target) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      if (ship.tracking_no == null || ship.tracking_no === '') return { ok: false, error: 'tracking_missing' };
      const res = await must(client.rpc('wms_complete_shipment', { p_tracking: ship.tracking_no }), 'wms_complete_shipment');
      await store.refresh(); emit();
      return res;
    },

    /* 수동 출고 완료 (바코드 없이)
       스캔한 품목이 없어도 된다. 아직 덜 채워진 품목 수량을 필요 수량까지 채운 뒤
       기존 wms_complete_shipment 한 번으로 예약 해제와 실물 재고 차감, 채널 재고 푸시까지 끝낸다.
       송장번호 없는(미등록) 주문은 RPC 가 tracking_no 로는 찾지 못하므로 호출하지 않는다.
       단, 에이블리 수동 주문(ABLY% · tracking_no NULL)은 shipment_id 로 wms_complete_shipment 를 불러
       송장번호 없이도 완료한다(마이그레이션 010). */
    async completeShipmentManual(target) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_tracking' };
      const ablyManual = isAblyManualOrder(ship);
      const noTracking = ship.tracking_no == null || ship.tracking_no === '';
      if (noTracking && !ablyManual) return { ok: false, error: 'tracking_missing' };
      if (String(ship.status) === 'completed') return { ok: false, error: 'already_completed' };

      if (ablyManual) {
        /* wms_set_item_qty 는 tracking_no 로 품목을 찾아 p_tracking 이 NULL 이면 쓸 수 없다.
           DB 함수 wms_complete_shipment(p_tracking => NULL, p_shipment_id => ...) 가 한 트랜잭션으로
           품목 수량 채움(scanned_qty = required_qty) + 실물 −qty · 예약 −qty(가용 재고 그대로 = 이중 차감 없음)
           + 출고 완료(status completed, awaiting_tracking false)를 처리한다. */
        const res = await client.rpc('wms_complete_shipment', { p_shipment_id: Number(ship.shipment_id) });
        if (res.error) {
          if (missingFunction(res.error)) {
            const err = new Error('서버에 에이블리 수동 출고 완료 기능(마이그레이션 010)이 아직 적용되지 않았습니다.');
            err.code = 'MISSING_RPC';
            throw err;
          }
          const err = new Error(res.error.message || '출고를 완료하지 못했습니다');
          err.code = res.error.code;
          throw err;
        }
        await store.refresh(); emit();
        return res.data || { ok: true };
      }

      const items = data.items.filter((i) => itemBelongsToShipment(i, ship));
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const required = Number(it.required_qty || 0);
        if (Number(it.scanned_qty || 0) >= required) continue;
        const saved = await must(client.rpc('wms_set_item_qty', {
          p_tracking: ship.tracking_no, p_item_id: Number(it.id), p_qty: required
        }), 'wms_set_item_qty');
        if (saved && saved.ok === false) return saved;
      }

      const res = await must(client.rpc('wms_complete_shipment', { p_tracking: ship.tracking_no }), 'wms_complete_shipment');
      await store.refresh(); emit();
      return res;
    },

    /* 에이블리 수동 주문 '포장 대기로 넘기기 (송장 출력 완료)' (마이그레이션 011)
       DB 함수 wms_mark_ably_tracking_issued 가 한 트랜잭션으로
         awaiting_tracking = false (+ 송장번호를 적었으면 shipments·shipment_items.tracking_no)
       만 바꿔다. 재고(products.stock·inventory_balances)는 절대 건드리지 않는다.
       이후 송장번호가 비어 있어도 010 의 wms_complete_shipment(p_shipment_id) 로 수동 출고 완료할 수 있다. */
    async markAblyTrackingIssued(target, trackingNo) {
      const ship = resolveShipment(data.shipments, target);
      if (!ship) return { ok: false, error: 'unknown_shipment' };
      if (ship.shipment_id == null || ship.shipment_id === '') return { ok: false, error: 'unknown_shipment' };
      const tracking = String(trackingNo == null ? '' : trackingNo).trim();
      const args = { p_shipment_id: Number(ship.shipment_id) };
      if (tracking) args.p_tracking_no = tracking;
      const res = await client.rpc('wms_mark_ably_tracking_issued', args);
      if (res.error) {
        if (missingFunction(res.error)) {
          const err = new Error('서버에 포장 대기로 넘기기 기능(마이그레이션 011)이 아직 적용되지 않았습니다.');
          err.code = 'MISSING_RPC';
          throw err;
        }
        const err = new Error(res.error.message || '포장 대기로 넘기지 못했습니다');
        err.code = res.error.code;
        throw err;
      }
      await store.refresh(); emit();
      return res.data || { ok: true };
    },

    /* 에이블리 주문 붙여넣기 등록 (마이그레이션 009)
       DB 함수 wms_register_manual_order 가 한 트랜잭션으로
         송장 대기 행(store_id ABLY_MANUAL, source_mode MANUAL) + 품목 + 주문 연결 + 예약 +p_qty +
         products.stock 가용 미러 + stock_sync_outbox 즉시 적재까지 끝낸다.
       같은 주문번호면 duplicate_order 를 돌려주므로 두 번 눌러도 재고가 두 번 빠지지 않는다. */
    async registerManualOrder(order) {
      const o = order || {};
      const args = {
        p_store_id: String(o.store_id || 'ABLY_MANUAL'),
        p_order_no: String(o.order_no || '').trim(),
        p_sku: String(o.sku || '').trim(),
        p_qty: Number(o.qty) || 0,
        p_recipient: String(o.recipient || '').trim(),
        p_recipient_phone: String(o.recipient_phone || '').trim(),
        p_recipient_address: String(o.recipient_address || '').trim(),
        p_shipping_memo: String(o.shipping_memo || '').trim()
      };
      const res = await client.rpc('wms_register_manual_order', args);
      if (res.error) {
        if (missingFunction(res.error)) {
          const err = new Error('서버에 에이블리 주문 등록 기능(마이그레이션 009)이 아직 적용되지 않았습니다.');
          err.code = 'MISSING_RPC';
          throw err;
        }
        const err = new Error(res.error.message || '에이블리 주문을 등록하지 못했습니다');
        err.code = res.error.code;
        throw err;
      }
      await store.refresh(); emit();
      return res.data || { ok: true };
    },

    /* 반품 완료 확인: 'restock'(양품 재고 +1) / 'discard'(파손·폐기 재고 유지).
       실제 재고 계산과 채널 전파는 DB 함수 wms_resolve_return 이 한 트랜잭션으로 끝낸다. */
    async resolveReturn(id, action) {
      const act = String(action || '');
      if (act !== 'restock' && act !== 'discard') return { ok: false, error: 'bad_action' };
      const res = await must(client.rpc('wms_resolve_return', { p_id: Number(id), p_action: act }), 'wms_resolve_return');
      await store.refresh(); emit();
      if (res && res.ok === false) return res;
      return res || { ok: true };
    },

    async receive(sku, qty, note) {
      const res = await must(client.rpc('wms_receive', { p_sku: sku, p_qty: Number(qty), p_note: note || '입고' }), 'wms_receive');
      await store.refresh(); emit();
      return res;
    },

    async adjust(sku, newStock, note) {
      const res = await must(client.rpc('wms_adjust', { p_sku: sku, p_new_stock: Number(newStock), p_note: note || '재고 실사 조정' }), 'wms_adjust');
      await store.refresh(); emit();
      return res;
    },

    /* 엑셀 일괄 수정. 목표 수량(items[].qty)과 화면에서 본 기존 수량(expected)을 함께 보낸다.
       DB 함수가 한 트랜잭션으로 products.stock 과 inventory_balances.physical_qty 를 함께 맞추고
       inventory_logs 에 조정 이력을 남긴다. 그 사이 다른 기기에서 재고가 바뀐 행이 있으면
       (expected 불일치) 아무것도 바꾸지 않고 돌려준다. */
    async applyStockEdits(items, note) {
      const list = (items || [])
        .map((i) => ({ sku: String(i.sku || '').trim().toUpperCase(), qty: Number(i.qty), expected: Number(i.expected) }))
        .filter((i) => i.sku && isFinite(i.qty));
      if (!list.length) return { ok: false, error: 'empty' };
      const label = note || '엑셀 일괄 수정';

      const res = await client.rpc('wms_excel_apply_stock', {
        p_items: list, p_note: label, p_warehouse: 'WH_MAIN', p_force: true
      });
      if (!res.error) {
        await store.refresh(); emit();
        return Object.assign({ ok: true }, res.data || {});
      }
      if (!missingFunction(res.error)) {
        const err = new Error(res.error.message || '재고를 반영하지 못했습니다');
        err.code = res.error.code;
        throw err;
      }

      const out = await applyStockOneByOne(list, label);
      await store.refresh(); emit();
      return out;
    },

    async getLogs(filter) {
      const f = filter || {};
      let q = client.from('inventory_logs').select('*', { count: 'exact' });
      if (f.type) q = q.eq('type', f.type);
      if (f.from) q = q.gte('created_at', f.from + 'T00:00:00');
      if (f.to) q = q.lte('created_at', f.to + 'T23:59:59.999');
      if (f.q) {
        const term = String(f.q).replace(/[%,]/g, ' ').trim();
        if (term) q = q.or('tracking_no.ilike.%' + term + '%,recipient.ilike.%' + term + '%,sku.ilike.%' + term + '%,product_name.ilike.%' + term + '%');
      }
      const limit = f.limit || 60;
      const offset = f.offset || 0;
      q = q.order('created_at', { ascending: false }).range(offset, offset + limit - 1);
      const res = await q;
      if (res.error) {
        const err = new Error(res.error.message);
        err.code = res.error.code;
        throw err;
      }
      return { rows: res.data || [], total: res.count || (res.data || []).length };
    },

    async reset(scope) {
      const res = await must(client.rpc('wms_reset', { p_scope: scope }), 'wms_reset');
      await store.refresh(); emit();
      return res;
    },

    async importMaster(products, aliases) {
      const pMap = new Map();
      (products || []).forEach((p) => {
        if (!p || !p.sku) return;
        const row = { sku: p.sku, name: p.name || p.sku, memo: p.memo || '', updated_at: nowIso() };
        if (p.stock != null) row.stock = p.stock;
        pMap.set(p.sku, row);
      });
      const prods = Array.from(pMap.values());
      if (prods.length) await must(client.from('products').upsert(prods, { onConflict: 'sku' }), 'products.bulk');
      const aMap = new Map();
      (aliases || []).forEach((a) => {
        if (!a || !a.alias_name || !a.sku) return;
        aMap.set(a.alias_name, { alias_name: a.alias_name, sku: a.sku });
      });
      const als = Array.from(aMap.values());
      if (als.length) await must(client.from('product_aliases').upsert(als, { onConflict: 'alias_name' }), 'aliases.bulk');
      await store.refresh(); emit();
      return { products: prods.length, aliases: als.length };
    },

    /* 자동 발주·취소 봇 (마이그레이션 012).
       bot_settings 는 ntfy_topic 컬럼을 SELECT 하지 않는다(컬럼 권한 없음 + 공개 토픽이라 내려오면 안 됨).
       표·함수가 아직 없는 DB(마이그레이션 전)나 권한이 없을 때는 화면이 죽지 않게 빈 값으로 둔다. */
    async loadBot() {
      const out = { settings: null, logs: [] };
      const s = await client.from('bot_settings')
        .select('id,auto_confirm_enabled,auto_cancel_enabled,ntfy_enabled,updated_at')
        .eq('id', 1)
        .maybeSingle();
      if (!s.error) out.settings = s.data || null;
      else {
        const code = s.error.code || '';
        const msg = s.error.message || '';
        if (!(code === 'PGRST205' || code === '42P01' || code === '42501' || code === '42703'
          || /does not exist|Could not find the table|permission denied/i.test(msg))) {
          throw new Error(msg || '봇 설정을 읽지 못했습니다');
        }
      }
      const l = await client.from('bot_action_logs')
        .select('id,action_type,product_order_id,order_no,item_summary,status,message,error_code,created_at')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(60);
      if (!l.error) out.logs = l.data || [];
      else {
        const code = l.error.code || '';
        const msg = l.error.message || '';
        if (!(code === 'PGRST205' || code === '42P01' || code === '42501'
          || /does not exist|Could not find the table|permission denied/i.test(msg))) {
          throw new Error(msg || '처리 내역을 읽지 못했습니다');
        }
      }
      return out;
    },
    async setBotSettings(patch) {
      const p = patch || {};
      const args = {};
      if (p.auto_confirm_enabled !== undefined) args.p_auto_confirm = !!p.auto_confirm_enabled;
      if (p.auto_cancel_enabled !== undefined) args.p_auto_cancel = !!p.auto_cancel_enabled;
      if (p.ntfy_enabled !== undefined) args.p_ntfy = !!p.ntfy_enabled;
      const res = await client.rpc('wms_set_bot_settings', args);
      if (res.error) {
        if (missingFunction(res.error)) {
          const err = new Error('서버에 자동 발주·취소 설정 기능(마이그레이션 012)이 아직 적용되지 않았습니다.');
          err.code = 'MISSING_RPC';
          throw err;
        }
        const err = new Error(res.error.message || '설정을 저장하지 못했습니다');
        err.code = res.error.code;
        throw err;
      }
      const data = res.data || {};
      if (data.ok === false) return data;
      return {
        ok: true,
        auto_confirm_enabled: data.auto_confirm_enabled === true,
        auto_cancel_enabled: data.auto_cancel_enabled === true,
        ntfy_enabled: data.ntfy_enabled !== false,
        updated_at: data.updated_at || null
      };
    },

    /* 재고 동기화 급락 보류(BLOCKED) 목록 — 마이그레이션 024 (wms_sync_get_blocked).
       함수가 아직 없는 DB(마이그레이션 전)나 권한이 없으면 빈 목록으로 둔다(화면이 죽지 않게). */
    async loadBlockedSync() {
      const res = await client.rpc('wms_sync_get_blocked');
      if (res.error) {
        if (missingFunction(res.error)) return { ok: true, items: [], unavailable: true };
        const code = res.error.code || '';
        const msg = res.error.message || '';
        if (code === '42501' || /permission denied/i.test(msg)) return { ok: true, items: [], unavailable: true };
        throw new Error(msg || '재고 동기화 보류 목록을 읽지 못했습니다');
      }
      const data = res.data || {};
      if (data.ok === false) return { ok: false, items: [], error: data.error || '' };
      return { ok: true, items: Array.isArray(data.items) ? data.items : [], unavailable: false };
    },

    /* 보류 승인 [확인 후 그대로 반영] → wms_sync_approve_blocked(p_listing_ids).
       관리자·재고 조정 권한만 실행할 수 있다(DB 함수가 확인). */
    async approveBlocked(listingIds) {
      const ids = (listingIds || []).map((n) => Number(n)).filter((n) => n > 0);
      if (!ids.length) return { ok: false, error: 'empty' };
      const res = await client.rpc('wms_sync_approve_blocked', { p_listing_ids: ids });
      if (res.error) {
        if (missingFunction(res.error)) {
          const err = new Error('서버에 재고 동기화 보류 승인 기능(마이그레이션 024)이 아직 적용되지 않았습니다.');
          err.code = 'MISSING_RPC';
          throw err;
        }
        const err = new Error(res.error.message || '보류를 승인하지 못했습니다');
        err.code = res.error.code;
        throw err;
      }
      return res.data || { ok: true };
    },

    async backup() {
      return { products: data.products.slice(), aliases: data.aliases.slice() };
    },

    dispose() {
      store._rtDisposed = true;
      clearRealtimeTimer();
      if (store._channel) { try { client.removeChannel(store._channel); } catch (e) {} }
      store._channel = null;
    }
  };

  return store;
}
