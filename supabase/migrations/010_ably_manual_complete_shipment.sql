-- =====================================================================
-- analo 010 : 송장번호 없는 에이블리 수동 주문 출고 완료 지원
-- 작성 2026-12-17
--
-- 왜
--   에이블리 주문 붙여넣기(009)로 만든 수동 주문은 로젠 송장번호가 붙기 전까지
--   tracking_no 가 NULL 이고 awaiting_tracking = true 다.
--   그런데 [006] 의 wms_complete_shipment(p_tracking text) 는 tracking_no 로만 송장을 찾아서
--   '수동 출고 완료 (바코드 없이)'를 누를 수 없었다(송장번호가 없으면 RPC 가 못 찾음).
--   이제 p_shipment_id 로도 찾을 수 있게 확장해, 송장번호가 없는 에이블리 수동 주문
--   (store_id 가 ABLY% 로 시작 · tracking_no NULL)을 송장번호 없이 완료한다.
--
-- 동작
--   · p_tracking 이 있으면 기존과 똑같이 tracking_no 로 찾는다(기존 호출 100% 호환).
--   · p_tracking 이 비어 있고 p_shipment_id 가 있으면 shipment_id 로 찾는다.
--       - tracking_no 가 있으면 그 번호로 기존 경로를 탄다.
--       - tracking_no 가 없으면 store_id 가 ABLY% 인 주문만 허용한다(그 밖은 tracking_missing).
--   · 완료 처리(기존 [006] 정산과 동일):
--       shipment_items.scanned_qty = required_qty (에이블리 수동 주문만: 눈 검수 완료로 채움)
--       inventory_balances.physical_qty -qty, reserved_qty -min(예약, qty)
--       products.stock = greatest(0, physical_qty - reserved_qty) 재계산
--         → 등록 때 예약 +qty 로 가용 재고가 이미 -qty 된 상태라, 완료 때는 실물 −qty·예약 −qty 만 빠져
--           products.stock(가용)은 그대로다(이중 차감 없음).
--       inventory_logs 에 OUT -qty 기록, wms_sync_enqueue_targets(sku, 'SHIPMENT_COMPLETED') 적재
--       shipments.status = 'completed', completed_at = now(), awaiting_tracking = false
--   · 권한: wms_has_permission('can_outbound'), authenticated 만 실행(anon 차단).
--
-- 기존 함수 wms_complete_shipment(text) 는 인자 목록이 바뀌므로 drop 후 다시 만든다.
-- 여러 번 실행해도 안전하다(drop function if exists ...(text) / create or replace ...(text, bigint)).
--
-- 적용 후 확인
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_complete_shipment';                         -- p_tracking text, p_shipment_id bigint 하나
--   select has_function_privilege('anon', 'public.wms_complete_shipment(text,bigint)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_complete_shipment(text,bigint)', 'execute'); -- t
-- =====================================================================

begin;

drop function if exists public.wms_complete_shipment(text);

create or replace function public.wms_complete_shipment(
  p_tracking    text   default null,
  p_shipment_id bigint default null
)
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
  v_tracking text := nullif(btrim(coalesce(p_tracking, '')), '');
  v_ably_manual boolean := false;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_outbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
    end if;
  end if;

  if v_tracking is not null then
    select * into v_ship from public.shipments s where s.tracking_no = v_tracking for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_tracking');
    end if;
  elsif p_shipment_id is not null then
    select * into v_ship from public.shipments s where s.shipment_id = p_shipment_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_tracking');
    end if;
    if v_ship.tracking_no is not null and btrim(v_ship.tracking_no) <> '' then
      v_tracking := v_ship.tracking_no;
    else
      -- 송장번호 없이 완료할 수 있는 건 에이블리 수동 주문(store_id ABLY%)뿐이다.
      if upper(coalesce(v_ship.store_id, '')) not like 'ABLY%' then
        return jsonb_build_object('ok', false, 'error', 'tracking_missing');
      end if;
      v_ably_manual := true;
    end if;
  else
    return jsonb_build_object('ok', false, 'error', 'unknown_tracking');
  end if;

  if v_ship.status = 'completed' then
    return jsonb_build_object('ok', false, 'error', 'already_completed');
  end if;

  -- 송장번호 없는 에이블리 수동 주문: 바코드 없이 눈으로 확인했으므로 품목 수량을 필요 수량까지 채운다
  if v_ably_manual then
    update public.shipment_items
       set scanned_qty = greatest(scanned_qty, required_qty),
           updated_at = now()
     where shipment_id = v_ship.shipment_id
       and scanned_qty < required_qty;
  end if;

  for r in
    select i.sku,
           sum(i.required_qty)::integer as qty,
           coalesce(min(p.name), min(i.clean_item_name)) as product_name
      from public.shipment_items i
      left join public.products p on p.sku = i.sku
     where i.sku is not null
       and (
             (v_ably_manual and i.shipment_id = v_ship.shipment_id)
          or ((not v_ably_manual) and i.tracking_no = v_tracking)
           )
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
      ('OUT', coalesce(v_tracking, ''), v_ship.recipient, r.sku, r.product_name, -r.qty, v_stock, '출고 검수 완료');

    if v_has_enqueue then
      perform public.wms_sync_enqueue_targets(r.sku, 'SHIPMENT_COMPLETED');
    end if;
  end loop;

  update public.shipments
     set status = 'completed',
         completed_at = now(),
         awaiting_tracking = false,
         updated_at = now()
   where shipment_id = v_ship.shipment_id;

  return jsonb_build_object(
    'ok', true,
    'tracking_no', v_tracking,
    'shipment_id', v_ship.shipment_id,
    'store_id', v_ship.store_id,
    'awaiting_tracking', false,
    'ably_manual', v_ably_manual
  );
end;
$$;

-- ---------------------------------------------------------------- 권한: authenticated 만 (anon 차단)
revoke all on function public.wms_complete_shipment(text, bigint) from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function public.wms_complete_shipment(text, bigint) from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.wms_complete_shipment(text, bigint) to authenticated';
  end if;
end $$;

commit;

-- =====================================================================
-- 적용 후 확인 (스테이징)
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_complete_shipment';
--   select has_function_privilege('anon', 'public.wms_complete_shipment(text,bigint)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_complete_shipment(text,bigint)', 'execute'); -- t
-- =====================================================================
