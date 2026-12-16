-- analo 005 : 반품 완료 확인 대기 큐 (양품 재입고 / 파손·폐기 선택)
--
-- 왜
--   발송 전 취소(CANCELED, CANCELED_BY_NOPAYMENT, 카페24 C*)는 지금처럼 자동으로 예약을 풀어
--   가용 재고를 복구한다. 그런데 이미 나간 뒤의 반품 완료(네이버 RETURNED, 카페24 R40)는
--   물건이 파손·불량일 수 있으므로 자동으로 실물 재고를 +1 하면 안 된다.
--   그래서 반품 완료가 오면 **예약을 붙들어 둔 채**(가용 재고를 움직이지 않는다) 대기 큐에 쌓고,
--   대표님이 analo-wms 화면에서 '양품(재고 +1)' / '파손·폐기(재고 유지)'를 고를 때만 재고를 움직인다.
--
-- 채널이 임의로 +1 해 둔 재고 되돌리기
--   네이버·카페24는 반품 완료 때 자기 채널 재고를 +1 해 두는 경우가 있다. 그래서 반품 완료를
--   감지한 즉시 그 SKU 의 목표 수량(=지금 가용 재고)을 Outbox 에 **강제로** 적재해 채널을 되돌린다.
--   기존 wms_sync_enqueue_targets 는 last_pushed_qty 와 같으면 건너뛰므로, 채널이 몰래 +1 한
--   경우를 잡지 못한다. 그래서 비교 없이 적재하는 wms_sync_force_push_sku 를 따로 둔다.
--
-- 재고 계산 (한 트랜잭션, wms_sync_* 와 같은 잠금 순서: 잔고 행 → 주문 원장 → 큐 행)
--   held      = 감지 시점에 주문 원장에 남아 있던 예약 수량(자동으로 풀지 않고 붙들어 둔 수량)
--   recorded  = analo-wms 에서 실제로 출고 완료된 수량(그만큼 실물이 이미 빠져 있다)
--   · 양품(restock) : physical += recorded,  reserved -= held
--       출고를 눌러 둔 건(recorded=1) → +1 되어 원상복구. 출고를 안 누른 건(recorded=0) → 실물은
--       이미 창고에 있으므로 +1 하지 않고 붙들었던 예약만 푼다(이중 계산 금지).
--   · 폐기(discard) : physical += recorded - qty, reserved -= held
--       출고를 안 누른 건은 실물이 잘못 세어져 있으므로 qty 만큼 빼서 가용 재고가 늘지 않게 한다.
--   두 경우 모두 '대표님이 고르기 전에는 가용 재고가 변하지 않는다'.
--
-- 여러 번 실행해도 안전하다(create table if not exists / create or replace function).
--
-- 적용 후 확인
--   select count(*) from public.return_review_queue where status = 'pending';
--   select public.wms_sync_health();

begin;

-- ---------------------------------------------------------------- 1. 대기 큐 표

create table if not exists public.return_review_queue (
  id                      bigserial primary key,
  store_id                text not null,
  platform                text not null,
  order_id                text not null default '',
  order_item_id           text not null default '',
  sku                     text not null,
  product_name            text not null default '',
  buyer_name              text not null default '',
  qty                     integer not null default 1,
  returned_at             timestamptz not null default now(),
  -- 감지 시점에 자동으로 풀지 않고 붙들어 둔 예약 수량(예전 동작이면 자동 해제됐을 수량)
  auto_released_qty       integer not null default 0,
  -- analo-wms 에서 실제로 출고 완료된 수량(이미 실물에서 빠져 있는 수량)
  shipped_recorded_qty    integer not null default 0,
  status                  text not null default 'pending'
                            check (status in ('pending', 'restocked', 'discarded')),
  resolved_by             text,
  resolved_at             timestamptz,
  resolved_physical_delta integer,
  resolved_reserved_delta integer,
  note                    text not null default '',
  created_at              timestamptz not null default now(),
  unique (store_id, order_id, order_item_id)
);

create index if not exists idx_return_review_pending
  on public.return_review_queue (status, returned_at desc);
create index if not exists idx_return_review_sku
  on public.return_review_queue (sku, created_at desc);

comment on table public.return_review_queue is
  '반품 완료 확인 대기. 양품이면 재고 +1, 파손·폐기면 재고 유지. analo-wms 출고 검수 화면에서 고른다.';
comment on column public.return_review_queue.auto_released_qty is
  '감지 시점에 자동 해제하지 않고 붙들어 둔 예약 수량. 폐기 선택 시 실물에서 이만큼 뺀다.';
comment on column public.return_review_queue.shipped_recorded_qty is
  'analo-wms 에서 출고 완료된 수량. 양품 선택 시 이만큼 실물을 더한다(미출고 건은 0).';

-- 실시간 구독(화면이 새 반품 건을 바로 받는다)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public'
         and tablename = 'return_review_queue'
    ) then
      alter publication supabase_realtime add table public.return_review_queue;
    end if;
  end if;
end $$;

alter table public.return_review_queue replica identity full;
alter table public.return_review_queue enable row level security;

-- 조회: 활성 계정이면 보인다(화면 구성을 위해 필요). 쓰기는 아래 함수만 한다.
drop policy if exists return_read on public.return_review_queue;
drop policy if exists return_admin_all on public.return_review_queue;
create policy return_read on public.return_review_queue for select to authenticated
  using (public.wms_is_active_user());

revoke all on table public.return_review_queue from anon;
revoke all on table public.return_review_queue from public;
grant select on table public.return_review_queue to authenticated;

-- ---------------------------------------------------------------- 2. 채널 재고 강제 전파
-- wms_sync_enqueue_targets 와 계산식은 같지만 '직전에 보낸 값과 같으면 건너뛰기'가 없다.
-- 채널이 반품 때 자체적으로 +1 해 둔 경우 last_pushed_qty 는 그대로여서 기존 함수는 건너뛴다.

create or replace function public.wms_sync_force_push_sku(
  p_sku text,
  p_reason text default 'FORCED'
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_bal public.inventory_balances%rowtype;
  r record;
  v_target integer;
  v_count integer := 0;
begin
  select * into v_bal
    from public.inventory_balances b
   where b.sku = p_sku
   order by b.warehouse_id
   limit 1;
  if not found then
    return 0;
  end if;

  -- 실사 검증 전 SKU 는 채널에 아무것도 보내지 않는다(기존 잠금장치와 같은 규칙)
  if not coalesce(v_bal.is_audited, false) then
    return 0;
  end if;

  for r in
    select l.listing_id,
           l.sales_type,
           coalesce(l.channel_buffer, a.channel_buffer, 0) as buffer,
           greatest(l.retail_floor, v_bal.retail_floor) as floor_qty
      from public.channel_listings l
      join public.channel_accounts a on a.store_id = l.store_id
     where l.sku = p_sku
       and l.sync_enabled
       and a.stock_sync_enabled
     order by l.priority, l.listing_id
  loop
    v_target := greatest(
      0,
      v_bal.physical_qty - v_bal.reserved_qty - v_bal.damaged_qty
        - case when r.sales_type = 'WHOLESALE' then r.floor_qty else 0 end
        - r.buffer
    );

    update public.stock_sync_outbox as o
       set status = 'SUPERSEDED', updated_at = now()
     where o.listing_id = r.listing_id and o.status = 'PENDING';

    insert into public.stock_sync_outbox (listing_id, sku, target_qty, source_version, reason)
    values (r.listing_id, p_sku, v_target, v_bal.version, coalesce(p_reason, 'FORCED'));

    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

-- ---------------------------------------------------------------- 3. 반품 완료 감지 → 대기 큐 적재
-- analo-sync(order poller) 가 반품 완료 상태를 만나면 부른다.
-- 이 함수는 예약/실물을 **바꾸지 않는다**. 예약은 붙들어 두고 큐에만 쌓는다.

create or replace function public.wms_sync_apply_return_event(
  p_store_id text,
  p_order_id text,
  p_order_item_id text,
  p_sku text,
  p_qty integer,
  p_status text,
  p_event_key text,
  p_event_at timestamptz,
  p_buyer_name text default '',
  p_product_name text default '',
  p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_warehouse text;
  v_platform text;
  v_bal public.inventory_balances%rowtype;
  v_held integer := 0;
  v_row_reserved integer := 0;
  v_recorded integer := 0;
  v_qty integer;
  v_inserted integer;
  v_id bigint;
  v_status text;
  v_name text;
  v_pushed integer := 0;
  v_avail integer;
begin
  if coalesce(p_sku, '') = '' then
    return jsonb_build_object('ok', false, 'queued', false, 'message', 'sku 없음');
  end if;

  select a.warehouse_id, a.platform into v_warehouse, v_platform
    from public.channel_accounts a
   where a.store_id = p_store_id;
  if v_warehouse is null then
    v_warehouse := 'WH_MAIN';
  end if;
  v_platform := coalesce(v_platform, 'UNKNOWN');

  -- (1) 원시 이벤트 기록(멱등). 같은 키가 이미 있으면 큐 상태만 돌려준다.
  insert into public.channel_order_events (store_id, order_id, order_item_id, event_type, event_key, payload, event_at)
  values (p_store_id, coalesce(p_order_id, ''), coalesce(p_order_item_id, ''),
          coalesce(p_status, ''), p_event_key, coalesce(p_payload, '{}'::jsonb),
          coalesce(p_event_at, now()))
  on conflict (store_id, event_key) do nothing;
  get diagnostics v_inserted = row_count;

  select id, status into v_id, v_status
    from public.return_review_queue q
   where q.store_id = p_store_id
     and q.order_id = coalesce(p_order_id, '')
     and q.order_item_id = coalesce(p_order_item_id, '');

  if v_inserted = 0 then
    return jsonb_build_object('ok', true, 'duplicate', true, 'queued', false,
                              'review_id', coalesce(v_id, 0),
                              'review_status', v_status,
                              'message', 'duplicate event_key');
  end if;

  -- (2) 잔고 행 확보 후 잠금
  insert into public.inventory_balances (warehouse_id, sku, physical_qty, reserved_qty, damaged_qty, retail_floor, version)
  select v_warehouse, p.sku, greatest(0, coalesce(p.stock, 0)), 0, 0, 0, 1
    from public.products p
   where p.sku = p_sku
  on conflict (warehouse_id, sku) do nothing;

  select * into v_bal
    from public.inventory_balances b
   where b.warehouse_id = v_warehouse and b.sku = p_sku
     for update;
  if not found then
    return jsonb_build_object('ok', false, 'queued', false,
                              'message', 'unknown sku ' || coalesce(p_sku, ''));
  end if;

  -- (3) 주문 원장 확보
  insert into public.processed_orders
      (store_id, order_id, order_item_id, sku, ordered_qty, reserved_qty, status, last_event_key, last_event_at)
  values (p_store_id, coalesce(p_order_id, ''), coalesce(p_order_item_id, ''), p_sku,
          greatest(0, coalesce(p_qty, 0)), 0, coalesce(p_status, ''), p_event_key,
          coalesce(p_event_at, now()))
  on conflict (store_id, order_id, order_item_id) do nothing;

  select reserved_qty into v_row_reserved
    from public.processed_orders po
   where po.store_id = p_store_id and po.order_id = coalesce(p_order_id, '')
     and po.order_item_id = coalesce(p_order_item_id, '')
     for update;
  v_row_reserved := greatest(0, coalesce(v_row_reserved, 0));

  -- (4) analo-wms 에서 실제로 출고 완료된 수량(실물이 이미 빠져 있는 수량)
  select coalesce(sum(i.required_qty), 0)::integer into v_recorded
    from public.shipment_items i
    join public.shipments s on s.shipment_id = i.shipment_id
   where i.order_id = coalesce(p_order_id, '')
     and i.order_item_id = coalesce(p_order_item_id, '')
     and s.status = 'completed'
     and not coalesce(i.is_canceled, false);

  -- 붙들고 있는 예약 = 주문 원장의 예약 − 이미 출고된 수량, 단 실제 잔고의 예약을 넘지 않는다.
  -- (출고 확정은 실물·예약을 함께 줄이므로, 그 건의 예약은 이미 소진됐다)
  v_held := greatest(0, least(v_row_reserved - v_recorded, v_bal.reserved_qty));

  v_qty := greatest(1, coalesce(p_qty, 1));

  select coalesce(p.name, nullif(p_product_name, ''), p_sku) into v_name
    from public.products p
   where p.sku = p_sku;
  v_name := coalesce(v_name, nullif(p_product_name, ''), p_sku);

  -- (5) 대기 큐 적재(멱등). 이미 있는 행은 건드리지 않는다.
  insert into public.return_review_queue
      (store_id, platform, order_id, order_item_id, sku, product_name, buyer_name,
       qty, returned_at, auto_released_qty, shipped_recorded_qty, note)
  values
      (p_store_id, v_platform, coalesce(p_order_id, ''), coalesce(p_order_item_id, ''),
       p_sku, v_name, coalesce(p_buyer_name, ''), v_qty,
       coalesce(p_event_at, now()), v_held, v_recorded,
       'channel_status=' || coalesce(p_status, ''))
  on conflict (store_id, order_id, order_item_id) do nothing
  returning id into v_id;
  get diagnostics v_inserted = row_count;

  if v_inserted = 0 then
    select id, status into v_id, v_status
      from public.return_review_queue q
     where q.store_id = p_store_id
       and q.order_id = coalesce(p_order_id, '')
       and q.order_item_id = coalesce(p_order_item_id, '');
  end if;

  -- (6) 주문 원장 상태만 갱신한다. 예약(reserved_qty)은 대표님이 고를 때까지 그대로 둔다.
  update public.processed_orders
     set status = coalesce(p_status, status),
         ordered_qty = greatest(ordered_qty, greatest(0, coalesce(p_qty, 0))),
         last_event_key = p_event_key,
         last_event_at = coalesce(p_event_at, now()),
         updated_at = now()
   where store_id = p_store_id and order_id = coalesce(p_order_id, '')
     and order_item_id = coalesce(p_order_item_id, '');

  -- (7) 채널이 반품 때 자체적으로 +1 해 둔 재고를 지금 가용 재고로 되돌린다.
  v_pushed := public.wms_sync_force_push_sku(p_sku, 'RETURN_COMPLETE');

  select physical_qty - reserved_qty - damaged_qty into v_avail
    from public.inventory_balances
   where warehouse_id = v_warehouse and sku = p_sku;

  insert into public.sync_logs
      (direction, action, status, platform, store_id, sku, order_id, order_item_id,
       qty_before, qty_after, delta, message)
  values ('INBOUND_ORDER', 'RETURN_REVIEW_QUEUED',
          case when v_inserted = 0 then 'WARN' else 'OK' end,
          v_platform, p_store_id, p_sku, p_order_id, p_order_item_id,
          v_bal.physical_qty, v_bal.physical_qty, 0,
          format('반품 완료(%s) → 확인 대기 #%s · 붙든 예약 %s · 출고기록 %s · 수량 %s · 채널 재전송 %s건 · 가용 %s',
                 coalesce(p_status, ''), coalesce(v_id, 0), v_held, v_recorded, v_qty, v_pushed, coalesce(v_avail, 0)));

  return jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'queued', v_inserted > 0,
    'review_id', coalesce(v_id, 0),
    'review_status', v_status,
    'held_reserved', v_held,
    'shipped_recorded', v_recorded,
    'qty', v_qty,
    'pushed', v_pushed,
    'available_qty', coalesce(v_avail, 0)
  );
end;
$$;

-- ---------------------------------------------------------------- 3-1. 대기 중인지 (예약 붙들기 유지)
-- 반품 확인 대기 중인 주문에 뒤늦게 취소·다른 상태 변경 이벤트가 와도 예약을 풀지 않게 한다.
-- (풀면 가용 재고가 늘어 채널에 거짓 +1 이 나간다. 정리는 대표님이 큐에서 고를 때 한다)

create or replace function public.wms_sync_has_pending_return(
  p_store_id text,
  p_order_id text,
  p_order_item_id text
) returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.return_review_queue q
     where q.store_id = p_store_id
       and q.order_id = coalesce(p_order_id, '')
       and q.order_item_id = coalesce(p_order_item_id, '')
       and q.status = 'pending'
  );
$$;

-- ---------------------------------------------------------------- 4. 대표님 선택 → 재고 반영
-- p_action: 'restock' (양품, 재고 +1) / 'discard' (파손·폐기, 재고 유지)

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

  update public.products
     set stock = v_bal.physical_qty, updated_at = now()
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
    'physical_delta', v_phys_delta,
    'reserved_delta', v_res_delta,
    'pushed', v_pushed
  );
end;
$$;

-- anon 은 절대 못 부른다. 로그인한 직원만.
revoke all on function public.wms_sync_force_push_sku(text, text) from public, anon;
revoke all on function public.wms_sync_apply_return_event(text, text, text, text, integer, text, text, timestamptz, text, text, jsonb) from public, anon;
revoke all on function public.wms_resolve_return(bigint, text) from public, anon;
revoke all on function public.wms_sync_has_pending_return(text, text, text) from public, anon;
grant execute on function public.wms_resolve_return(bigint, text) to authenticated;
-- wms_sync_apply_return_event 는 analo-sync 서버(postgres 롤)만 부른다 → authenticated 에도 열지 않는다.
-- wms_sync_force_push_sku 는 위 두 함수 안에서만 쓰인다.

commit;
