-- analo-wms 004 : 기존 단건 RPC 3종의 재고 미러링 (products.stock ↔ inventory_balances.physical_qty)
--
-- 대상
--   public.wms_complete_shipment(text)
--   public.wms_receive(text, integer, text)
--   public.wms_adjust(text, integer, text)
--
-- 왜
--   analo-wms 화면(store.js)은 위 3개 RPC 를 그대로 호출한다. 그런데 이 함수들은 products.stock 만
--   바꾸고 inventory_balances(재고 계산의 단일 진실)는 건드리지 않아, 화면에서 입고·조정·출고를 하면
--   두 표가 어긋나기 시작한다. 함수 본문만 고쳐 프론트 0줄로 맞춘다.
--
-- 하는 일 (한 트랜잭션 안, wms_sync_* 와 같은 순서)
--   1) (기존) 권한 검사 → products 행 잠금 → products.stock 갱신 → inventory_logs 기록
--   2) inventory_balances 행 확보 → 잠금 → physical_qty 를 products.stock 과 같은 값으로 갱신, version + 1
--      · wms_adjust  : 예약+불량보다 작게 만드는 조정은 거부(BELOW_RESERVED) — wms_sync_adjust_physical 과 같은 규칙
--      · wms_complete_shipment : 실물은 차감분만큼, 예약은 min(예약, 차감분)만큼 함께 해제 — wms_sync_complete_shipment 과 같은 규칙
--      · wms_receive : physical_qty 를 갱신된 stock 값으로 맞춤
--   3) wms_sync_enqueue_targets(sku, 사유) 로 채널 재고 푸시를 Outbox 에 적재
--      (is_audited=false SKU 는 그 함수 안에서 걸러지므로 실사 전에는 아무것도 나가지 않는다)
--
-- 이식성
--   inventory_balances · wms_sync_enqueue_targets · wms_has_permission 이 없는 DB(순수 schema.sql)에서도
--   그대로 동작하도록 to_regclass / to_regprocedure 로 분기한다.
--   여러 번 실행해도 안전하다(create or replace).
--
-- 적용 후 확인
--   select sum(stock) from public.products;                              -- 633
--   select sum(physical_qty) from public.inventory_balances;             -- 633
--   select count(*) from public.products p join public.inventory_balances b using (sku)
--    where b.warehouse_id = 'WH_MAIN' and p.stock <> b.physical_qty;      -- 0

begin;

-- ---------------------------------------------------------------- 1. 출고 확정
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
    update public.products
       set stock = stock - r.qty,
           updated_at = now()
     where sku = r.sku
    returning stock into v_stock;

    if found then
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
        if found then
          update public.inventory_balances
             set physical_qty = greatest(0, v_phys - r.qty),
                 reserved_qty = greatest(0, v_res - least(v_res, r.qty)),
                 version = version + 1,
                 updated_at = now()
           where warehouse_id = 'WH_MAIN' and sku = r.sku;
        end if;
      end if;

      insert into public.inventory_logs
        (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
      values
        ('OUT', p_tracking, v_ship.recipient, r.sku, r.product_name, -r.qty, v_stock, '출고 검수 완료');

      if v_has_enqueue then
        perform public.wms_sync_enqueue_targets(r.sku, 'SHIPMENT_COMPLETED');
      end if;
    end if;
  end loop;

  update public.shipments
     set status = 'completed', completed_at = now()
   where tracking_no = p_tracking;

  return jsonb_build_object('ok', true, 'tracking_no', p_tracking);
end;
$$;

-- ---------------------------------------------------------------- 2. 입고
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
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_inbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_inbound');
    end if;
  end if;

  if coalesce(p_qty, 0) = 0 then
    return jsonb_build_object('ok', false, 'error', 'zero_qty');
  end if;

  update public.products
     set stock = stock + p_qty, updated_at = now()
   where sku = p_sku
  returning stock, name into v_stock, v_name;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku');
  end if;

  if v_has_bal then
    insert into public.inventory_balances
      (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
    select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
      from public.products p
     where p.sku = p_sku
    on conflict (warehouse_id, sku) do nothing;

    update public.inventory_balances
       set physical_qty = greatest(0, coalesce(v_stock, 0)),
           version = version + 1,
           updated_at = now()
     where warehouse_id = 'WH_MAIN' and sku = p_sku;
  end if;

  insert into public.inventory_logs
    (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
  values
    ('IN', '', '', p_sku, v_name, p_qty, v_stock, coalesce(nullif(p_note, ''), '입고'));

  if v_has_enqueue then
    perform public.wms_sync_enqueue_targets(p_sku, 'RECEIVE');
  end if;

  return jsonb_build_object('ok', true, 'stock', v_stock, 'product_name', v_name);
end;
$$;

-- ---------------------------------------------------------------- 3. 재고 실사 조정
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
  v_dmg integer;
  v_has_bal boolean := to_regclass('public.inventory_balances') is not null;
  v_has_enqueue boolean := to_regprocedure('public.wms_sync_enqueue_targets(text, text)') is not null;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_adjust_stock') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock');
    end if;
  end if;

  select stock, name into v_cur, v_name from public.products where sku = p_sku for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku');
  end if;

  v_new := greatest(0, coalesce(p_new_stock, 0));
  v_diff := v_new - coalesce(v_cur, 0);
  if v_diff = 0 then
    return jsonb_build_object('ok', true, 'stock', v_cur, 'unchanged', true);
  end if;

  if v_has_bal then
    insert into public.inventory_balances
      (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
    select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
      from public.products p
     where p.sku = p_sku
    on conflict (warehouse_id, sku) do nothing;

    select b.reserved_qty, b.damaged_qty into v_res, v_dmg
      from public.inventory_balances b
     where b.warehouse_id = 'WH_MAIN' and b.sku = p_sku
       for update;
    -- 미출고 포장분(예약)이나 불량을 지우는 조정은 거부한다(wms_sync_adjust_physical·wms_excel_apply_stock 과 같은 규칙)
    if found and v_new < coalesce(v_res, 0) + coalesce(v_dmg, 0) then
      return jsonb_build_object('ok', false, 'error', 'BELOW_RESERVED',
                                'reserved_qty', coalesce(v_res, 0),
                                'damaged_qty', coalesce(v_dmg, 0));
    end if;
  end if;

  update public.products set stock = v_new, updated_at = now() where sku = p_sku;

  if v_has_bal then
    update public.inventory_balances
       set physical_qty = v_new,
           version = version + 1,
           updated_at = now()
     where warehouse_id = 'WH_MAIN' and sku = p_sku;
  end if;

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

commit;
