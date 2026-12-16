-- analo 006 : products.stock = 가용 재고(GREATEST(0, physical_qty - reserved_qty)) 미러링
--
-- 왜
--   지금까지 products.stock 은 실물 재고(inventory_balances.physical_qty)를 미러링했다.
--   그래서 주문이 결제되어 예약(reserved_qty)이 잡혀도 WMS 화면의 '총 재고 · 현재고 · 재고 엑셀'
--   숫자는 바코드 출고를 누를 때까지 줄지 않았다.
--   이제 products.stock 은 항상 가용 재고 = GREATEST(0, physical_qty - reserved_qty) 를 미러링한다.
--
--   · 새 주문(예약 +1)                    → products.stock 즉시 −1
--   · 출고 완료(physical −1, reserved −1) → 가용은 그대로 → products.stock 도 그대로(이중 차감 없음)
--     (예약 없이 송장만으로 출고 완료하면 physical 만 −1 → products.stock −1)
--   · 발송 전 취소(예약 −1)               → products.stock +1
--   · 반품 완료 대기                      → 변화 없음(붙들어 둔 예약 유지)
--   · 반품 양품 / 파손·폐기               → 양품 +1 / 폐기 유지
--   · 입고 · 조정 · 엑셀 반영             → 화면에서 보는 숫자(가용)를 목표로 받는다
--       입고 qty → physical + qty → 가용 + qty
--       조정 N   → physical = N + reserved_qty, stock = N
--       엑셀 N   → physical = N + reserved_qty, stock = N
--     (화면의 현재고 60 을 그대로 엑셀에 올려도 예약이 있다고 59 로 줄지 않는다)
--
-- 하는 일
--   1) 잔고(reserved/physical)를 바꾸는 함수 전부에서 products.stock 을 가용으로 다시 계산
--        wms_sync_apply_order_event · wms_sync_complete_shipment · wms_sync_adjust_physical
--        wms_complete_shipment · wms_receive · wms_adjust · wms_excel_apply_stock · wms_resolve_return
--   2) wms_excel_apply_stock: 엑셀 수량 N 은 가용 목표 → physical_qty = N + reserved_qty, stock = N
--      (이제 '예약보다 작은 수량'은 거부하지 않는다: 예약은 보존하고 실물만 N + 예약으로 둔다)
--   3) wms_adjust: 같은 규칙(목표는 가용). 예약+불량보다 작으면 거부하던 BELOW_RESERVED 는 더 이상 필요 없다
--   4) 기존 데이터 일괄 동기화: products.stock = GREATEST(0, physical_qty - reserved_qty)
--   5) 과도기용 미러 트리거 fn_products_stock_mirror 도 새 정의(가용)에 맞춘다(운영에는 꺼져 있음)
--
-- 잠금 순서: inventory_balances 행 → products 행 (apply_order_event 와 같은 순서로 교착을 줄인다)
-- 여러 번 실행해도 안전하다(create or replace, 조건부 update). 데이터를 지우지 않는다.
--
-- 적용 후 확인
--   select sum(stock) from public.products;                           -- 612 (physical 617 - reserved 5)
--   select count(*) from public.products p join public.inventory_balances b using (sku)
--    where b.warehouse_id = 'WH_MAIN' and p.stock <> greatest(0, b.physical_qty - b.reserved_qty);  -- 0

begin;

-- ---------------------------------------------------------------- 1. 주문 이벤트 반영 (예약 ± → stock 즉시 ±)
create or replace function public.wms_sync_apply_order_event(
  p_store_id text,
  p_order_id text,
  p_order_item_id text,
  p_sku text,
  p_ordered_qty integer,
  p_target_reserved integer,
  p_status text,
  p_event_key text,
  p_event_at timestamptz,
  p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_warehouse text;
  v_bal public.inventory_balances%rowtype;
  v_row public.processed_orders%rowtype;
  v_delta integer;
  v_target integer;
  v_applied integer;
  v_new_reserved integer;
  v_available integer;
  v_oversell boolean;
  v_inserted integer;
  v_enqueued jsonb := '[]'::jsonb;
  v_platform text;
begin
  if coalesce(p_sku, '') = '' then
    return jsonb_build_object('ok', false, 'duplicate', false, 'changed', false, 'message', 'sku 없음');
  end if;

  select a.warehouse_id, a.platform into v_warehouse, v_platform
    from public.channel_accounts a
   where a.store_id = p_store_id;
  if v_warehouse is null then
    v_warehouse := 'WH_MAIN';
  end if;

  -- (1) 원시 이벤트 기록. 같은 키가 이미 있으면 아무 것도 하지 않는다.
  insert into public.channel_order_events (store_id, order_id, order_item_id, event_type, event_key, payload, event_at)
  values (p_store_id, coalesce(p_order_id, ''), coalesce(p_order_item_id, ''), coalesce(p_status, ''),
          p_event_key, coalesce(p_payload, '{}'::jsonb), coalesce(p_event_at, now()))
  on conflict (store_id, event_key) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return jsonb_build_object('ok', true, 'duplicate', true, 'changed', false, 'delta', 0,
                              'message', 'duplicate event_key');
  end if;

  -- (2) 잔고 행 확보 후 잠금 (같은 SKU 동시 차감의 유일한 방어선)
  insert into public.inventory_balances (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
  select v_warehouse, p_sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
    from public.products p
   where p.sku = p_sku
  on conflict (warehouse_id, sku) do nothing;

  select * into v_bal
    from public.inventory_balances b
   where b.warehouse_id = v_warehouse and b.sku = p_sku
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'duplicate', false, 'changed', false,
                              'message', 'unknown sku ' || coalesce(p_sku, ''));
  end if;

  -- (3) 주문 품목 원장(없으면 생성) 후 잠금
  insert into public.processed_orders
      (store_id, order_id, order_item_id, sku, ordered_qty, reserved_qty, status, last_event_key, last_event_at)
  values (p_store_id, p_order_id, p_order_item_id, p_sku,
          greatest(0, coalesce(p_ordered_qty, 0)), 0, coalesce(p_status, ''),
          p_event_key, coalesce(p_event_at, now()))
  on conflict (store_id, order_id, order_item_id) do nothing;

  select * into v_row
    from public.processed_orders po
   where po.store_id = p_store_id and po.order_id = p_order_id and po.order_item_id = p_order_item_id
     for update;

  v_delta := greatest(0, coalesce(p_target_reserved, 0)) - v_row.reserved_qty;

  if v_delta = 0 then
    update public.processed_orders
       set status = coalesce(p_status, status),
           ordered_qty = greatest(ordered_qty, greatest(0, coalesce(p_ordered_qty, 0))),
           last_event_key = p_event_key,
           last_event_at = coalesce(p_event_at, now()),
           updated_at = now()
     where store_id = p_store_id and order_id = p_order_id and order_item_id = p_order_item_id;

    return jsonb_build_object(
      'ok', true, 'duplicate', false, 'changed', false, 'delta', 0,
      'reserved_qty', v_bal.reserved_qty,
      'available_qty', v_bal.physical_qty - v_bal.reserved_qty - v_bal.damaged_qty,
      'oversell', false, 'message', 'already at target');
  end if;

  -- 목표 예약은 주문 원장에 확정하고, 잔고는 '의도한 변화량'만큼만 움직인다.
  -- (출고 확정이 이미 실물과 예약을 줄여 둔 뒤에 취소/반품이 와도 재고가 되살아나지 않는다)
  v_target := greatest(0, coalesce(p_target_reserved, 0));
  v_new_reserved := greatest(0, v_bal.reserved_qty + v_delta);
  v_applied := v_new_reserved - v_bal.reserved_qty;

  if v_applied <> 0 then
    update public.inventory_balances
       set reserved_qty = v_new_reserved,
           version = version + 1,
           updated_at = now()
     where warehouse_id = v_warehouse and sku = p_sku
    returning * into v_bal;

    -- [006] products.stock = 가용 재고(실물 - 예약). 예약이 늘면 즉시 줄고, 풀리면 즉시 늘어난다.
    update public.products
       set stock = greatest(0, v_bal.physical_qty - v_bal.reserved_qty),
           updated_at = now()
     where sku = p_sku;
  end if;

  v_available := v_bal.physical_qty - v_bal.reserved_qty - v_bal.damaged_qty;
  v_oversell := v_available < 0;

  update public.processed_orders
     set reserved_qty = v_target,
         ordered_qty = greatest(ordered_qty, greatest(0, coalesce(p_ordered_qty, 0))),
         status = coalesce(p_status, status),
         last_event_key = p_event_key,
         last_event_at = coalesce(p_event_at, now()),
         oversell = processed_orders.oversell or v_oversell,
         updated_at = now()
   where store_id = p_store_id and order_id = p_order_id and order_item_id = p_order_item_id;

  if v_applied = 0 then
    return jsonb_build_object(
      'ok', true, 'duplicate', false, 'changed', false, 'delta', 0,
      'reserved_qty', v_bal.reserved_qty,
      'available_qty', v_available,
      'oversell', v_oversell,
      'message', 'balance unchanged');
  end if;

  insert into public.sync_logs
      (direction, action, status, platform, store_id, sku, order_id, order_item_id,
       qty_before, qty_after, delta, message)
  values ('INTERNAL',
          case when v_applied > 0 then 'RESERVE' else 'RELEASE' end,
          case when v_oversell then 'OVERSELL' else 'OK' end,
          v_platform, p_store_id, p_sku, p_order_id, p_order_item_id,
          v_bal.reserved_qty - v_applied, v_bal.reserved_qty, v_applied, p_status);

  select coalesce(jsonb_agg(jsonb_build_array(e.listing_id, e.target_qty)), '[]'::jsonb)
    into v_enqueued
    from public.wms_sync_enqueue_targets(p_sku, 'ORDER_EVENT') e;

  return jsonb_build_object(
    'ok', true, 'duplicate', false, 'changed', true,
    'delta', v_applied,
    'reserved_qty', v_bal.reserved_qty,
    'available_qty', v_available,
    'oversell', v_oversell,
    'enqueued', v_enqueued);
end;
$$;

-- ---------------------------------------------------------------- 2. 출고 확정 반영 (001)
-- 실물 -qty, 예약 -min(예약, qty) → 가용은 그대로(예약이 없으면 가용도 -qty).
create or replace function public.wms_sync_complete_shipment(p_tracking text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ship public.shipments%rowtype;
  v_warehouse text := 'WH_MAIN';
  v_bal public.inventory_balances%rowtype;
  r record;
  v_new_physical integer;
  v_new_reserved integer;
  v_released integer;
  v_total integer := 0;
begin
  select * into v_ship from public.shipments s where s.tracking_no = p_tracking for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_tracking');
  end if;
  if v_ship.status = 'completed' then
    return jsonb_build_object('ok', false, 'error', 'already_completed');
  end if;

  for r in
    select i.sku,
           sum(greatest(0, least(coalesce(i.scanned_qty, 0), coalesce(i.required_qty, 0))))::integer as qty
      from public.shipment_items i
     where i.tracking_no = p_tracking and i.sku is not null
     group by i.sku
     order by i.sku
  loop
    continue when r.qty is null or r.qty = 0;

    insert into public.inventory_balances (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
    select v_warehouse, p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
      from public.products p where p.sku = r.sku
    on conflict (warehouse_id, sku) do nothing;

    select * into v_bal
      from public.inventory_balances b
     where b.warehouse_id = v_warehouse and b.sku = r.sku
       for update;
    if not found then
      continue;
    end if;

    v_new_physical := greatest(0, v_bal.physical_qty - r.qty);
    v_released := least(v_bal.reserved_qty, r.qty);
    v_new_reserved := greatest(0, v_bal.reserved_qty - v_released);

    update public.inventory_balances
       set physical_qty = v_new_physical,
           reserved_qty = v_new_reserved,
           version = version + 1,
           updated_at = now()
     where warehouse_id = v_warehouse and sku = r.sku
    returning * into v_bal;

    -- [006] 프론트(products.stock) 미러링: 가용 재고(실물 - 예약)를 쓴다.
    --        예약이 있던 주문의 출고면 실물·예약이 같이 빠져 가용은 그대로 → stock 도 그대로(이중 차감 없음).
    update public.products
       set stock = greatest(0, v_bal.physical_qty - v_bal.reserved_qty), updated_at = now()
     where sku = r.sku;

    insert into public.inventory_logs
        (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
    select 'OUT', p_tracking, v_ship.recipient, r.sku, p.name, -r.qty,
           greatest(0, v_bal.physical_qty - v_bal.reserved_qty),
           '출고 검수 완료(스캔 수량 기준)'
      from public.products p where p.sku = r.sku;

    perform public.wms_sync_enqueue_targets(r.sku, 'SHIPMENT_COMPLETED');
    v_total := v_total + r.qty;
  end loop;

  update public.shipments
     set status = 'completed', completed_at = now()
   where tracking_no = p_tracking;

  return jsonb_build_object('ok', true, 'tracking_no', p_tracking, 'shipped_qty', v_total);
end;
$$;

-- ---------------------------------------------------------------- 3. 실물 재고 조정 (001, 관리자·동기화용 실물 목표)
create or replace function public.wms_sync_adjust_physical(
  p_sku text,
  p_new_physical integer,
  p_expected_version bigint default null,
  p_note text default '재고 실사 조정',
  p_force boolean default false,
  p_warehouse text default 'WH_MAIN'
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_bal public.inventory_balances%rowtype;
  v_delta integer;
  v_needs_confirm boolean;
begin
  insert into public.inventory_balances (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
  select p_warehouse, p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
    from public.products p where p.sku = p_sku
  on conflict (warehouse_id, sku) do nothing;

  select * into v_bal
    from public.inventory_balances b
   where b.warehouse_id = p_warehouse and b.sku = p_sku
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku');
  end if;

  if p_expected_version is not null and p_expected_version <> v_bal.version then
    return jsonb_build_object('ok', false, 'error', 'CONFLICT', 'version', v_bal.version,
                              'physical_qty', v_bal.physical_qty);
  end if;

  v_delta := coalesce(p_new_physical, 0) - v_bal.physical_qty;
  if v_delta = 0 then
    return jsonb_build_object('ok', true, 'unchanged', true, 'physical_qty', v_bal.physical_qty,
                              'version', v_bal.version);
  end if;

  -- 예약 + 불량보다 적게 만들면 미출고 포장분을 없애는 사고가 된다.
  if coalesce(p_new_physical, 0) < (v_bal.reserved_qty + v_bal.damaged_qty) and not coalesce(p_force, false) then
    return jsonb_build_object('ok', false, 'error', 'BELOW_RESERVED',
                              'reserved_qty', v_bal.reserved_qty,
                              'damaged_qty', v_bal.damaged_qty);
  end if;

  -- 급변(|delta| >= 20 또는 5 이상에서 0)은 2차 확인 + 알림 대상
  v_needs_confirm := abs(v_delta) >= 20 or (v_bal.physical_qty >= 5 and coalesce(p_new_physical, 0) = 0);
  if v_needs_confirm and not coalesce(p_force, false) then
    return jsonb_build_object('ok', false, 'error', 'NEEDS_CONFIRMATION', 'delta', v_delta,
                              'physical_qty', v_bal.physical_qty);
  end if;

  update public.inventory_balances
     set physical_qty = greatest(0, coalesce(p_new_physical, 0)),
         version = version + 1,
         updated_at = now()
   where warehouse_id = p_warehouse and sku = p_sku
  returning * into v_bal;

  -- [006] products.stock = 가용 재고(실물 - 예약)
  update public.products
     set stock = greatest(0, v_bal.physical_qty - v_bal.reserved_qty), updated_at = now()
   where sku = p_sku;

  insert into public.inventory_logs
      (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
  select 'ADJUST', '', '', p_sku, p.name, v_delta,
         greatest(0, v_bal.physical_qty - v_bal.reserved_qty),
         coalesce(nullif(p_note, ''), '재고 실사 조정')
    from public.products p where p.sku = p_sku;

  insert into public.sync_logs
      (direction, action, status, sku, qty_before, qty_after, delta, message)
  values ('INTERNAL', 'ADJUST_PHYSICAL',
          case when v_needs_confirm then 'WARN' else 'OK' end,
          p_sku, v_bal.physical_qty - v_delta, v_bal.physical_qty, v_delta, p_note);

  perform public.wms_sync_enqueue_targets(p_sku, 'ADJUST');

  return jsonb_build_object('ok', true, 'physical_qty', v_bal.physical_qty,
                            'delta', v_delta, 'version', v_bal.version,
                            'stock', greatest(0, v_bal.physical_qty - v_bal.reserved_qty),
                            'available_qty', v_bal.physical_qty - v_bal.reserved_qty - v_bal.damaged_qty);
end;
$$;

-- ---------------------------------------------------------------- 4. 출고 확정 (analo-wms 화면 RPC, 004 후속)
-- 잔고 행을 먼저 잠그고 → 실물·예약을 함께 줄이고 → products.stock 을 가용으로 맞춘다.
create or replace function public.wms_complete_shipment(p_tracking text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ship public.shipments%rowtype;
  r record;
  v_stock integer;
  v_has_bal boolean := to_regclass('public.inventory_balances') is not null;
  v_has_enqueue boolean := to_regprocedure('public.wms_sync_enqueue_targets(text, text)') is not null;
  v_phys integer;
  v_res integer;
  v_new_phys integer;
  v_new_res integer;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_outbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
    end if;
  end if;

  select * into v_ship from public.shipments s where s.tracking_no = p_tracking for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_tracking');
  end if;
  if v_ship.status = 'completed' then
    return jsonb_build_object('ok', false, 'error', 'already_completed');
  end if;

  for r in
    select i.sku,
           sum(i.required_qty)::integer as qty,
           coalesce(min(p.name), min(i.clean_item_name)) as product_name
      from public.shipment_items i
      left join public.products p on p.sku = i.sku
     where i.tracking_no = p_tracking and i.sku is not null
     group by i.sku
  loop
    if v_has_bal then
      insert into public.inventory_balances
        (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
      select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
        from public.products p
       where p.sku = r.sku
      on conflict (warehouse_id, sku) do nothing;

      select b.physical_qty, b.reserved_qty into v_phys, v_res
        from public.inventory_balances b
       where b.warehouse_id = 'WH_MAIN' and b.sku = r.sku
         for update;
      if not found then
        continue;
      end if;

      -- 실물 -qty, 예약 -min(예약, qty) → 가용은 그대로
      -- (예약 없이 수동·엑셀 송장만 출고 완료하면 예약이 0 이라 가용도 -qty)
      v_new_phys := greatest(0, v_phys - r.qty);
      v_new_res := greatest(0, v_res - least(v_res, r.qty));
      v_stock := greatest(0, v_new_phys - v_new_res);

      update public.inventory_balances
         set physical_qty = v_new_phys,
             reserved_qty = v_new_res,
             version = version + 1,
             updated_at = now()
       where warehouse_id = 'WH_MAIN' and sku = r.sku;

      -- [006] products.stock = 가용 재고(실물 - 예약)
      update public.products
         set stock = v_stock,
             updated_at = now()
       where sku = r.sku;
    else
      -- inventory_balances 가 없는 순수 schema.sql DB 호환
      update public.products
         set stock = greatest(0, stock - r.qty),
             updated_at = now()
       where sku = r.sku
      returning stock into v_stock;
      if not found then
        continue;
      end if;
    end if;

    insert into public.inventory_logs
      (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
    values
      ('OUT', p_tracking, v_ship.recipient, r.sku, r.product_name, -r.qty, v_stock, '출고 검수 완료');

    if v_has_enqueue then
      perform public.wms_sync_enqueue_targets(r.sku, 'SHIPMENT_COMPLETED');
    end if;
  end loop;

  update public.shipments
     set status = 'completed', completed_at = now()
   where tracking_no = p_tracking;

  return jsonb_build_object('ok', true, 'tracking_no', p_tracking);
end;
$$;

-- ---------------------------------------------------------------- 5. 입고 (analo-wms 화면 RPC, 004 후속)
-- 실물 +qty → 가용(products.stock)도 +qty. 예약은 건드리지 않는다.
create or replace function public.wms_receive(p_sku text, p_qty integer, p_note text default '입고')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_stock integer;
  v_name text;
  v_has_bal boolean := to_regclass('public.inventory_balances') is not null;
  v_has_enqueue boolean := to_regprocedure('public.wms_sync_enqueue_targets(text, text)') is not null;
  v_phys integer;
  v_res integer;
  v_new_phys integer;
  v_delta integer;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_inbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_inbound');
    end if;
  end if;

  if coalesce(p_qty, 0) = 0 then
    return jsonb_build_object('ok', false, 'error', 'zero_qty');
  end if;

  if v_has_bal then
    insert into public.inventory_balances
      (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
    select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
      from public.products p
     where p.sku = p_sku
    on conflict (warehouse_id, sku) do nothing;

    select b.physical_qty, b.reserved_qty into v_phys, v_res
      from public.inventory_balances b
     where b.warehouse_id = 'WH_MAIN' and b.sku = p_sku
       for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku');
    end if;

    select p.name into v_name
      from public.products p
     where p.sku = p_sku
       for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku');
    end if;

    v_new_phys := greatest(0, v_phys + p_qty);
    v_delta := v_new_phys - v_phys;
    v_stock := greatest(0, v_new_phys - v_res);

    update public.inventory_balances
       set physical_qty = v_new_phys,
           version = version + 1,
           updated_at = now()
     where warehouse_id = 'WH_MAIN' and sku = p_sku;

    -- [006] products.stock = 가용 재고(실물 - 예약)
    update public.products
       set stock = v_stock,
           updated_at = now()
     where sku = p_sku;
  else
    update public.products
       set stock = stock + p_qty, updated_at = now()
     where sku = p_sku
    returning stock, name into v_stock, v_name;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku');
    end if;
    v_delta := p_qty;
  end if;

  insert into public.inventory_logs
    (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
  values
    ('IN', '', '', p_sku, v_name, v_delta, v_stock, coalesce(nullif(p_note, ''), '입고'));

  if v_has_enqueue then
    perform public.wms_sync_enqueue_targets(p_sku, 'RECEIVE');
  end if;

  return jsonb_build_object('ok', true, 'stock', v_stock, 'product_name', v_name);
end;
$$;

-- ---------------------------------------------------------------- 6. 재고 실사 조정 (analo-wms 화면 RPC, 004 후속)
-- 화면에서 보는 값(products.stock)은 가용 재고다. 목표 N 은 가용 N →
-- physical_qty = N + reserved_qty, products.stock = N.
-- (예약이 있어도 예약은 그대로 보존되므로 '예약보다 작게' 거부할 필요가 없다)
create or replace function public.wms_adjust(p_sku text, p_new_stock integer, p_note text default '재고 실사 조정')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cur integer;
  v_name text;
  v_diff integer;
  v_new integer;
  v_res integer;
  v_phys integer;
  v_has_bal boolean := to_regclass('public.inventory_balances') is not null;
  v_has_enqueue boolean := to_regprocedure('public.wms_sync_enqueue_targets(text, text)') is not null;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_adjust_stock') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock');
    end if;
  end if;

  if v_has_bal then
    insert into public.inventory_balances
      (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
    select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
      from public.products p
     where p.sku = p_sku
    on conflict (warehouse_id, sku) do nothing;

    select b.physical_qty, b.reserved_qty into v_phys, v_res
      from public.inventory_balances b
     where b.warehouse_id = 'WH_MAIN' and b.sku = p_sku
       for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku');
    end if;

    select p.stock, p.name into v_cur, v_name
      from public.products p
     where p.sku = p_sku
       for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku');
    end if;

    -- 지금 보이는 재고 = 가용 재고(실물 - 예약)
    v_cur := greatest(0, v_phys - v_res);
  else
    select stock, name into v_cur, v_name from public.products where sku = p_sku for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku');
    end if;
  end if;

  v_new := greatest(0, coalesce(p_new_stock, 0));
  v_diff := v_new - coalesce(v_cur, 0);
  if v_diff = 0 then
    -- 표가 미세하게 어긋나 있으면 이 기회에 맞춘다
    update public.products
       set stock = v_cur, updated_at = now()
     where sku = p_sku and stock is distinct from v_cur;
    return jsonb_build_object('ok', true, 'stock', v_cur, 'unchanged', true);
  end if;

  if v_has_bal then
    -- [006] 목표는 가용 재고 → 실물 = 목표 + 예약
    update public.inventory_balances
       set physical_qty = v_new + v_res,
           version = version + 1,
           updated_at = now()
     where warehouse_id = 'WH_MAIN' and sku = p_sku;
  end if;

  update public.products set stock = v_new, updated_at = now() where sku = p_sku;

  insert into public.inventory_logs
    (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
  values
    ('ADJUST', '', '', p_sku, v_name, v_diff, v_new, coalesce(nullif(p_note, ''), '재고 실사 조정'));

  if v_has_enqueue then
    perform public.wms_sync_enqueue_targets(p_sku, 'ADJUST');
  end if;

  return jsonb_build_object('ok', true, 'stock', v_new, 'changed', v_diff);
end;
$$;

-- ---------------------------------------------------------------- 7. 엑셀 일괄 수정 (003 후속)
-- 엑셀의 수량 N 은 '가용 재고' 목표다 → physical_qty = N + reserved_qty, products.stock = N.
-- 예약은 그대로 두므로 '예약보다 작은 수량'을 거부하지 않는다(예약을 지우지 않는다).
create or replace function public.wms_excel_apply_stock(
  p_items     jsonb,          -- [{"sku":"IP-6S-64-SV","qty":36,"expected":36}, ...]
  p_note      text    default '엑셀 일괄 수정',
  p_warehouse text    default 'WH_MAIN',
  p_force     boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_has_bal      boolean;
  v_has_sync     boolean;
  v_has_enqueue  boolean;
  r              record;
  v_sku          text;
  v_qty          integer;
  v_exp          integer;
  v_old          integer;
  v_name         text;
  v_res          integer;
  v_dmg          integer;
  v_delta        integer;
  v_sum_before   bigint := 0;
  v_sum_after    bigint := 0;
  v_changed      integer := 0;
  v_unchanged    integer := 0;
  v_bad          jsonb := '[]'::jsonb;
  v_conflict     jsonb := '[]'::jsonb;
  v_confirm      jsonb := '[]'::jsonb;
  v_plan         jsonb := '[]'::jsonb;
  v_done         jsonb := '[]'::jsonb;
  v_item         jsonb;
begin
  -- 권한: 재고 수정 권한이 없으면 아무것도 하지 않는다.
  -- (RBAC 마이그레이션(002) 전의 DB 에서도 함수가 살아 있도록 존재 여부를 먼저 본다)
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_adjust_stock') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock');
    end if;
  end if;

  v_has_bal := to_regclass('public.inventory_balances') is not null;
  v_has_sync := to_regclass('public.sync_logs') is not null;
  v_has_enqueue := to_regprocedure('public.wms_sync_enqueue_targets(text, text)') is not null;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return jsonb_build_object('ok', false, 'error', 'empty');
  end if;
  if jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('ok', false, 'error', 'empty');
  end if;

  -- ------------------------------------------------ 1단계: 검증과 행 잠금
  -- SKU 순서로 잠그고, 잔고 행 → products 행 순서(다른 함수와 같은 순서)로 잠가 교착을 줄인다.
  for r in
    select t.value as item
      from jsonb_array_elements(p_items) with ordinality as t(value, ord)
     order by upper(btrim(coalesce(t.value->>'sku', ''))), t.ord
  loop
    v_sku := upper(btrim(coalesce(r.item->>'sku', '')));
    v_exp := null;
    v_qty := null;

    if v_sku = '' then
      v_bad := v_bad || jsonb_build_object('sku', '', 'reason', 'sku_missing');
      continue;
    end if;

    if (r.item->>'qty') is null
       or btrim(r.item->>'qty') !~ '^[0-9]{1,6}$' then
      v_bad := v_bad || jsonb_build_object('sku', v_sku, 'reason', 'bad_qty',
                                           'value', coalesce(r.item->>'qty', ''));
      continue;
    end if;
    v_qty := (r.item->>'qty')::integer;

    if (r.item->>'expected') is not null
       and btrim(r.item->>'expected') ~ '^[0-9]{1,6}$' then
      v_exp := (r.item->>'expected')::integer;
    end if;

    v_res := 0;
    v_dmg := 0;
    if v_has_bal then
      insert into public.inventory_balances
        (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
      select p_warehouse, p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
        from public.products p
       where p.sku = v_sku
      on conflict (warehouse_id, sku) do nothing;

      select b.reserved_qty, b.damaged_qty into v_res, v_dmg
        from public.inventory_balances b
       where b.warehouse_id = p_warehouse and b.sku = v_sku
         for update;
      if not found then
        v_res := 0;
        v_dmg := 0;
      end if;
    end if;

    select p.stock, p.name into v_old, v_name
      from public.products p
     where p.sku = v_sku
       for update;
    if not found then
      v_bad := v_bad || jsonb_build_object('sku', v_sku, 'reason', 'unknown_sku');
      continue;
    end if;

    if v_exp is not null and v_exp <> coalesce(v_old, 0) then
      v_conflict := v_conflict || jsonb_build_object('sku', v_sku, 'expected', v_exp, 'current', v_old);
      continue;
    end if;

    v_delta := v_qty - coalesce(v_old, 0);
    if v_delta <> 0 and (abs(v_delta) >= 20 or (coalesce(v_old, 0) >= 5 and v_qty = 0)) then
      v_confirm := v_confirm || jsonb_build_object('sku', v_sku, 'before', coalesce(v_old, 0),
                                                   'after', v_qty, 'delta', v_delta);
    end if;

    v_sum_before := v_sum_before + coalesce(v_old, 0);
    v_sum_after := v_sum_after + v_qty;
    v_plan := v_plan || jsonb_build_object('sku', v_sku, 'name', v_name,
                                           'before', coalesce(v_old, 0), 'after', v_qty,
                                           'delta', v_delta);
  end loop;

  -- 하나라도 문제가 있으면 전부 취소하고 무엇이 문제인지 돌려준다.
  if jsonb_array_length(v_bad) > 0
     or jsonb_array_length(v_conflict) > 0 then
    return jsonb_build_object(
      'ok', false, 'error', 'invalid',
      'bad', v_bad, 'conflict', v_conflict,
      'planned', jsonb_array_length(v_plan)
    );
  end if;

  if jsonb_array_length(v_confirm) > 0 and not coalesce(p_force, false) then
    return jsonb_build_object(
      'ok', false, 'error', 'NEEDS_CONFIRMATION',
      'needs', v_confirm, 'count', jsonb_array_length(v_confirm)
    );
  end if;

  -- ------------------------------------------------ 2단계: 반영
  for v_item in select value from jsonb_array_elements(v_plan) loop
    v_sku := v_item->>'sku';
    v_qty := (v_item->>'after')::integer;
    v_delta := (v_item->>'delta')::integer;

    if v_delta = 0 then
      v_unchanged := v_unchanged + 1;
      continue;
    end if;

    if v_has_bal then
      -- [006] 엑셀 수량 N 은 가용 재고 목표 → 실물 = N + 예약(예약은 그대로 보존)
      update public.inventory_balances
         set physical_qty = v_qty + reserved_qty,
             version = version + 1,
             updated_at = now()
       where warehouse_id = p_warehouse and sku = v_sku;
    end if;

    update public.products
       set stock = v_qty,
           updated_at = now()
     where sku = v_sku;

    insert into public.inventory_logs
        (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
    values
        ('ADJUST', '', '', v_sku, v_item->>'name', v_delta, v_qty,
         coalesce(nullif(btrim(p_note), ''), '엑셀 일괄 수정'));

    if v_has_sync then
      insert into public.sync_logs
          (direction, action, status, sku, qty_before, qty_after, delta, message)
      values
          ('INTERNAL', 'ADJUST_EXCEL', 'OK', v_sku,
           (v_item->>'before')::integer, v_qty, v_delta,
           coalesce(nullif(btrim(p_note), ''), '엑셀 일괄 수정'));
    end if;

    -- 실사 검증(is_audited) 전 SKU 는 여기서 채널로 나가지 않는다(함수 안에서 걸러진다).
    if v_has_enqueue then
      perform public.wms_sync_enqueue_targets(v_sku, 'ADJUST_EXCEL');
    end if;

    v_changed := v_changed + 1;
    v_done := v_done || jsonb_build_object('sku', v_sku,
                                           'before', (v_item->>'before')::integer,
                                           'after', v_qty, 'delta', v_delta);
  end loop;

  return jsonb_build_object(
    'ok', true,
    'changed', v_changed,
    'unchanged', v_unchanged,
    'total_before', v_sum_before,
    'total_after', v_sum_after,
    'total_delta', v_sum_after - v_sum_before,
    'items', v_done
  );
end;
$$;

-- ---------------------------------------------------------------- 8. 반품 완료 처리 (005 후속)
create or replace function public.wms_resolve_return(
  p_id bigint,
  p_action text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.return_review_queue%rowtype;
  v_action text;
  v_bal public.inventory_balances%rowtype;
  v_phys integer;
  v_res integer;
  v_phys_delta integer;
  v_res_delta integer;
  v_stock integer;
  v_name text;
  v_email text;
  v_pushed integer := 0;
begin
  -- 실행 권한: 활성 계정이면서 출고/입고/재고조정 중 하나, 또는 관리자
  if to_regprocedure('public.wms_is_active_user()') is not null then
    if not public.wms_is_active_user() then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'active_user');
    end if;
    if to_regprocedure('public.wms_has_permission(text)') is not null then
      if not (public.wms_has_permission('is_admin')
              or public.wms_has_permission('can_outbound')
              or public.wms_has_permission('can_inbound')
              or public.wms_has_permission('can_adjust_stock')) then
        return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
      end if;
    end if;
  end if;

  v_action := lower(coalesce(p_action, ''));
  if v_action not in ('restock', 'discard') then
    return jsonb_build_object('ok', false, 'error', 'bad_action');
  end if;

  select * into v_row
    from public.return_review_queue q
   where q.id = p_id
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_id');
  end if;
  if v_row.status <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'already_resolved',
                              'status', v_row.status,
                              'resolved_at', v_row.resolved_at);
  end if;

  insert into public.inventory_balances (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
  select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
    from public.products p
   where p.sku = v_row.sku
  on conflict (warehouse_id, sku) do nothing;

  select * into v_bal
    from public.inventory_balances b
   where b.warehouse_id = 'WH_MAIN' and b.sku = v_row.sku
     for update;

  if v_action = 'restock' then
    v_phys_delta := greatest(0, v_row.shipped_recorded_qty);
    v_res_delta := -greatest(0, v_row.auto_released_qty);
  else
    v_phys_delta := greatest(0, v_row.shipped_recorded_qty) - greatest(0, v_row.qty);
    v_res_delta := -greatest(0, v_row.auto_released_qty);
  end if;

  v_phys := greatest(0, v_bal.physical_qty + v_phys_delta);
  v_res := greatest(0, v_bal.reserved_qty + v_res_delta);
  if v_phys < v_res + v_bal.damaged_qty then
    -- 예약/불량보다 적어지는 결과는 만들지 않는다(미출고 포장분을 지우는 사고 방지)
    return jsonb_build_object('ok', false, 'error', 'BELOW_RESERVED',
                              'reserved_qty', v_res, 'damaged_qty', v_bal.damaged_qty,
                              'physical_qty', v_phys);
  end if;

  update public.inventory_balances
     set physical_qty = v_phys,
         reserved_qty = v_res,
         version = version + 1,
         updated_at = now()
   where warehouse_id = 'WH_MAIN' and sku = v_row.sku
  returning * into v_bal;

  -- [006] products.stock = 가용 재고(실물 - 예약)
  update public.products
     set stock = greatest(0, v_bal.physical_qty - v_bal.reserved_qty), updated_at = now()
   where sku = v_row.sku
  returning stock, name into v_stock, v_name;

  -- 이력: 실물이 실제로 움직였을 때만 입출고 내역에 남긴다.
  if v_phys_delta > 0 then
    insert into public.inventory_logs
        (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
    values ('IN', '', v_row.buyer_name, v_row.sku, coalesce(v_name, v_row.product_name),
            v_phys_delta, v_stock,
            format('반품 양품 재입고 (%s %s)', v_row.order_id, v_row.order_item_id));
  elsif v_phys_delta < 0 then
    insert into public.inventory_logs
        (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
    values ('OUT', '', v_row.buyer_name, v_row.sku, coalesce(v_name, v_row.product_name),
            v_phys_delta, v_stock,
            format('반품 파손·폐기 재고 제외 (%s %s)', v_row.order_id, v_row.order_item_id));
  end if;

  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', '')
    into v_email;

  -- 주문 원장에도 붙들었던 예약을 풀어 둔다(다음 이벤트가 예약을 다시 잡지 않게)
  if v_res_delta <> 0 then
    update public.processed_orders
       set reserved_qty = greatest(0, reserved_qty + v_res_delta),
           updated_at = now()
     where store_id = v_row.store_id
       and order_id = v_row.order_id
       and order_item_id = v_row.order_item_id;
  end if;

  update public.return_review_queue
     set status = case when v_action = 'restock' then 'restocked' else 'discarded' end,
         resolved_at = now(),
         resolved_by = coalesce(nullif(v_email, ''), 'unknown'),
         resolved_physical_delta = v_phys_delta,
         resolved_reserved_delta = v_res_delta
   where id = v_row.id;

  -- 실물·예약이 움직였으면 채널로 바로 내보낸다.
  if v_phys_delta <> 0 or v_res_delta <> 0 then
    v_pushed := public.wms_sync_force_push_sku(
      v_row.sku,
      case when v_action = 'restock' then 'RETURN_RESTOCK' else 'RETURN_DISCARD' end
    );
  end if;

  insert into public.sync_logs
      (direction, action, status, platform, store_id, sku, order_id, order_item_id,
       qty_before, qty_after, delta, message)
  values ('INTERNAL', 'RETURN_RESOLVED', 'OK',
          v_row.platform, v_row.store_id, v_row.sku, v_row.order_id, v_row.order_item_id,
          v_bal.physical_qty - v_phys_delta, v_bal.physical_qty, v_phys_delta,
          format('%s #%s · 실물 %s · 예약 %s · 채널 재전송 %s건 · %s',
                 v_action, v_row.id, v_phys_delta, v_res_delta, v_pushed, coalesce(v_email, '')));

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'id', v_row.id,
    'sku', v_row.sku,
    'physical_qty', v_bal.physical_qty,
    'reserved_qty', v_bal.reserved_qty,
    'available_qty', v_bal.physical_qty - v_bal.reserved_qty - v_bal.damaged_qty,
    'stock', v_stock,
    'physical_delta', v_phys_delta,
    'reserved_delta', v_res_delta,
    'pushed', v_pushed
  );
end;
$$;

-- ---------------------------------------------------------------- 9. 과도기 미러 트리거 (새 정의에 맞춤)
-- products.stock 이 이제 '가용 재고'이므로, 바뀐 stock 에 맞추려면 physical = stock + reserved 다.
-- 운영에는 이 트리거가 설치되어 있지 않다(001 이후 화면 RPC 가 직접 잔고를 갱신).
create or replace function public.wms_sync_enable_stock_mirror(p_confirm text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_confirm <> 'MIRROR' then
    return '거부: wms_reset 잠금을 확인한 뒤 p_confirm=''MIRROR'' 로 호출하세요.';
  end if;

  create or replace function public.fn_products_stock_mirror()
  returns trigger
  language plpgsql
  security definer
  set search_path = public, pg_temp
  as $fn$
  begin
    if tg_op = 'UPDATE' and new.stock is not distinct from old.stock then
      return new;
    end if;
    update public.inventory_balances
       set physical_qty = greatest(0, coalesce(new.stock, 0)) + reserved_qty,
           version = version + 1,
           updated_at = now()
     where sku = new.sku
       and physical_qty <> greatest(0, coalesce(new.stock, 0)) + reserved_qty;
    perform public.wms_sync_enqueue_targets(new.sku, 'LEGACY_STOCK_MIRROR');
    return new;
  end;
  $fn$;

  drop trigger if exists trg_products_stock_mirror on public.products;
  create trigger trg_products_stock_mirror
    after update of stock on public.products
    for each row execute function public.fn_products_stock_mirror();

  return '미러 트리거 활성화됨(가용 재고 기준)';
end;
$$;

-- ---------------------------------------------------------------- 10. 기존 데이터 일괄 동기화
-- 지금까지 products.stock 이 실물 재고였으므로, 예약이 잡힌 SKU 는 가용 재고로 내려 준다.
-- (운영: 617 → 612, 예약 5건 반영)
with changed as (
  update public.products p
     set stock = greatest(0, b.physical_qty - b.reserved_qty),
         updated_at = now()
    from public.inventory_balances b
   where b.warehouse_id = 'WH_MAIN'
     and b.sku = p.sku
     and p.stock is distinct from greatest(0, b.physical_qty - b.reserved_qty)
  returning p.sku
)
insert into public.sync_logs (direction, action, status, message)
select 'SYSTEM', 'AVAIL_MIRROR_SYNC', 'OK',
       '006: products.stock = 가용(실물-예약) 일괄 동기화 ' || count(*) || ' SKU'
  from changed
having count(*) > 0;

commit;
