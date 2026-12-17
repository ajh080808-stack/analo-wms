-- =====================================================================
-- analo 011 : 에이블리 수동 주문 '포장 대기로 넘기기 (송장 출력 완료)'
-- 작성 2026-12-17
--
-- 왜
--   에이블리 주문 붙여넣기(009)로 만든 수동 주문은 로젠 송장번호가 붙기 전까지
--   tracking_no 가 NULL · awaiting_tracking = true 다. 그래서 로젠에 일괄등록을 마치고
--   송장을 뽑아도 화면에서는 계속 '송장 대기'로 남고, 다음번 '로젠 엑셀 받기'에도 또 들어간다
--   (로젠에 두 번 등록될 위험).
--   그런데 이 주문은 아직 바코드를 찍지 않으므로 '수동 출고 완료'는 포장이 끝난 뒤에 눌러야 한다.
--   그 사이 상태를 '송장 대기'가 아닌 '검수 가능(포장 대기)'으로 넘겨 두는 기능이 필요하다.
--
-- 동작 (새 함수 wms_mark_ably_tracking_issued)
--   · p_shipment_id 로 shipments 를 찾는다(없으면 unknown_shipment).
--   · store_id 가 ABLY% 가 아니면 not_ably_order — 에이블리 수동 주문에만 쓰는 기능이다.
--   · status = 'completed' 면 already_completed.
--   · p_tracking_no 가 비어 있으면(null/공백):
--       awaiting_tracking = false 로만 바꾼다. tracking_no 는 NULL 그대로 →
--       화면 송장번호 자리는 계속 '에이블리'.
--   · p_tracking_no 가 있으면:
--       tracking_no = trim(p_tracking_no), awaiting_tracking = false,
--       그 주문의 shipment_items.tracking_no 도 같은 값으로 채운다(출고 확정·스캔이 송장번호로도 찾게).
--       같은 송장번호가 다른 주문에 이미 있으면 duplicate_tracking 으로 막는다(중복 등록 방지).
--   · 재고(products.stock, inventory_balances)는 절대 건드리지 않는다. 출고 차감은 지금처럼
--     wms_complete_shipment(010)가 '수동 출고 완료' 때 한 번만 한다.
--   · 이후 awaiting_tracking = false · tracking_no NULL 인 에이블리 주문도 010 의
--     wms_complete_shipment(p_tracking => null, p_shipment_id => ...) 로 정상 완료된다
--     (010 은 awaiting_tracking 을 보지 않고 store_id ABLY% + tracking_no 없음만 확인한다).
--   · 권한: wms_has_permission('can_outbound'), authenticated 만 실행(anon·public 차단).
--
-- 여러 번 실행해도 안전하다(create or replace + drop 없음).
--
-- 적용 후 확인
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_mark_ably_tracking_issued';                                  -- p_shipment_id bigint, p_tracking_no text
--   select has_function_privilege('anon', 'public.wms_mark_ably_tracking_issued(bigint,text)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_mark_ably_tracking_issued(bigint,text)', 'execute'); -- t
-- =====================================================================

begin;

create or replace function public.wms_mark_ably_tracking_issued(
  p_shipment_id bigint,
  p_tracking_no text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ship public.shipments%rowtype;
  v_tracking text := nullif(btrim(coalesce(p_tracking_no, '')), '');
  v_items integer := 0;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_outbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
    end if;
  end if;

  if p_shipment_id is null then
    return jsonb_build_object('ok', false, 'error', 'unknown_shipment');
  end if;

  select * into v_ship
    from public.shipments s
   where s.shipment_id = p_shipment_id
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_shipment');
  end if;

  if upper(coalesce(v_ship.store_id, '')) not like 'ABLY%' then
    return jsonb_build_object('ok', false, 'error', 'not_ably_order', 'store_id', v_ship.store_id);
  end if;

  if v_ship.status = 'completed' then
    return jsonb_build_object('ok', false, 'error', 'already_completed', 'shipment_id', v_ship.shipment_id);
  end if;

  if v_ship.awaiting_tracking is not true and v_tracking is null then
    -- 이미 포장 대기로 넘어간 주문을 다시 눌러도 안전하게 같은 결과를 돌려준다(재고·상태 변화 없음)
    return jsonb_build_object(
      'ok', true, 'unchanged', true,
      'shipment_id', v_ship.shipment_id, 'store_id', v_ship.store_id,
      'tracking_no', v_ship.tracking_no, 'awaiting_tracking', false
    );
  end if;

  if v_tracking is not null then
    if exists (
      select 1 from public.shipments s2
       where s2.shipment_id <> v_ship.shipment_id
         and btrim(coalesce(s2.tracking_no, '')) = v_tracking
    ) then
      return jsonb_build_object('ok', false, 'error', 'duplicate_tracking', 'tracking_no', v_tracking);
    end if;
  end if;

  update public.shipments
     set awaiting_tracking = false,
         tracking_no = coalesce(v_tracking, tracking_no),
         updated_at = now()
   where shipment_id = v_ship.shipment_id;

  if v_tracking is not null then
    update public.shipment_items
       set tracking_no = v_tracking,
           updated_at = now()
     where shipment_id = v_ship.shipment_id;
    get diagnostics v_items = row_count;
  end if;

  return jsonb_build_object(
    'ok', true,
    'shipment_id', v_ship.shipment_id,
    'store_id', v_ship.store_id,
    'tracking_no', coalesce(v_tracking, v_ship.tracking_no),
    'awaiting_tracking', false,
    'items_updated', v_items
  );
end;
$$;

-- ---------------------------------------------------------------- 권한: authenticated 만 (anon 차단)
revoke all on function public.wms_mark_ably_tracking_issued(bigint, text) from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function public.wms_mark_ably_tracking_issued(bigint, text) from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.wms_mark_ably_tracking_issued(bigint, text) to authenticated';
  end if;
end $$;

commit;

-- =====================================================================
-- 적용 후 확인 (스테이징)
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_mark_ably_tracking_issued';
--   select has_function_privilege('anon', 'public.wms_mark_ably_tracking_issued(bigint,text)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_mark_ably_tracking_issued(bigint,text)', 'execute'); -- t
-- =====================================================================
