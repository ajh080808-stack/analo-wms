-- analo 입출고 검수 (ANALO WMS)
-- Supabase SQL Editor 에서 한 번 실행하세요. 여러 번 실행해도 안전합니다.
-- 구성: 상품/별칭/송장/품목/로그 테이블, 실시간 구독, 접근 정책, 집계 함수

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tables

create table if not exists public.products (
  sku         text primary key,
  name        text not null,
  stock       integer not null default 0,
  memo        text default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 한 SKU 에 여러 쇼핑몰 물품명(또는 바코드)을 1:N 으로 연결
create table if not exists public.product_aliases (
  id          bigserial primary key,
  alias_name  text not null unique,
  sku         text not null references public.products(sku) on delete cascade on update cascade,
  created_at  timestamptz not null default now()
);

create table if not exists public.shipments (
  tracking_no text primary key,
  recipient   text default '',
  total_qty   integer not null default 0,
  status      text not null default 'pending' check (status in ('pending', 'completed')),
  tags        text[] not null default '{}',
  batch_label text default '',
  center      text default '',
  order_no    text default '',
  completed_at timestamptz,
  created_at  timestamptz not null default now()
);

create table if not exists public.shipment_items (
  id              bigserial primary key,
  tracking_no     text not null references public.shipments(tracking_no) on delete cascade,
  raw_item_name   text not null,
  clean_item_name text,
  tag             text default '',
  sku             text references public.products(sku) on delete set null on update cascade,
  required_qty    integer not null default 1,
  scanned_qty     integer not null default 0,
  created_at      timestamptz not null default now()
);

create table if not exists public.inventory_logs (
  id           bigserial primary key,
  type         text not null check (type in ('IN', 'OUT', 'ADJUST')),
  tracking_no  text default '',
  recipient    text default '',
  sku          text,
  product_name text,
  qty_change   integer not null,
  stock_after  integer,
  note         text default '',
  created_at   timestamptz not null default now()
);

create index if not exists idx_shipment_items_tracking on public.shipment_items (tracking_no);
create index if not exists idx_shipments_status_created on public.shipments (status, created_at desc);
create index if not exists idx_shipments_created on public.shipments (created_at desc);
create index if not exists idx_inventory_logs_created on public.inventory_logs (created_at desc);
create index if not exists idx_inventory_logs_type on public.inventory_logs (type, created_at desc);
create index if not exists idx_product_aliases_sku on public.product_aliases (sku);

-- ---------------------------------------------------------------- realtime

do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['products', 'product_aliases', 'shipments', 'shipment_items', 'inventory_logs'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

alter table public.shipments replica identity full;
alter table public.shipment_items replica identity full;

-- ---------------------------------------------------------------- access
-- 사내 검수 단말용 anon 접근. 링크를 아는 사람은 읽고 쓸 수 있으므로
-- 주소를 외부에 공개하지 말고, 필요하면 직원 로그인으로 좁히세요.

alter table public.products enable row level security;
alter table public.product_aliases enable row level security;
alter table public.shipments enable row level security;
alter table public.shipment_items enable row level security;
alter table public.inventory_logs enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['products', 'product_aliases', 'shipments', 'shipment_items', 'inventory_logs'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'wms_all') then
      execute format('create policy wms_all on public.%I for all to anon, authenticated using (true) with check (true)', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- functions

-- 품목 1개 스캔: 수량 +1, 남은 품목 수와 완료 여부 반환
create or replace function public.wms_scan_item(p_tracking text, p_item_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ship public.shipments%rowtype;
  v_item public.shipment_items%rowtype;
  v_remaining integer;
begin
  select * into v_ship from public.shipments s where s.tracking_no = p_tracking for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_tracking');
  end if;
  if v_ship.status <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'already_completed');
  end if;

  select * into v_item from public.shipment_items i
   where i.id = p_item_id and i.tracking_no = p_tracking for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'item_not_found');
  end if;
  if v_item.scanned_qty >= v_item.required_qty then
    return jsonb_build_object('ok', false, 'error', 'over_qty', 'item', to_jsonb(v_item));
  end if;

  update public.shipment_items
     set scanned_qty = scanned_qty + 1
   where id = p_item_id
  returning * into v_item;

  select count(*) into v_remaining
    from public.shipment_items i
   where i.tracking_no = p_tracking and i.scanned_qty < i.required_qty;

  return jsonb_build_object(
    'ok', true,
    'item', to_jsonb(v_item),
    'remaining', v_remaining,
    'completed', v_remaining = 0
  );
end;
$$;

-- 품목 수량 직접 수정
create or replace function public.wms_set_item_qty(p_tracking text, p_item_id bigint, p_qty integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_item public.shipment_items%rowtype;
  v_remaining integer;
begin
  update public.shipment_items
     set scanned_qty = greatest(0, least(coalesce(p_qty, 0), 999))
   where id = p_item_id and tracking_no = p_tracking
  returning * into v_item;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'item_not_found');
  end if;

  select count(*) into v_remaining
    from public.shipment_items i
   where i.tracking_no = p_tracking and i.scanned_qty < i.required_qty;

  return jsonb_build_object(
    'ok', true,
    'item', to_jsonb(v_item),
    'remaining', v_remaining,
    'completed', v_remaining = 0
  );
end;
$$;

-- 출고 확정: SKU 별로 재고 차감 + OUT 로그 + 상태 완료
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
      insert into public.inventory_logs
        (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
      values
        ('OUT', p_tracking, v_ship.recipient, r.sku, r.product_name, -r.qty, v_stock, '출고 검수 완료');
    end if;
  end loop;

  update public.shipments
     set status = 'completed', completed_at = now()
   where tracking_no = p_tracking;

  return jsonb_build_object('ok', true, 'tracking_no', p_tracking);
end;
$$;

-- 입고
create or replace function public.wms_receive(p_sku text, p_qty integer, p_note text default '입고')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_stock integer;
  v_name text;
begin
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

  insert into public.inventory_logs
    (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
  values
    ('IN', '', '', p_sku, v_name, p_qty, v_stock, coalesce(nullif(p_note, ''), '입고'));

  return jsonb_build_object('ok', true, 'stock', v_stock, 'product_name', v_name);
end;
$$;

-- 재고 실사 조정 (목표 수량을 넣으면 차이만큼 로그)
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
begin
  select stock, name into v_cur, v_name from public.products where sku = p_sku for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_sku');
  end if;

  v_diff := coalesce(p_new_stock, 0) - coalesce(v_cur, 0);
  if v_diff = 0 then
    return jsonb_build_object('ok', true, 'stock', v_cur, 'unchanged', true);
  end if;

  update public.products set stock = p_new_stock, updated_at = now() where sku = p_sku;

  insert into public.inventory_logs
    (type, tracking_no, recipient, sku, product_name, qty_change, stock_after, note)
  values
    ('ADJUST', '', '', p_sku, v_name, v_diff, p_new_stock, coalesce(nullif(p_note, ''), '재고 실사 조정'));

  return jsonb_build_object('ok', true, 'stock', p_new_stock, 'changed', v_diff);
end;
$$;

-- 명세 일괄 등록 (같은 운송장이 대기중이면 교체, 완료면 건너뜀)
create or replace function public.wms_import_batch(p_batch text, p_shipments jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  e jsonb;
  it jsonb;
  v_tr text;
  v_status text;
  v_tags text[];
  v_imported integer := 0;
  v_updated integer := 0;
  v_skipped integer := 0;
  v_skipped_list jsonb := '[]'::jsonb;
begin
  for e in select * from jsonb_array_elements(coalesce(p_shipments, '[]'::jsonb)) loop
    v_tr := trim(coalesce(e->>'tracking_no', ''));
    if v_tr = '' then
      continue;
    end if;

    select s.status into v_status from public.shipments s where s.tracking_no = v_tr;

    if v_status = 'completed' then
      v_skipped := v_skipped + 1;
      v_skipped_list := v_skipped_list || jsonb_build_object('tracking_no', v_tr, 'reason', '이미 출고 완료');
      continue;
    end if;

    v_tags := coalesce(
      (select array_agg(value) from jsonb_array_elements_text(coalesce(e->'tags', '[]'::jsonb))),
      '{}'::text[]
    );

    if v_status is null then
      v_imported := v_imported + 1;
    else
      v_updated := v_updated + 1;
      delete from public.shipments where tracking_no = v_tr;
    end if;

    insert into public.shipments
      (tracking_no, recipient, total_qty, status, tags, batch_label, center, order_no)
    values
      (v_tr,
       coalesce(e->>'recipient', ''),
       coalesce((e->>'total_qty')::integer, 0),
       'pending',
       v_tags,
       coalesce(p_batch, ''),
       coalesce(e->>'center', ''),
       coalesce(e->>'order_no', ''));

    for it in select * from jsonb_array_elements(coalesce(e->'items', '[]'::jsonb)) loop
      insert into public.shipment_items
        (tracking_no, raw_item_name, clean_item_name, tag, sku, required_qty, scanned_qty)
      values
        (v_tr,
         coalesce(it->>'raw_item_name', ''),
         coalesce(it->>'clean_item_name', it->>'raw_item_name', ''),
         coalesce(it->>'tag', ''),
         nullif(it->>'sku', ''),
         coalesce((it->>'required_qty')::integer, 1),
         0);
    end loop;
  end loop;

  return jsonb_build_object(
    'imported', v_imported,
    'updated', v_updated,
    'skipped', v_skipped,
    'skippedList', v_skipped_list
  );
end;
$$;

-- 초기화: p_scope = 'data' 이면 상품은 두고 재고만 0, 'all' 이면 전부 삭제
create or replace function public.wms_reset(p_scope text default 'data')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.inventory_logs where true;
  delete from public.shipments where true;

  if p_scope = 'all' then
    delete from public.product_aliases where true;
    delete from public.products where true;
  else
    update public.products set stock = 0, updated_at = now() where true;
  end if;

  return jsonb_build_object('ok', true, 'scope', p_scope);
end;
$$;

-- ---------------------------------------------------------------- grants

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.products to anon, authenticated;
grant select, insert, update, delete on public.product_aliases to anon, authenticated;
grant select, insert, update, delete on public.shipments to anon, authenticated;
grant select, insert, update, delete on public.shipment_items to anon, authenticated;
grant select, insert, update, delete on public.inventory_logs to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

grant execute on function public.wms_scan_item(text, bigint) to anon, authenticated;
grant execute on function public.wms_set_item_qty(text, bigint, integer) to anon, authenticated;
grant execute on function public.wms_complete_shipment(text) to anon, authenticated;
grant execute on function public.wms_receive(text, integer, text) to anon, authenticated;
grant execute on function public.wms_adjust(text, integer, text) to anon, authenticated;
grant execute on function public.wms_import_batch(text, jsonb) to anon, authenticated;
grant execute on function public.wms_reset(text) to anon, authenticated;
