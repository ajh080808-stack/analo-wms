-- analo 입출고 검수 (ANALO WMS)
-- 002 : 사내 로그인 필수, 아이디별 권한(RBAC), DB 잠금(RLS)
--
-- Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
-- 이 파일은 products / product_aliases 의 데이터와 재고 수량을 건드리지 않습니다.
-- (테이블 정의, 정책, 함수, 트리거만 다룹니다.)

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- 1. 권한 테이블

create table if not exists public.user_permissions (
  user_id             uuid primary key references auth.users(id) on delete cascade,
  email               text not null unique,
  display_name        text,
  is_admin            boolean not null default false,   -- 계정/권한 관리
  can_outbound        boolean not null default true,    -- 출고 검수
  can_inbound         boolean not null default true,    -- 입고 처리
  can_print_label     boolean not null default true,    -- 바코드/QR 라벨 출력
  can_adjust_stock    boolean not null default false,   -- 재고 수량 직접 수정 및 초기화
  can_manage_products boolean not null default false,   -- 상품/별칭 추가, 수정, 삭제
  is_active           boolean not null default true,    -- 퇴사자 즉시 차단
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists idx_user_permissions_email on public.user_permissions (lower(email));
create index if not exists idx_user_permissions_admin on public.user_permissions (is_admin, is_active);

comment on table public.user_permissions is 'analo-wms 직원 계정별 권한. 관리자(is_admin)만 고칠 수 있습니다.';

alter table public.user_permissions enable row level security;

-- ---------------------------------------------------------------- 2. 권한 판정 함수
-- security definer 로 두어 정책 안에서 자기 테이블을 다시 읽을 때 재귀하지 않게 한다.
-- 호출자(auth.uid())의 권한만 돌려주므로 anon 에게 열어 두어도 안전하다.

create or replace function public.wms_is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.user_permissions p
     where p.user_id = auth.uid() and p.is_active
  );
$fn$;

create or replace function public.wms_has_permission(p_perm text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce((
    select case p_perm
             when 'is_admin'            then p.is_admin
             when 'can_outbound'        then p.can_outbound
             when 'can_inbound'         then p.can_inbound
             when 'can_print_label'     then p.can_print_label
             when 'can_adjust_stock'    then p.can_adjust_stock
             when 'can_manage_products' then p.can_manage_products
             else false
           end
      from public.user_permissions p
     where p.user_id = auth.uid() and p.is_active
  ), false);
$fn$;

-- ---------------------------------------------------------------- 3. 기존 전체 허용 정책 제거

drop policy if exists wms_all on public.products;
drop policy if exists wms_all on public.product_aliases;
drop policy if exists wms_all on public.shipments;
drop policy if exists wms_all on public.shipment_items;
drop policy if exists wms_all on public.inventory_logs;

drop policy if exists wms_read on public.products;
drop policy if exists wms_insert on public.products;
drop policy if exists wms_update on public.products;
drop policy if exists wms_delete on public.products;

drop policy if exists wms_read on public.product_aliases;
drop policy if exists wms_insert on public.product_aliases;
drop policy if exists wms_update on public.product_aliases;
drop policy if exists wms_delete on public.product_aliases;

drop policy if exists wms_read on public.shipments;
drop policy if exists wms_insert on public.shipments;
drop policy if exists wms_update on public.shipments;
drop policy if exists wms_delete on public.shipments;

drop policy if exists wms_read on public.shipment_items;
drop policy if exists wms_insert on public.shipment_items;
drop policy if exists wms_update on public.shipment_items;
drop policy if exists wms_delete on public.shipment_items;

drop policy if exists wms_read on public.inventory_logs;
drop policy if exists wms_insert on public.inventory_logs;
drop policy if exists wms_update on public.inventory_logs;
drop policy if exists wms_delete on public.inventory_logs;

drop policy if exists perm_read_self on public.user_permissions;
drop policy if exists perm_read_admin on public.user_permissions;
drop policy if exists perm_insert_admin on public.user_permissions;
drop policy if exists perm_update_admin on public.user_permissions;
drop policy if exists perm_delete_admin on public.user_permissions;

-- ---------------------------------------------------------------- 4. 잠금 규칙
-- 읽기: 활성 계정이면 조회 가능 (앱 화면 구성에 상품/송장/내역이 모두 필요하다)
-- 쓰기: 업무별 권한을 DB 에서 직접 검사한다
-- anon 은 어떤 테이블에도 권한이 없다 (아래 5번에서 grant 회수)

alter table public.products        enable row level security;
alter table public.product_aliases enable row level security;
alter table public.shipments       enable row level security;
alter table public.shipment_items  enable row level security;
alter table public.inventory_logs  enable row level security;

-- products
create policy wms_read on public.products for select to authenticated
  using (public.wms_is_active_user());
create policy wms_insert on public.products for insert to authenticated
  with check (public.wms_has_permission('can_manage_products'));
create policy wms_update on public.products for update to authenticated
  using (public.wms_has_permission('can_manage_products'))
  with check (public.wms_has_permission('can_manage_products'));
create policy wms_delete on public.products for delete to authenticated
  using (public.wms_has_permission('can_manage_products'));

-- product_aliases : 명세 매핑(출고 업무)에서도 별칭을 새로 만들기 때문에 출고 권한도 인정한다
create policy wms_read on public.product_aliases for select to authenticated
  using (public.wms_is_active_user());
create policy wms_insert on public.product_aliases for insert to authenticated
  with check (public.wms_has_permission('can_manage_products') or public.wms_has_permission('can_outbound'));
create policy wms_update on public.product_aliases for update to authenticated
  using (public.wms_has_permission('can_manage_products') or public.wms_has_permission('can_outbound'))
  with check (public.wms_has_permission('can_manage_products') or public.wms_has_permission('can_outbound'));
create policy wms_delete on public.product_aliases for delete to authenticated
  using (public.wms_has_permission('can_manage_products'));

-- shipments
create policy wms_read on public.shipments for select to authenticated
  using (public.wms_is_active_user());
create policy wms_insert on public.shipments for insert to authenticated
  with check (public.wms_has_permission('can_outbound'));
create policy wms_update on public.shipments for update to authenticated
  using (public.wms_has_permission('can_outbound'))
  with check (public.wms_has_permission('can_outbound'));
create policy wms_delete on public.shipments for delete to authenticated
  using (public.wms_has_permission('can_outbound'));

-- shipment_items
create policy wms_read on public.shipment_items for select to authenticated
  using (public.wms_is_active_user());
create policy wms_insert on public.shipment_items for insert to authenticated
  with check (public.wms_has_permission('can_outbound'));
create policy wms_update on public.shipment_items for update to authenticated
  using (public.wms_has_permission('can_outbound'))
  with check (public.wms_has_permission('can_outbound'));
create policy wms_delete on public.shipment_items for delete to authenticated
  using (public.wms_has_permission('can_outbound'));

-- inventory_logs : 조회만. 기록은 아래 SECURITY DEFINER 함수가 권한을 확인하고 남긴다.
create policy wms_read on public.inventory_logs for select to authenticated
  using (public.wms_is_active_user());

-- user_permissions : 자기 권한은 읽기, 전체 관리는 관리자만
create policy perm_read_self on public.user_permissions for select to authenticated
  using (user_id = auth.uid());
create policy perm_read_admin on public.user_permissions for select to authenticated
  using (public.wms_has_permission('is_admin'));
create policy perm_insert_admin on public.user_permissions for insert to authenticated
  with check (public.wms_has_permission('is_admin'));
create policy perm_update_admin on public.user_permissions for update to authenticated
  using (public.wms_has_permission('is_admin'))
  with check (public.wms_has_permission('is_admin'));
create policy perm_delete_admin on public.user_permissions for delete to authenticated
  using (public.wms_has_permission('is_admin'));

-- ---------------------------------------------------------------- 5. 테이블 권한(GRANT)

revoke all on public.products        from anon;
revoke all on public.product_aliases from anon;
revoke all on public.shipments       from anon;
revoke all on public.shipment_items  from anon;
revoke all on public.inventory_logs  from anon;
revoke all on public.user_permissions from anon;
revoke all on all sequences in schema public from anon;

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.products        to authenticated;
grant select, insert, update, delete on public.product_aliases to authenticated;
grant select, insert, update, delete on public.shipments       to authenticated;
grant select                         on public.inventory_logs  to authenticated;
grant select, insert, update, delete on public.user_permissions to authenticated;
grant usage, select on all sequences in schema public to authenticated;

grant execute on function public.wms_is_active_user() to anon, authenticated;
grant execute on function public.wms_has_permission(text) to anon, authenticated;

-- ---------------------------------------------------------------- 6. 업무 함수에 권한 검사 추가
-- 함수는 security definer 이므로 실행 전에 호출자의 권한을 직접 확인한다.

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
  if not public.wms_has_permission('can_outbound') then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
  end if;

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
  if not public.wms_has_permission('can_outbound') then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
  end if;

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
  if not public.wms_has_permission('can_outbound') then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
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
  if not public.wms_has_permission('can_inbound') then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_inbound');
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
  if not public.wms_has_permission('can_adjust_stock') then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock');
  end if;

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
  if not public.wms_has_permission('can_outbound') then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
  end if;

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
  if p_scope = 'all' then
    if not (public.wms_has_permission('can_adjust_stock') and public.wms_has_permission('can_manage_products')) then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock+can_manage_products');
    end if;
  else
    if not public.wms_has_permission('can_adjust_stock') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock');
    end if;
  end if;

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

revoke all on function public.wms_scan_item(text, bigint) from public, anon;
revoke all on function public.wms_set_item_qty(text, bigint, integer) from public, anon;
revoke all on function public.wms_complete_shipment(text) from public, anon;
revoke all on function public.wms_receive(text, integer, text) from public, anon;
revoke all on function public.wms_adjust(text, integer, text) from public, anon;
revoke all on function public.wms_import_batch(text, jsonb) from public, anon;
revoke all on function public.wms_reset(text) from public, anon;

grant execute on function public.wms_scan_item(text, bigint) to authenticated;
grant execute on function public.wms_set_item_qty(text, bigint, integer) to authenticated;
grant execute on function public.wms_complete_shipment(text) to authenticated;
grant execute on function public.wms_receive(text, integer, text) to authenticated;
grant execute on function public.wms_adjust(text, integer, text) to authenticated;
grant execute on function public.wms_import_batch(text, jsonb) to authenticated;
grant execute on function public.wms_reset(text) to authenticated;

-- ---------------------------------------------------------------- 7. 직원 계정 관리 (관리자 전용)

-- 관리자 화면에서 직원 계정을 만든다.
-- 관리자가 로그인한 세션 그대로 호출하며, auth.users 에 직접 넣고 이메일 확인을 건너뛴다.
-- (대시보드에서 '이메일 확인' 설정과 무관하게 바로 로그인할 수 있게 하기 위함)
create or replace function public.wms_admin_create_user(
  p_email text,
  p_password text,
  p_display_name text default '',
  p_is_admin boolean default false,
  p_can_outbound boolean default true,
  p_can_inbound boolean default true,
  p_can_print_label boolean default true,
  p_can_adjust_stock boolean default false,
  p_can_manage_products boolean default false,
  p_is_active boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, auth, pg_temp
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_pass  text := coalesce(p_password, '');
  v_name  text := nullif(trim(coalesce(p_display_name, '')), '');
  v_id    uuid := gen_random_uuid();
begin
  if not public.wms_has_permission('is_admin') then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  if v_email = '' or position('@' in v_email) < 2 then
    return jsonb_build_object('ok', false, 'error', 'bad_email');
  end if;
  if length(v_pass) < 6 then
    return jsonb_build_object('ok', false, 'error', 'weak_password');
  end if;

  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    return jsonb_build_object('ok', false, 'error', 'email_exists');
  end if;

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change, email_change_token_new, phone,
    created_at, updated_at
  ) values (
    v_id,
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    v_email,
    crypt(v_pass, gen_salt('bf', 10)),
    now(),
    jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')),
    jsonb_build_object('display_name', coalesce(v_name, split_part(v_email, '@', 1))),
    '', '', '', '', '',
    now(),
    now()
  );

  insert into auth.identities (id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at)
  values (
    gen_random_uuid(),
    v_id,
    v_id::text,
    'email',
    jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
    now(),
    now(),
    now()
  );

  insert into public.user_permissions (
    user_id, email, display_name, is_admin, can_outbound, can_inbound,
    can_print_label, can_adjust_stock, can_manage_products, is_active
  ) values (
    v_id, v_email, coalesce(v_name, split_part(v_email, '@', 1)),
    coalesce(p_is_admin, false), coalesce(p_can_outbound, true), coalesce(p_can_inbound, true),
    coalesce(p_can_print_label, true), coalesce(p_can_adjust_stock, false), coalesce(p_can_manage_products, false),
    coalesce(p_is_active, true)
  )
  on conflict (user_id) do update set
    email = excluded.email,
    display_name = excluded.display_name,
    is_admin = excluded.is_admin,
    can_outbound = excluded.can_outbound,
    can_inbound = excluded.can_inbound,
    can_print_label = excluded.can_print_label,
    can_adjust_stock = excluded.can_adjust_stock,
    can_manage_products = excluded.can_manage_products,
    is_active = excluded.is_active,
    updated_at = now();

  return jsonb_build_object('ok', true, 'user_id', v_id, 'email', v_email);
exception
  when others then
    return jsonb_build_object('ok', false, 'error', 'exception', 'message', sqlerrm);
end;
$$;

-- 관리자가 직원 비밀번호를 새로 정해 준다 (직원이 잊었을 때)
create or replace function public.wms_admin_set_password(p_user_id uuid, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, auth, pg_temp
as $$
begin
  if not public.wms_has_permission('is_admin') then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('ok', false, 'error', 'weak_password');
  end if;

  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf', 10)),
         email_confirmed_at = coalesce(email_confirmed_at, now()),
         confirmation_token = coalesce(confirmation_token, ''),
         recovery_token = coalesce(recovery_token, ''),
         email_change = coalesce(email_change, ''),
         email_change_token_new = coalesce(email_change_token_new, ''),
         phone = coalesce(phone, ''),
         updated_at = now()
   where id = p_user_id;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'user_not_found');
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

-- 로그인한 사람이 자기 비밀번호를 바꿔다 (관리자 권한 필요 없음)
create or replace function public.wms_change_my_password(p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, auth, pg_temp
as $$
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in');
  end if;
  if not public.wms_is_active_user() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if length(coalesce(p_password, '')) < 6 then
    return jsonb_build_object('ok', false, 'error', 'weak_password');
  end if;

  update auth.users
     set encrypted_password = crypt(p_password, gen_salt('bf', 10)),
         updated_at = now()
   where id = auth.uid();

  return jsonb_build_object('ok', true);
end;
$$;

-- 관리자 화면의 직원 목록 (마지막 로그인 포함)
create or replace function public.wms_admin_list_users()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_out jsonb;
begin
  if not public.wms_has_permission('is_admin') then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  select coalesce(jsonb_agg(x order by x->>'is_admin' desc, x->>'created_at'), '[]'::jsonb)
    into v_out
    from (
      select jsonb_build_object(
        'user_id', p.user_id,
        'email', p.email,
        'display_name', p.display_name,
        'is_admin', p.is_admin,
        'can_outbound', p.can_outbound,
        'can_inbound', p.can_inbound,
        'can_print_label', p.can_print_label,
        'can_adjust_stock', p.can_adjust_stock,
        'can_manage_products', p.can_manage_products,
        'is_active', p.is_active,
        'created_at', p.created_at,
        'last_sign_in_at', u.last_sign_in_at,
        'confirmed', (u.email_confirmed_at is not null)
      ) as x
        from public.user_permissions p
        left join auth.users u on u.id = p.user_id
    ) s;

  return jsonb_build_object('ok', true, 'users', v_out);
end;
$$;

revoke all on function public.wms_admin_create_user(text, text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean) from public, anon;
revoke all on function public.wms_admin_set_password(uuid, text) from public, anon;
revoke all on function public.wms_change_my_password(text) from public, anon;
revoke all on function public.wms_admin_list_users() from public, anon;

grant execute on function public.wms_admin_create_user(text, text, text, boolean, boolean, boolean, boolean, boolean, boolean, boolean) to authenticated;
grant execute on function public.wms_admin_set_password(uuid, text) to authenticated;
grant execute on function public.wms_change_my_password(text) to authenticated;
grant execute on function public.wms_admin_list_users() to authenticated;

-- ---------------------------------------------------------------- 8. 계정 생성/수정 보조 트리거

-- 새 auth 사용자는 관리자가 권한을 켜기 전까지 '비활성 + 권한 없음'으로 시작한다.
-- (관리자 화면에서 만든 계정은 바로 이어서 고른 권한으로 덮어쓴다.)
create or replace function public.wms_on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.user_permissions (
    user_id, email, display_name, is_admin, can_outbound, can_inbound,
    can_print_label, can_adjust_stock, can_manage_products, is_active
  ) values (
    new.id,
    lower(coalesce(new.email, new.id::text)),
    coalesce(new.raw_user_meta_data->>'display_name', split_part(coalesce(new.email, 'user'), '@', 1)),
    false, false, false, false, false, false, false
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists wms_on_auth_user_created on auth.users;
create trigger wms_on_auth_user_created
  after insert on auth.users
  for each row execute function public.wms_on_auth_user_created();

-- 마지막 남은 활성 관리자는 스스로를 잠그거나 지울 수 없다.
create or replace function public.wms_guard_last_admin()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    if old.is_admin and old.is_active and (not new.is_admin or not new.is_active) then
      if not exists (
        select 1 from public.user_permissions
         where is_admin and is_active and user_id <> old.user_id
      ) then
        raise exception '마지막 관리자는 비활성화하거나 관리자 권한을 뺄 수 없습니다';
      end if;
    end if;
  elsif tg_op = 'DELETE' then
    if old.is_admin and old.is_active then
      if not exists (
        select 1 from public.user_permissions
         where is_admin and is_active and user_id <> old.user_id
      ) then
        raise exception '마지막 관리자 계정은 삭제할 수 없습니다';
      end if;
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists wms_guard_last_admin on public.user_permissions;
create trigger wms_guard_last_admin
  before update or delete on public.user_permissions
  for each row execute function public.wms_guard_last_admin();

-- updated_at 자동 갱신
create or replace function public.wms_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists wms_touch_updated_at on public.user_permissions;
create trigger wms_touch_updated_at
  before update on public.user_permissions
  for each row execute function public.wms_touch_updated_at();
