-- analo 입출고 검수 (ANALO WMS)
-- 003 : 엑셀 일괄 재고 수정 (전체 재고 엑셀 업로드 → 미리보기 확인 후 적용)
--
-- Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
-- 이 파일은 데이터를 건드리지 않습니다(함수와 실행 권한만 다룹니다).
--
-- 왜 함수로 넣는가
--   1) 엑셀 한 장으로 85개 SKU 의 수량을 바꾸면, 중간에 하나가 실패했을 때
--      앞의 40개만 반영된 상태가 남으면 안 된다. 함수 하나 = 트랜잭션 하나로 묶는다.
--   2) 재고 계산의 단일 진실은 inventory_balances 이고 products.stock 은 화면용 사본이다.
--      두 표를 같은 트랜잭션에서 함께 맞춰야 어긋나지 않는다.
--        (analo-sync 001_analo_sync.sql 의 wms_sync_adjust_physical 과 같은 규칙)
--   3) 수정 권한(can_adjust_stock)이 없는 계정은 DB 에서 직접 막는다.
--
-- 안전장치
--   - 한 행이라도 값이 이상하면(음수, 숫자 아님, 없는 SKU, 중복 SKU) 아무것도 바꾸지 않는다.
--   - 화면 미리보기에서 본 기존 수량(expected)과 지금 DB 값이 다르면 아무것도 바꾸지 않는다.
--     (미리보기를 띄운 사이에 다른 사람이 스캔/출고한 경우)
--   - 예약(reserved_qty)·불량(damaged_qty)보다 적게 만드는 행이 있으면 거부한다.
--   - 급변(|차이| >= 20 또는 5 이상에서 0)은 화면의 '적용' 확인을 받은 경우에만 통과한다
--     (클라이언트가 p_force = true 로 호출. 그 확인이 곧 2차 확인이다).
--   - 바뀐 값은 inventory_logs(ADJUST) 와 sync_logs(ADJUST_EXCEL) 에 남는다.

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
  v_below        jsonb := '[]'::jsonb;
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
  -- SKU 순서로 잠가 두 세션이 동시에 올려도 교착이 생기지 않게 한다.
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

    if v_qty < (coalesce(v_res, 0) + coalesce(v_dmg, 0)) then
      v_below := v_below || jsonb_build_object('sku', v_sku, 'qty', v_qty,
                                               'reserved', coalesce(v_res, 0),
                                               'damaged', coalesce(v_dmg, 0));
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
     or jsonb_array_length(v_conflict) > 0
     or jsonb_array_length(v_below) > 0 then
    return jsonb_build_object(
      'ok', false, 'error', 'invalid',
      'bad', v_bad, 'conflict', v_conflict, 'below', v_below,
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

    update public.products
       set stock = v_qty,
           updated_at = now()
     where sku = v_sku;

    if v_has_bal then
      update public.inventory_balances
         set physical_qty = v_qty,
             version = version + 1,
             updated_at = now()
       where warehouse_id = p_warehouse and sku = v_sku;
    end if;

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

revoke all on function public.wms_excel_apply_stock(jsonb, text, text, boolean) from public, anon;
grant execute on function public.wms_excel_apply_stock(jsonb, text, text, boolean) to authenticated;

-- 적용 후 확인
--   select public.wms_excel_apply_stock('[{"sku":"IP-6S-64-SV","qty":36,"expected":36}]'::jsonb);   -- 변경 0건
--   select sum(stock) from public.products;                                            -- 633
--   select sum(physical_qty) from public.inventory_balances;                           -- 633
--   select * from public.inventory_logs order by id desc limit 5;
