-- =====================================================================
-- analo 008 : 로젠 일괄등록 엑셀 E열(수하인핸드폰번호)를 shipments 에 저장
-- 작성 2026-12-17
--
-- 왜
--   007 에서 wms_sync_upsert_shipment() 가 p_recipient_phone 인자를 받게 됐지만
--   public.shipments 에 recipient_phone 컬럼이 없어서 그 값을 그대로 버렸다.
--   그래서 analo-wms '로젠 엑셀 받기' 로 내려받은 파일의 E열(수하인핸드폰번호)이
--   늘 빈칸이었고, H열 운임구분 '010' 만 눈에 띄었다(2026-12-17 사용자 확인).
--
-- 무엇을 하나
--   1) shipments 에 recipient_phone text not null default '' 컬럼을 추가한다.
--      (007 의 recipient_address / shipping_memo 도 함께 재확인 — 멱등)
--   2) wms_sync_upsert_shipment() 를 같은 14인자 시그니처로 교체해
--      INSERT(미등록 행·송장 행·부분배송)와 UPDATE(승격·정정·최종 갱신) 모두에서
--      p_recipient_phone 을 저장한다.
--      - 새 값이 비어 있지 않을 때만 갱신하고, 이미 저장된 값은 지우지 않는다.
--      - status='completed' 행은 지금처럼 skipped_completed 로 불변이다.
--   3) 재고 수량(products.stock, inventory_balances)과 금액은 전혀 건드리지 않는다.
--   4) shipments 의 RLS 정책(wms_read 등)은 그대로다. 표 단위 select 권한이라
--      컬럼이 늘어도 로그인 직원만 읽는다(추가 정책 불필요).
--
-- 여러 번 실행해도 안전하다(add column if not exists / drop function if exists / create or replace).
-- 적용 후 확인
--   select column_name, data_type, column_default, is_nullable
--     from information_schema.columns
--    where table_name = 'shipments' and column_name = 'recipient_phone';   -- 1행
--   select proname, pg_get_function_identity_arguments(oid) from pg_proc
--    where proname = 'wms_sync_upsert_shipment';                          -- 14인자 하나
--   select count(*) from public.shipments where recipient_phone <> '';    -- 새 주문부터 채워짐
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
end $$;

-- ---------------------------------------------------------------- 1. shipments 확장
-- recipient_phone: 수하인 핸드폰번호. 로젠 엑셀 E열(수하인핸드폰번호).
--   010-0000-0000 처럼 하이픈이 있는 문자열 그대로 보관한다(로젠 예제파일과 같은 모양).
-- recipient_address / shipping_memo: 007 에서 추가된 컬럼. 008 하나만 적용해도 되도록 재확인한다.
-- 기존 행은 빈 문자열로 시작하고, analo-sync 의 다음 주문 동기화(폴링·sweep)가 채운다.
alter table public.shipments add column if not exists recipient_phone text not null default '';
alter table public.shipments add column if not exists recipient_address text not null default '';
alter table public.shipments add column if not exists shipping_memo text not null default '';

comment on column public.shipments.recipient_phone is '수하인 핸드폰번호. 로젠 일괄등록 엑셀 E열. 없으면 빈 문자열';
comment on column public.shipments.recipient_address is '수하인 주소(기본+상세). 로젠 일괄등록 엑셀 C열';
comment on column public.shipments.shipping_memo is '배송메세지. 로젠 일괄등록 엑셀 K열. 없으면 빈 문자열';

-- ---------------------------------------------------------------- 2. 업서트 함수 교체
-- 007 에서 시그니처가 12인자 → 14인자로 바뀌었다. 008 은 시그니처를 그대로 두고
-- 본문만 create or replace 로 바꾼다(호출부 app/db/postgres.py 는 이미 14인자).
-- 007 이전(12인자) 함수가 남아 있는 DB 에서도 008 하나로 끝나도록 옛 함수를 먼저 내린다
-- (남겨 두면 12인자 호출이 옛 함수로 가서 핸드폰번호가 저장되지 않는다).
drop function if exists public.wms_sync_upsert_shipment(
  text, text, text, text, text, text, text, timestamptz, text, text[], jsonb, timestamptz
);

create or replace function public.wms_sync_upsert_shipment(
  p_store_id      text,
  p_platform      text,
  p_tracking_no   text,
  p_carrier_code  text  default '',
  p_carrier_name  text  default '',
  p_recipient     text  default '',
  p_recipient_phone text default '',
  p_recipient_address text default '',
  p_shipping_memo text  default '',
  p_ordered_at    timestamptz default null,
  p_merge_group_key text default '',
  p_order_ids     text[] default '{}'::text[],
  p_items         jsonb  default '[]'::jsonb,
  p_now           timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tracking      text;
  v_awaiting      boolean;
  v_order_ids     text[];
  v_first_order   text;
  v_ship          public.shipments%rowtype;
  v_linked        bigint[] := '{}'::bigint[];
  v_candidate     bigint;
  v_split_from    bigint;
  v_target_id     bigint;
  v_action        text := 'unchanged';
  v_changed       boolean := false;
  v_existing      boolean := false;
  v_merged        text[] := '{}';
  v_warnings      text[] := '{}';
  v_item          jsonb;
  v_keep_excel    boolean := false;
  v_excel_scanned integer := 0;
  v_excel_rows    integer := 0;
  v_row_items     integer := 0;
  v_incoming_items integer := 0;
  v_overlap       integer := 0;
  v_new_required  integer;
  v_old_required  integer;
  v_scanned_over  integer := 0;
  v_total         integer := 0;
  v_item_count    integer := 0;
begin
  -- p_now 를 명시적으로 null 로 넘기면(자바스크립트/파이썬 None) created_at 이 null 이 되어
  -- "not-null violation" 이 난다. 2026-12-16 스테이징 실행에서 확인. 기본값을 여기서도 보장한다.
  p_now := coalesce(p_now, now());
  if coalesce(btrim(p_store_id), '') = '' then
    return jsonb_build_object('ok', false, 'action', 'error', 'message', 'store_id 없음');
  end if;

  v_order_ids := coalesce(p_order_ids, '{}'::text[]);
  select o into v_first_order from unnest(v_order_ids) as o where coalesce(btrim(o), '') <> '' limit 1;
  if v_first_order is null then
    return jsonb_build_object('ok', false, 'action', 'error', 'message', '주문번호 없음');
  end if;

  v_tracking := regexp_replace(coalesce(p_tracking_no, ''), '[\s-]', '', 'g');
  if v_tracking !~ '^[0-9]{8,14}$' then
    v_tracking := null;
    v_awaiting := true;
  else
    v_awaiting := false;
  end if;

  -- 이 주문들이 지금 어떤 송장 행에 붙어 있는지(송장번호 오타 정정·합포장 판단의 근거)
  select coalesce(array_agg(distinct l.shipment_id), '{}'::bigint[])
    into v_linked
    from public.shipment_order_links l
   where l.store_id = p_store_id and l.order_id = any(v_order_ids);

  -- 숫자 송장이면 그 송장번호를 가진 행을 먼저 찾는다(부분 유니크 인덱스 사용).
  if v_tracking is not null then
    select s.shipment_id into v_target_id
      from public.shipments s
     where s.tracking_no = v_tracking
       for update;
    if v_target_id is not null then
      select * into v_ship from public.shipments s where s.shipment_id = v_target_id for update;
      v_existing := true;
    end if;
  end if;

  -- ---------------------------------------------------------------- 5-1. 미등록(미발송)
  if v_awaiting then
    -- 이미 출고가 끝난 송장에 묶인 주문이면 미발송 행을 만들지 않는다.
    if exists (
      select 1 from public.shipments s
       where s.shipment_id = any(v_linked) and s.status = 'completed'
    ) then
      return jsonb_build_object(
        'ok', true,
        'action', 'skipped_completed',
        'shipment_id', (select s.shipment_id from public.shipments s
                         where s.shipment_id = any(v_linked) and s.status = 'completed'
                         order by s.shipment_id limit 1),
        'tracking_no', null,
        'awaiting_tracking', false,
        'message', '이 주문에는 이미 송장이 있습니다(미발송 행 생성 안 함)');
    end if;

    -- 이 주문이 붙어 있는 미등록 행을 재사용한다(같은 주문 = 같은 행 = 다른 결과 없음).
    select s.shipment_id into v_target_id
      from public.shipments s
     where s.shipment_id = any(v_linked)
       and s.status <> 'completed'
       and s.tracking_no is null
     order by s.created_at asc
     limit 1
       for update;

    if v_target_id is null then
      insert into public.shipments
          (tracking_no, recipient, recipient_phone, recipient_address, shipping_memo, total_qty, status,
           awaiting_tracking, store_id, source_mode, carrier_code, carrier_name,
           merge_group_key, created_at, updated_at)
      values (null, coalesce(p_recipient, ''), coalesce(p_recipient_phone, ''),
              coalesce(p_recipient_address, ''),
              coalesce(p_shipping_memo, ''), 0, 'pending', true, p_store_id,
              'ORDER_SYNC', coalesce(p_carrier_code, ''), coalesce(p_carrier_name, ''),
              coalesce(p_merge_group_key, ''), p_now, p_now)
      returning shipment_id into v_target_id;
      v_action := 'inserted';
      v_changed := true;
    else
      update public.shipments
         set awaiting_tracking = true,
             recipient = coalesce(nullif(p_recipient, ''), recipient),
             recipient_phone = coalesce(nullif(p_recipient_phone, ''), recipient_phone),
             recipient_address = coalesce(nullif(p_recipient_address, ''), recipient_address),
             shipping_memo = coalesce(p_shipping_memo, ''),
             updated_at = p_now
       where shipment_id = v_target_id
         and (not awaiting_tracking
              or (coalesce(p_recipient, '') <> '' and recipient is distinct from p_recipient)
              or (coalesce(p_recipient_phone, '') <> ''
                  and recipient_phone is distinct from p_recipient_phone)
              or (coalesce(p_recipient_address, '') <> ''
                  and recipient_address is distinct from p_recipient_address)
              or shipping_memo is distinct from coalesce(p_shipping_memo, ''));
    end if;

  -- ---------------------------------------------------------------- 5-2. 송장번호 있음
  else
    if v_existing and v_ship.status = 'completed' then
      if exists (
        select 1 from unnest(v_order_ids) as o
         where coalesce(btrim(o), '') <> ''
           and not exists (
             select 1 from public.shipment_order_links l
              where l.shipment_id = v_target_id and l.store_id = p_store_id and l.order_id = o)
      ) then
        return jsonb_build_object(
          'ok', false, 'action', 'conflict_completed', 'shipment_id', v_target_id,
          'tracking_no', v_tracking, 'awaiting_tracking', false, 'total_qty', v_ship.total_qty,
          'message', '이미 출고 완료된 송장번호가 다른 주문에 다시 들어왔습니다(송장번호 오입력 의심)');
      end if;
      return jsonb_build_object('ok', true, 'action', 'skipped_completed',
        'shipment_id', v_target_id, 'tracking_no', v_tracking, 'awaiting_tracking', false,
        'total_qty', v_ship.total_qty, 'message', '이미 출고 완료된 송장 — 변경하지 않음');
    end if;

    if v_existing then
      -- 이미 같은 송장 행이 있다. 아래에서 미등록 행을 병합하기만 한다.
      v_action := 'unchanged';
    else
      -- ① 미등록 행이 있으면 그것을 승격한다(가장 흔한 경로: 다음 날 송장 등록).
      --    shipment_id 는 그대로다 = PK 가 바뀌지 않는다 = Realtime DELETE+INSERT 가 없다.
      select s.shipment_id into v_candidate
        from public.shipments s
       where s.shipment_id = any(v_linked) and s.status <> 'completed' and s.tracking_no is null
       order by s.created_at asc
       limit 1
         for update;

      if v_candidate is not null then
        update public.shipments
           set tracking_no = v_tracking,
               awaiting_tracking = false,
               tracking_registered_at = p_now,
               created_at = p_now,
               carrier_code = coalesce(nullif(p_carrier_code, ''), carrier_code),
               carrier_name = coalesce(nullif(p_carrier_name, ''), carrier_name),
               recipient_phone = coalesce(nullif(p_recipient_phone, ''), recipient_phone),
               recipient_address = coalesce(nullif(p_recipient_address, ''), recipient_address),
               shipping_memo = coalesce(p_shipping_memo, ''),
               updated_at = p_now
         where shipment_id = v_candidate;
        v_target_id := v_candidate;
        v_action := 'tracking_linked';
        v_changed := true;
      else
        -- ② 미등록 행이 없다. 이미 숫자 송장이 붙은 행이 있으면
        --    '송장번호 정정'과 '부분배송(같은 주문에 송장 2개)'을 품목으로 구분한다.
        select s.shipment_id into v_split_from
          from public.shipments s
         where s.shipment_id = any(v_linked) and s.status <> 'completed'
         order by s.created_at asc
         limit 1
           for update;

        if v_split_from is not null then
          select count(*) into v_row_items
            from public.shipment_items i
           where i.shipment_id = v_split_from and i.item_source = 'ORDER_SYNC'
             and i.order_item_id is not null;
          select count(*) into v_incoming_items
            from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) it
           where coalesce(it->>'order_item_id', '') <> '';
          select count(*) into v_overlap
            from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) it
            join public.shipment_items i
              on i.shipment_id = v_split_from and i.item_source = 'ORDER_SYNC'
             and i.order_item_id = it->>'order_item_id';
        else
          v_row_items := 0;
          v_incoming_items := 0;
          v_overlap := 0;
        end if;

        if v_split_from is not null
           and v_incoming_items > 0
           and v_incoming_items < v_row_items
           and v_overlap = v_incoming_items then
          -- 부분배송: 새 행(새 shipment_id)을 만들고 이 품목들만 옮긴다(스캔 수량은 그대로 따라간다).
          insert into public.shipments
              (tracking_no, recipient, recipient_phone, recipient_address, shipping_memo, total_qty, status,
               awaiting_tracking, store_id, source_mode, carrier_code, carrier_name,
               merge_group_key, tracking_registered_at, created_at, updated_at)
          values (v_tracking, coalesce(p_recipient, ''), coalesce(p_recipient_phone, ''),
                  coalesce(p_recipient_address, ''),
                  coalesce(p_shipping_memo, ''), 0, 'pending', false, p_store_id,
                  'ORDER_SYNC', coalesce(p_carrier_code, ''), coalesce(p_carrier_name, ''),
                  coalesce(p_merge_group_key, ''), p_now, p_now, p_now)
          returning shipment_id into v_target_id;
          update public.shipment_items i
             set shipment_id = v_target_id, updated_at = p_now
           where i.shipment_id = v_split_from
             and i.item_source = 'ORDER_SYNC'
             and i.order_item_id in (
               select it->>'order_item_id' from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) it
             );
          update public.shipments s
             set total_qty = coalesce((select sum(i.required_qty) from public.shipment_items i
                                        where i.shipment_id = v_split_from), 0),
                 updated_at = p_now
           where s.shipment_id = v_split_from;
          v_warnings := v_warnings || '부분배송: 기존 송장에서 떼어 낸 품목이 있습니다(같은 주문에 송장 2개)';
          v_action := 'inserted';
        elsif v_split_from is not null then
          -- 오타 정정/재발행: 행의 송장번호만 바꾼다. shipment_id 와 created_at 은 그대로 둔다.
          update public.shipments
             set tracking_no = v_tracking,
                 tracking_registered_at = p_now,
                 carrier_code = coalesce(nullif(p_carrier_code, ''), carrier_code),
                 carrier_name = coalesce(nullif(p_carrier_name, ''), carrier_name),
                 recipient_phone = coalesce(nullif(p_recipient_phone, ''), recipient_phone),
                 recipient_address = coalesce(nullif(p_recipient_address, ''), recipient_address),
                 shipping_memo = coalesce(p_shipping_memo, ''),
                 updated_at = p_now
           where shipment_id = v_split_from;
          v_target_id := v_split_from;
          v_action := 'tracking_updated';
        else
          insert into public.shipments
              (tracking_no, recipient, recipient_phone, recipient_address, shipping_memo, total_qty, status,
               awaiting_tracking, store_id, source_mode, carrier_code, carrier_name,
               merge_group_key, tracking_registered_at, created_at, updated_at)
          values (v_tracking, coalesce(p_recipient, ''), coalesce(p_recipient_phone, ''),
                  coalesce(p_recipient_address, ''),
                  coalesce(p_shipping_memo, ''), 0, 'pending', false, p_store_id,
                  'ORDER_SYNC', coalesce(p_carrier_code, ''), coalesce(p_carrier_name, ''),
                  coalesce(p_merge_group_key, ''), p_now, p_now, p_now)
          returning shipment_id into v_target_id;
          v_action := 'inserted';
        end if;
        v_changed := true;
      end if;
    end if;

    -- ② 합포장: 같은 송장번호를 쓰는 다른 미등록 행을 이 행으로 합친다.
    for v_candidate in
      select s.shipment_id
        from public.shipments s
       where s.shipment_id = any(v_linked)
         and s.shipment_id <> v_target_id
         and s.status <> 'completed'
         -- 합포장은 미등록 행만 합친다. 이미 송장이 붙은 행(부분배송의 다른 박스)은 건드리지 않는다.
         and s.tracking_no is null
         -- 부분배송으로 떼어 낸 행도 합치지 않는다
         and (v_split_from is null or s.shipment_id <> v_split_from)
      order by s.created_at asc
    loop
      -- 스캔된 엑셀 품목(수동 업로드)이 있는 행은 옮기지 않고 남긴다(검수 기록 보호).
      if exists (
        select 1 from public.shipment_items i
         where i.shipment_id = v_candidate and i.item_source = 'EXCEL' and i.scanned_qty > 0
      ) then
        continue;
      end if;

      -- 품목 이동(스캔 수량 보존)
      insert into public.shipment_items
          (shipment_id, order_item_id, order_id, item_source, sku, raw_item_name, clean_item_name,
           required_qty, scanned_qty, is_addition, is_canceled, updated_at)
      select v_target_id, i.order_item_id, i.order_id, i.item_source, i.sku, i.raw_item_name, i.clean_item_name,
             i.required_qty, i.scanned_qty, i.is_addition, i.is_canceled, p_now
        from public.shipment_items i
       where i.shipment_id = v_candidate and i.order_item_id is not null
      on conflict (shipment_id, order_item_id) where order_item_id is not null
      do update set
        scanned_qty = greatest(shipment_items.scanned_qty, excluded.scanned_qty),
        required_qty = greatest(shipment_items.required_qty, excluded.required_qty),
        is_canceled = shipment_items.is_canceled or excluded.is_canceled,
        updated_at = p_now;

      -- 링크 이동 후 원래 행 삭제(자식은 cascade)
      insert into public.shipment_order_links (shipment_id, store_id, order_id, link_type)
      select v_target_id, l.store_id, l.order_id,
             case when l.link_type = 'PRIMARY' then 'MERGED' else l.link_type end
        from public.shipment_order_links l
       where l.shipment_id = v_candidate
      on conflict (shipment_id, store_id, order_id) do nothing;

      delete from public.shipments where shipment_id = v_candidate;
      v_merged := v_merged || v_candidate::text;
      v_changed := true;
      v_action := 'merged';
    end loop;
  end if;

  if v_target_id is null then
    return jsonb_build_object('ok', false, 'action', 'error', 'message', 'shipment_id 를 정하지 못했습니다');
  end if;

  -- ---------------------------------------------------------------- 5-3. 품목 업서트
  -- 이미 스캔된 엑셀 품목이 있으면 주문 품목으로 갈아치우지 않는다(중복·스캔 유실 방지).
  select count(*), coalesce(sum(case when scanned_qty > 0 then 1 else 0 end), 0)
    into v_excel_rows, v_excel_scanned
    from public.shipment_items
   where shipment_id = v_target_id and item_source = 'EXCEL';

  if v_excel_scanned > 0 then
    v_keep_excel := true;
    v_warnings := v_warnings || '엑셀 품목을 이미 스캔해 주문 품목으로 바꾸지 않았습니다(중복 방지)';
    if v_action = 'unchanged' then
      v_action := 'kept_excel';
    end if;
  elsif v_excel_rows > 0 then
    delete from public.shipment_items
     where shipment_id = v_target_id and item_source = 'EXCEL';
    v_changed := true;
  end if;

  if not v_keep_excel then
    for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb))
    loop
      if coalesce(v_item->>'order_item_id', '') = '' then
        continue;
      end if;
      v_new_required := greatest(1, coalesce((v_item->>'quantity')::integer, 1));

      select required_qty into v_old_required
        from public.shipment_items
       where shipment_id = v_target_id
         and order_item_id = v_item->>'order_item_id'
         and item_source = 'ORDER_SYNC';

      insert into public.shipment_items
          (shipment_id, order_item_id, order_id, item_source, sku, raw_item_name, clean_item_name,
           required_qty, scanned_qty, is_addition, is_canceled, updated_at)
      values (v_target_id, v_item->>'order_item_id', nullif(v_item->>'order_id', ''), 'ORDER_SYNC',
              nullif(v_item->>'sku', ''), coalesce(v_item->>'raw_name', ''),
              coalesce(v_item->>'raw_name', ''), v_new_required, 0,
              coalesce((v_item->>'is_addition')::boolean, false), false, p_now)
      on conflict (shipment_id, order_item_id) where order_item_id is not null
      do update set
        -- required_qty 는 실제 주문 수량을 따른다(부분 취소로 줄면 함께 줄인다).
        -- scanned_qty 는 절대 덮어쓰지 않는다. 스캔이 더 많으면 아래에서 경고로 남긴다.
        required_qty = excluded.required_qty,
        raw_item_name = excluded.raw_item_name,
        clean_item_name = excluded.clean_item_name,
        sku = coalesce(excluded.sku, shipment_items.sku),
        order_id = coalesce(nullif(shipment_items.order_id, ''), excluded.order_id),
        is_canceled = false,
        updated_at = p_now;

      if v_old_required is not null and v_old_required <> v_new_required then
        v_changed := true;
      end if;
    end loop;

    -- 주문에서 사라진 품목(취소·반품): 스캔이 있으면 지우지 않고 표시만 한다.
    for v_item in
      select to_jsonb(i) from public.shipment_items i
       where i.shipment_id = v_target_id
         and i.item_source = 'ORDER_SYNC'
         and i.order_item_id is not null
         and (coalesce(i.order_id, '') = '' or i.order_id = any(v_order_ids))
         and not exists (
           select 1 from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) it
            where it->>'order_item_id' = i.order_item_id)
    loop
      if coalesce((v_item->>'scanned_qty')::integer, 0) > 0 then
        update public.shipment_items
           set is_canceled = true, updated_at = p_now
         where shipment_id = v_target_id and order_item_id = v_item->>'order_item_id';
        v_warnings := v_warnings || format('취소된 품목이 스캔되어 있습니다: %s — 박스에서 빼고 완료하세요',
                                          v_item->>'order_item_id');
        v_changed := true;
      else
        delete from public.shipment_items
         where shipment_id = v_target_id and order_item_id = v_item->>'order_item_id';
        v_changed := true;
      end if;
    end loop;

    select coalesce(sum(case when scanned_qty > required_qty then 1 else 0 end), 0)
      into v_scanned_over
      from public.shipment_items where shipment_id = v_target_id;
    if v_scanned_over > 0 then
      v_warnings := v_warnings || '주문 수량보다 많이 스캔된 품목이 있습니다(박스에서 빼야 합니다)';
    end if;
  end if;

  -- ---------------------------------------------------------------- 5-4. 링크 / 수취인 / 합계
  insert into public.shipment_order_links (shipment_id, store_id, order_id, link_type)
  select v_target_id, p_store_id, o,
         case when o = v_first_order then 'PRIMARY' else 'MERGED' end
    from unnest(v_order_ids) as o
   where coalesce(btrim(o), '') <> ''
  on conflict (shipment_id, store_id, order_id) do update
    set updated_at = p_now;

  update public.shipments s
     set recipient = coalesce(nullif(p_recipient, ''), s.recipient),
         recipient_phone = coalesce(nullif(p_recipient_phone, ''), s.recipient_phone),
         recipient_address = coalesce(nullif(p_recipient_address, ''), s.recipient_address),
         shipping_memo = coalesce(p_shipping_memo, ''),
         store_id = coalesce(nullif(s.store_id, ''), p_store_id),
         merge_group_key = coalesce(nullif(p_merge_group_key, ''), s.merge_group_key),
         order_no = coalesce(nullif(s.order_no, ''), v_first_order),
         awaiting_tracking = (s.tracking_no is null),
         total_qty = coalesce((select sum(i.required_qty) from public.shipment_items i
                                where i.shipment_id = v_target_id), 0),
         updated_at = p_now
   where s.shipment_id = v_target_id;

  select * into v_ship from public.shipments s where s.shipment_id = v_target_id;
  v_total := coalesce(v_ship.total_qty, 0);

  if v_action = 'unchanged' and v_changed then
    v_action := 'updated';
  end if;

  select count(*) into v_item_count from public.shipment_items where shipment_id = v_target_id;

  insert into public.sync_logs (direction, action, status, platform, store_id, order_id,
                                qty_after, message)
  values ('INTERNAL', 'SHIPMENT_SYNC', upper(v_action), p_platform, p_store_id,
          left(v_first_order, 200), v_total,
          format('shipment_id=%s tracking=%s awaiting=%s items=%s merged=%s warnings=%s',
                 v_target_id, coalesce(v_tracking, '-'), v_awaiting, v_item_count,
                 array_to_string(v_merged, ','), array_length(v_warnings, 1)));

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'shipment_id', v_target_id,
    'tracking_no', v_ship.tracking_no,
    'display_key', coalesce(v_ship.tracking_no, '미등록-' || v_target_id),
    'awaiting_tracking', v_awaiting,
    'total_qty', v_total,
    'item_count', v_item_count,
    'merged_from', to_jsonb(v_merged),
    'warnings', to_jsonb(v_warnings));
end;
$$;

-- ---------------------------------------------------------------- 3. 권한: 서버(service_role)만
-- security definer 함수다. 공개 역할(public/anon/authenticated)에는 실행 권한을 주지 않는다.
revoke all on function public.wms_sync_upsert_shipment(
  text, text, text, text, text, text, text, text, text, timestamptz, text, text[], jsonb, timestamptz
) from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format(
        'revoke all on function public.wms_sync_upsert_shipment(text, text, text, text, text, text, text, text, text, timestamptz, text, text[], jsonb, timestamptz) from %I',
        r
      );
    end if;
  end loop;
end $$;

commit;

-- =====================================================================
-- 적용 후 확인 (스테이징에서)
--   -- 0) 컬럼이 생겼는지
--   select column_name, data_type, column_default, is_nullable
--     from information_schema.columns
--    where table_name = 'shipments' and column_name in ('recipient_address', 'shipping_memo');
--   -- 1) 함수가 14인자 하나만 남았는지
--   select proname, pg_get_function_identity_arguments(oid)
--     from pg_proc where proname = 'wms_sync_upsert_shipment';
--   -- 2) 재고·금액은 그대로인지(적용 전후 비교)
--   select sum(stock) from public.products;
--   select sum(physical_qty), sum(reserved_qty) from public.inventory_balances;
--   -- 3) RLS 정책은 기존 그대로
--   select policyname, cmd, roles from pg_policies where tablename = 'shipments';
-- =====================================================================
