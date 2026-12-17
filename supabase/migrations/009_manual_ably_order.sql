-- =====================================================================
-- analo 009 : 에이블리 수동 주문 등록 (analo-wms '에이블리 주문 붙여넣기')
-- 작성 2026-12-17
--
-- 왜
--   에이블리는 공개 API·제휴 솔루션 없이는 자동 주문 연동이 안 된다.
--   그래서 재혁 님이 에이블리 셀러스 주문 상세를 통째로 복사해 analo-wms 에 붙여넣으면,
--   화면이 주문번호·수취인·주소·전화·배송메모·옵션(색상/용량)을 읽어 재고 상품(SKU)과 맞춘 뒤
--   이 함수로 '송장 대기' 주문을 만든다.
--   · shipments 에 store_id='ABLY_MANUAL', source_mode='MANUAL', tracking_no NULL,
--     awaiting_tracking=true, status='pending' 행을 넣는다.
--     → 출고 검수 목록에 에이블리 핑크 배지 + '송장 대기'로 뜨고,
--       '로젠 엑셀 받기' 대상(송장번호 없는 송장 대기)에 자동으로 포함된다.
--   · 재고는 예약(reserved_qty)으로 +p_qty 만 잡는다. products.stock 은
--     [006] 규칙대로 가용 재고(greatest(0, physical_qty - reserved_qty))로 다시 계산된다.
--     → 다음에 수동 출고 완료·바코드 스캔으로 출고 완료(wms_complete_shipment)하면
--       실물 -qty, 예약 -min(예약, qty) 로 함께 빠져 이중 차감 없이 끝난다.
--   · 같은 SKU 의 목표 재고를 stock_sync_outbox 에 즉시 적재(wms_sync_force_push_sku)해서
--     analo-sync 가 1분 안에 네이버·카페24 재고를 자동으로 줄인다.
--
-- 안전장치
--   1) wms_has_permission('can_outbound') 필수. anon 은 실행권한 자체가 없다(authenticated 만).
--   2) 같은 주문번호(store_id ABLY*)가 이미 shipments 또는 shipment_order_links 에 있으면
--      duplicate_order 로 거절한다(두 번 눌러도 재고가 두 번 빠지지 않는다).
--      같은 주문번호 동시 호출은 pg_advisory_xact_lock 으로 직렬화하고,
--      shipments(store_id, order_no) 부분 유니크 인덱스로도 막는다.
--   3) 재고·금액을 임의로 바꾸지 않는다. 예약 +p_qty 와 products.stock 미러 계산만 한다.
--   4) 잠금 순서는 다른 WMS 함수와 같다: inventory_balances 행 → products 행.
--
-- 여러 번 실행해도 안전하다(create unique index if not exists / create or replace function).
--
-- 적용 후 확인
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_register_manual_order';                       -- 8인자 하나
--   select relacl from pg_class where relname = 'shipments';
--   select has_function_privilege('anon', 'public.wms_register_manual_order(text,text,text,integer,text,text,text,text)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_register_manual_order(text,text,text,integer,text,text,text,text)', 'execute'); -- t
-- =====================================================================

begin;

-- ---------------------------------------------------------------- 0. 사전 확인
do $$
begin
  if not exists (
    select 1 from information_schema.tables
     where table_schema = 'public' and table_name = 'shipments'
  ) then
    raise exception 'public.shipments 가 없습니다. analo-wms/supabase/schema.sql 을 먼저 적용하세요.';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'shipments' and column_name = 'shipment_id'
  ) then
    raise exception 'shipments.shipment_id 가 없습니다. analo-sync 002_shipment_tracking_sync.sql 을 먼저 적용하세요.';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'shipments' and column_name = 'recipient_phone'
  ) then
    raise exception 'shipments.recipient_phone 이 없습니다. analo-wms 008_shipment_recipient_phone.sql 을 먼저 적용하세요.';
  end if;
end $$;

-- ---------------------------------------------------------------- 1. 중복 주문 보조 인덱스
-- 같은 매장(ABLY*)의 같은 주문번호는 수동 주문(source_mode='MANUAL')으로 두 번 들어올 수 없다.
-- 함수 안에서도 먼저 확인하지만, 동시 호출까지 막는 마지막 방어선이다.
create unique index if not exists uq_shipments_ably_manual_order
  on public.shipments (store_id, order_no)
  where source_mode = 'MANUAL' and coalesce(order_no, '') <> '' and store_id like 'ABLY%';

-- ---------------------------------------------------------------- 2. 수동 주문 등록 함수
create or replace function public.wms_register_manual_order(
  p_store_id          text,
  p_order_no          text,
  p_sku               text,
  p_qty               integer,
  p_recipient         text,
  p_recipient_phone   text,
  p_recipient_address text,
  p_shipping_memo     text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_store_id     text;
  v_order_no     text;
  v_sku          text;
  v_qty          integer;
  v_recipient    text;
  v_phone        text;
  v_address      text;
  v_memo         text;
  v_product      public.products%rowtype;
  v_dup          public.shipments%rowtype;
  v_bal          public.inventory_balances%rowtype;
  v_old_reserved integer := 0;
  v_new_reserved integer := 0;
  v_physical     integer := 0;
  v_stock        integer := 0;
  v_available    integer := 0;
  v_oversell     boolean := false;
  v_shipment_id  bigint;
  v_pushed       integer := 0;
  v_has_bal      boolean := to_regclass('public.inventory_balances') is not null;
  v_has_links    boolean := to_regclass('public.shipment_order_links') is not null;
  v_has_logs     boolean := to_regclass('public.sync_logs') is not null;
  v_has_force    boolean := to_regprocedure('public.wms_sync_force_push_sku(text, text)') is not null;
  v_has_enqueue  boolean := to_regprocedure('public.wms_sync_enqueue_targets(text, text)') is not null;
begin
  -- (1) 권한: 출고 검수 권한이 있는 활성 직원만. anon 은 실행권한이 없다.
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_outbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
    end if;
  end if;

  -- (2) 인자 정리·검증
  v_store_id := upper(btrim(coalesce(p_store_id, '')));
  if v_store_id = '' then
    v_store_id := 'ABLY_MANUAL';
  end if;
  if v_store_id !~ '^ABLY(_[A-Z0-9]+)?$' then
    return jsonb_build_object('ok', false, 'error', 'bad_store_id', 'message', '에이블리 매장 아이디가 아닙니다');
  end if;

  v_order_no := regexp_replace(btrim(coalesce(p_order_no, '')), '\s+', '', 'g');
  if v_order_no = '' then
    return jsonb_build_object('ok', false, 'error', 'order_no_missing');
  end if;
  if v_order_no !~ '^[A-Za-z0-9_-]{1,40}$' then
    return jsonb_build_object('ok', false, 'error', 'bad_order_no');
  end if;

  v_sku := upper(btrim(coalesce(p_sku, '')));
  if v_sku = '' then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku', 'sku', v_sku);
  end if;

  v_qty := coalesce(p_qty, 0);
  if v_qty < 1 or v_qty > 999 then
    return jsonb_build_object('ok', false, 'error', 'bad_qty');
  end if;

  v_recipient := btrim(coalesce(p_recipient, ''));
  if v_recipient = '' then
    return jsonb_build_object('ok', false, 'error', 'recipient_missing');
  end if;
  v_phone   := btrim(coalesce(p_recipient_phone, ''));
  v_address := btrim(coalesce(p_recipient_address, ''));
  v_memo    := btrim(coalesce(p_shipping_memo, ''));
  if v_memo = '-' then
    v_memo := '';
  end if;

  -- (3) 같은 주문번호 동시 등록 직렬화
  perform pg_advisory_xact_lock(hashtext(v_store_id || ':' || v_order_no));

  -- (4) 중복 주문 방지: shipments(store_id ABLY*, order_no) 또는 shipment_order_links
  select s.* into v_dup
    from public.shipments s
   where s.order_no = v_order_no
     and upper(coalesce(s.store_id, '')) like 'ABLY%'
   order by s.shipment_id
   limit 1
     for update;
  if found then
    return jsonb_build_object(
      'ok', false, 'error', 'duplicate_order',
      'shipment_id', v_dup.shipment_id,
      'status', v_dup.status,
      'message', format('이미 등록된 주문번호입니다 (%s · %s)', coalesce(nullif(v_dup.store_id, ''), 'ABLY'),
                        case when v_dup.status = 'completed' then '출고 완료' else '송장 대기' end));
  end if;

  if v_has_links then
    select l.shipment_id into v_shipment_id
      from public.shipment_order_links l
     where l.order_id = v_order_no
       and upper(l.store_id) like 'ABLY%'
     limit 1;
    if v_shipment_id is not null then
      return jsonb_build_object('ok', false, 'error', 'duplicate_order', 'shipment_id', v_shipment_id,
                                'message', '이미 주문 연결이 등록된 주문번호입니다');
    end if;
    v_shipment_id := null;
  end if;

  -- (5) 상품 확인
  select * into v_product from public.products p where p.sku = v_sku;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku', 'sku', v_sku);
  end if;

  -- (6) 잔고 행을 먼저 잠그고 → products 행을 잠근다 (다른 WMS 함수와 같은 순서)
  if v_has_bal then
    insert into public.inventory_balances
      (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
    select 'WH_MAIN', p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
      from public.products p
     where p.sku = v_sku
    on conflict (warehouse_id, sku) do nothing;

    select * into v_bal
      from public.inventory_balances b
     where b.warehouse_id = 'WH_MAIN' and b.sku = v_sku
       for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'unknown_sku', 'sku', v_sku);
    end if;
  end if;

  select * into v_product from public.products p where p.sku = v_sku for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku', 'sku', v_sku);
  end if;

  -- (7) 송장 대기 주문 행 + 품목 + 주문 연결
  begin
    insert into public.shipments
      (tracking_no, recipient, recipient_phone, recipient_address, shipping_memo,
       total_qty, status, awaiting_tracking, store_id, source_mode,
       carrier_code, carrier_name, merge_group_key, order_no, created_at, updated_at)
    values
      (null, v_recipient, v_phone, v_address, v_memo,
       v_qty, 'pending', true, v_store_id, 'MANUAL',
       '', '', '', v_order_no, now(), now())
    returning shipment_id into v_shipment_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'duplicate_order', 'message', '이미 등록된 주문번호입니다');
  end;

  insert into public.shipment_items
    (shipment_id, tracking_no, order_item_id, order_id, item_source, sku,
     raw_item_name, clean_item_name, required_qty, scanned_qty, is_addition, is_canceled, updated_at)
  values
    (v_shipment_id, null, null, v_order_no, 'MANUAL', v_sku,
     v_product.name, v_product.name, v_qty, 0, false, false, now());

  if v_has_links then
    insert into public.shipment_order_links (shipment_id, store_id, order_id, link_type)
    values (v_shipment_id, v_store_id, v_order_no, 'PRIMARY')
    on conflict (shipment_id, store_id, order_id) do nothing;
  end if;

  -- (8) 재고 예약 +p_qty, products.stock = 가용 재고(실물 - 예약)
  if v_has_bal then
    v_old_reserved := v_bal.reserved_qty;
    v_new_reserved := v_bal.reserved_qty + v_qty;

    update public.inventory_balances
       set reserved_qty = v_new_reserved,
           version = version + 1,
           updated_at = now()
     where warehouse_id = 'WH_MAIN' and sku = v_sku
    returning * into v_bal;

    v_physical  := v_bal.physical_qty;
    v_stock     := greatest(0, v_bal.physical_qty - v_bal.reserved_qty);
    v_available := v_bal.physical_qty - v_bal.reserved_qty - v_bal.damaged_qty;
    v_oversell  := v_available < 0;

    update public.products
       set stock = v_stock,
           updated_at = now()
     where sku = v_sku;
  else
    -- inventory_balances 가 없는 순수 schema.sql DB 호환: 예약 개념 없이 stock 에서 뺀다
    update public.products
       set stock = greatest(0, coalesce(stock, 0) - v_qty),
           updated_at = now()
     where sku = v_sku
    returning stock into v_stock;
    v_old_reserved := 0;
    v_new_reserved := v_qty;
    v_physical := v_stock;
    v_available := v_stock;
  end if;

  -- (9) 네이버·카페24 재고를 1분 안에 줄이도록 Outbox 에 즉시 적재
  if v_has_force then
    v_pushed := public.wms_sync_force_push_sku(v_sku, 'MANUAL_ABLY_ORDER');
  elsif v_has_enqueue then
    perform public.wms_sync_enqueue_targets(v_sku, 'MANUAL_ABLY_ORDER');
  end if;

  -- (10) 기록
  if v_has_logs then
    insert into public.sync_logs
      (direction, action, status, platform, store_id, sku, order_id,
       qty_before, qty_after, delta, message)
    values
      ('INTERNAL', 'MANUAL_ORDER', case when v_oversell then 'WARN' else 'OK' end,
       'ABLY', v_store_id, v_sku, v_order_no,
       v_old_reserved, v_new_reserved, v_qty,
       format('에이블리 주문 붙여넣기 등록 shipment_id=%s 수취인=%s 수량=%s outbox=%s%s',
              v_shipment_id, v_recipient, v_qty, v_pushed,
              case when v_oversell then ' (예약이 실물을 넘음)' else '' end));
  end if;

  return jsonb_build_object(
    'ok', true,
    'shipment_id', v_shipment_id,
    'store_id', v_store_id,
    'order_no', v_order_no,
    'sku', v_sku,
    'product_name', v_product.name,
    'qty', v_qty,
    'recipient', v_recipient,
    'reserved_qty', v_new_reserved,
    'physical_qty', v_physical,
    'stock', v_stock,
    'available_qty', v_available,
    'oversell', v_oversell,
    'outbox_pushed', v_pushed,
    'message', format('에이블리 주문 %s · %s %s대 등록 (재고 예약 +%s)', v_order_no, v_product.name, v_qty, v_qty)
  );
end;
$$;

-- ---------------------------------------------------------------- 3. 권한: authenticated 만 (anon 차단)
revoke all on function public.wms_register_manual_order(text, text, text, integer, text, text, text, text)
  from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format(
        'revoke all on function public.wms_register_manual_order(text, text, text, integer, text, text, text, text) from %I',
        r
      );
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.wms_register_manual_order(text, text, text, integer, text, text, text, text) to authenticated';
  end if;
end $$;

commit;

-- =====================================================================
-- 적용 후 확인 (스테이징)
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_register_manual_order';
--   select has_function_privilege('anon', 'public.wms_register_manual_order(text,text,text,integer,text,text,text,text)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_register_manual_order(text,text,text,integer,text,text,text,text)', 'execute'); -- t
--   select count(*) from public.products p join public.inventory_balances b using (sku)
--    where b.warehouse_id = 'WH_MAIN' and p.stock <> greatest(0, b.physical_qty - b.reserved_qty);  -- 0
-- =====================================================================
