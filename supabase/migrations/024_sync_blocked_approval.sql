-- =====================================================================
-- analo-sync 024: 재고 동기화 급락 보류(BLOCKED) 확인·승인 (analo-wms 화면용)
-- 작성 2026-12-23. 사고: 15:33 6s 실버 32(IP-6S-32-SV) 29→8 수정이 급락 차단
--   (STOCK_DROP_BLOCK_DELTA=10, STOCK_DROP_BLOCK_FROM=5)에 걸려 3개 채널이 BLOCKED 로
--   보류됐는데 ntfy·서버 로그로만 알려 사이트 화면에는 아무 표시가 없었다.
--   또 wms_sync_release_blocked() 는 상태만 PENDING 으로 돌려 next sweep 에서
--   last_pushed_qty(29) 와 다시 비교해 또 BLOCKED 로 막는 불일치가 있었다.
--
-- 이 마이그레이션이 하는 일
--   1) stock_sync_outbox 에 사람이 승인한 1회 급락 가드 우회 기록 컬럼 3개
--      (bypass_drop_guard / bypass_approved_by / bypass_approved_at)
--   2) wms_sync_claim_outbox 가 bypass_drop_guard 를 함께 돌려준다(워커가 판정)
--   3) wms_sync_get_blocked()      : 화면용 보류 목록(리스팅별 최신 1건 요약). 활성 계정만
--   4) wms_sync_approve_blocked()  : 승인(관리자/재고 조정 권한) → 최신 BLOCKED 1건을
--      PENDING + bypass_drop_guard=true 로 풀고 오래된 BLOCKED 는 SUPERSEDED.
--      전역 설정(STOCK_DROP_BLOCK_DELTA=10 · STOCK_DROP_BLOCK_FROM=5)은 건드리지 않는다.
--   5) wms_sync_release_blocked()  : 같은 규칙(리스팅별 최신 1건 + bypass 1회)으로 보강
--
-- 재실행 안전: add column if not exists / create or replace / drop function if exists.
-- =====================================================================

begin;

-- ---------------------------------------------------------------- 1. 컬럼
alter table public.stock_sync_outbox
  add column if not exists bypass_drop_guard boolean not null default false;
alter table public.stock_sync_outbox
  add column if not exists bypass_approved_by text;
alter table public.stock_sync_outbox
  add column if not exists bypass_approved_at timestamptz;

comment on column public.stock_sync_outbox.bypass_drop_guard is
  '사람이 확인한 뒤 이번 1회만 급락 차단(STOCK_DROP_BLOCK_*)을 우회한다. 기록용으로 지우지 않는다.';
comment on column public.stock_sync_outbox.bypass_approved_by is
  '급락 보류를 승인한 사람(이메일). wms_sync_approve_blocked / wms_sync_release_blocked 가 남긴다.';
comment on column public.stock_sync_outbox.bypass_approved_at is
  '급락 보류 승인 시각.';

-- ---------------------------------------------------------------- 2. claim_outbox — bypass_drop_guard 반환
-- 반환 표가 7열 → 8열로 바뀌므로 create or replace 로는 안 된다. DROP 후 새로 만든다.
drop function if exists public.wms_sync_claim_outbox(integer);

create or replace function public.wms_sync_claim_outbox(p_limit integer default 10)
returns table (
  id bigint, listing_id bigint, sku text, target_qty integer,
  source_version bigint, reason text, attempts integer, bypass_drop_guard boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  return query
  with picked as (
    select o.id
      from public.stock_sync_outbox o
     where o.status = 'PENDING'
       and (o.next_attempt_at is null or o.next_attempt_at <= now())
       and not exists (
         select 1 from public.stock_sync_outbox n
          where n.listing_id = o.listing_id and n.status = 'PENDING' and n.id > o.id
       )
     order by o.id
     limit greatest(1, coalesce(p_limit, 10))
     for update skip locked
  ), upd as (
    update public.stock_sync_outbox o
       set status = 'IN_FLIGHT', attempts = o.attempts + 1, updated_at = now()
      from picked p
     where o.id = p.id
    returning o.id, o.listing_id, o.sku, o.target_qty, o.source_version, o.reason,
              o.attempts, o.bypass_drop_guard
  )
  select upd.id, upd.listing_id, upd.sku, upd.target_qty, upd.source_version, upd.reason,
         upd.attempts, upd.bypass_drop_guard
    from upd
   order by upd.id;
end;
$$;

revoke all on function public.wms_sync_claim_outbox(integer) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.wms_sync_claim_outbox(integer) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.wms_sync_claim_outbox(integer) from authenticated';
  end if;
end $$;

-- ---------------------------------------------------------------- 3. 화면용 보류 목록
-- 리스팅별 BLOCKED 는 여러 행(재고가 바뀔 때마다 새 행)이 쌓이므로 최신 1건만 요약한다.
--   채널에 마지막으로 보낸 수량(last_pushed_qty) → 사이트가 보내려는 수량(target_qty)
-- 활성 계정이면 누구나 볼 수 있다(로그인 직원 화면 배너·모달). 읽기만 한다.
create or replace function public.wms_sync_get_blocked()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_items jsonb;
begin
  if to_regprocedure('public.wms_is_active_user()') is not null then
    if not public.wms_is_active_user() then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'active_user');
    end if;
  end if;

  with latest as (
    select distinct on (o.listing_id)
           o.id as outbox_id, o.listing_id, o.sku, o.target_qty, o.blocked_reason,
           o.last_error, o.updated_at as blocked_at
      from public.stock_sync_outbox o
     where o.status = 'BLOCKED'
     order by o.listing_id, o.id desc
  ), cnt as (
    select o.listing_id,
           count(*)::integer as row_count,
           min(o.updated_at) as first_blocked_at
      from public.stock_sync_outbox o
     where o.status = 'BLOCKED'
     group by o.listing_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'outbox_id', l.outbox_id,
           'listing_id', l.listing_id,
           'sku', l.sku,
           'product_name', coalesce(p.name, ''),
           'option_name', coalesce(cl.option_name, ''),
           'channel_product_name', coalesce(cl.channel_product_name, ''),
           'store_id', cl.store_id,
           'platform', coalesce(a.platform, ''),
           'channel_role', cl.channel_role,
           'channel_product_no', cl.channel_product_no,
           'channel_option_id', cl.channel_option_id,
           'last_pushed_qty', cl.last_pushed_qty,
           'target_qty', l.target_qty,
           'site_stock', p.stock,
           'blocked_reason', coalesce(l.blocked_reason, l.last_error, ''),
           'blocked_at', l.blocked_at,
           'blocked_rows', c.row_count,
           'first_blocked_at', c.first_blocked_at
         ) order by l.blocked_at desc nulls last, l.listing_id), '[]'::jsonb)
    into v_items
    from latest l
    join public.channel_listings cl on cl.listing_id = l.listing_id
    left join public.channel_accounts a on a.store_id = cl.store_id
    left join public.products p on p.sku = l.sku
    left join cnt c on c.listing_id = l.listing_id;

  return jsonb_build_object(
    'ok', true,
    'count', jsonb_array_length(v_items),
    'items', v_items,
    'checked_at', now()
  );
end;
$$;

-- ---------------------------------------------------------------- 4. 보류 승인 — 확인 후 그대로 반영
-- p_listing_ids: 화면에서 사용자가 확인한 리스팅. null/빈 배열이면 BLOCKED 가 있는 전체.
-- 리스팅마다 최신 BLOCKED 1건만 PENDING + bypass_drop_guard=true 로 풀고 나머지는 SUPERSEDED.
-- 워커는 이 행을 집어 급락 가드를 이번 1회만 건너뛰고 채널에 PUT 한 뒤
-- last_pushed_qty 를 새 값으로 갱신한다(다음부터는 정상 비교).
-- 전역 차단 기준(STOCK_DROP_BLOCK_DELTA · STOCK_DROP_BLOCK_FROM)은 바꾸지 않는다.
create or replace function public.wms_sync_approve_blocked(
  p_listing_ids bigint[] default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor text;
  v_ids bigint[];
  v_lid bigint;
  v_id bigint;
  v_target integer;
  v_sku text;
  v_store text;
  v_last integer;
  v_sup integer;
  v_done integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_missing bigint[] := array[]::bigint[];
begin
  if to_regprocedure('public.wms_is_active_user()') is not null then
    if not public.wms_is_active_user() then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'active_user');
    end if;
    if to_regprocedure('public.wms_has_permission(text)') is not null then
      if not (public.wms_has_permission('is_admin')
              or public.wms_has_permission('can_adjust_stock')) then
        return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_adjust_stock');
      end if;
    end if;
  end if;

  v_actor := coalesce(nullif(auth.jwt() ->> 'email', ''), auth.uid()::text, 'unknown');

  if p_listing_ids is null or coalesce(array_length(p_listing_ids, 1), 0) = 0 then
    select coalesce(array_agg(distinct o.listing_id), array[]::bigint[])
      into v_ids
      from public.stock_sync_outbox o
     where o.status = 'BLOCKED';
  else
    select coalesce(array_agg(distinct x), array[]::bigint[])
      into v_ids
      from unnest(p_listing_ids) as t(x)
     where x is not null;
  end if;

  foreach v_lid in array v_ids loop
    v_id := null;
    select o.id, o.target_qty, o.sku, l.store_id, l.last_pushed_qty
      into v_id, v_target, v_sku, v_store, v_last
      from public.stock_sync_outbox o
      join public.channel_listings l on l.listing_id = o.listing_id
     where o.listing_id = v_lid
       and o.status = 'BLOCKED'
     order by o.id desc
     limit 1
     for update of o;

    if v_id is null then
      v_missing := array_append(v_missing, v_lid);
      continue;
    end if;

    update public.stock_sync_outbox o
       set status = 'SUPERSEDED', updated_at = now()
     where o.listing_id = v_lid
       and o.status = 'BLOCKED'
       and o.id < v_id;
    get diagnostics v_sup = row_count;

    update public.stock_sync_outbox
       set status = 'PENDING',
           bypass_drop_guard = true,
           bypass_approved_by = v_actor,
           bypass_approved_at = now(),
           next_attempt_at = null,
           last_error = '급락 보류 해제 — 사람 확인 후 1회 그대로 반영',
           updated_at = now()
     where id = v_id;

    v_done := v_done + 1;
    v_items := v_items || jsonb_build_object(
      'listing_id', v_lid,
      'outbox_id', v_id,
      'sku', v_sku,
      'store_id', v_store,
      'from_qty', v_last,
      'to_qty', v_target,
      'superseded', coalesce(v_sup, 0)
    );
  end loop;

  if v_done > 0 then
    insert into public.sync_logs (direction, action, status, message)
    values ('SYSTEM', 'APPROVE_BLOCKED', 'OK',
            coalesce(v_actor, 'unknown') || ' — 재고 동기화 보류 ' || v_done ||
            '건을 확인 후 그대로 반영(PENDING + 급락 가드 1회 우회): ' || v_items::text);
  end if;

  return jsonb_build_object(
    'ok', true,
    'approved', v_done,
    'items', v_items,
    'missing', to_jsonb(v_missing),
    'approved_by', v_actor
  );
end;
$$;

-- ---------------------------------------------------------------- 5. wms_sync_release_blocked 보강
-- 운영 스크립트용 기존 경로. 상태만 PENDING 으로 돌리면 워커가 같은 last_pushed_qty 와
-- 다시 비교해 또 BLOCKED 로 막던 문제를 고친다 — 승인과 같은 규칙(리스팅별 최신 1건 +
-- bypass_drop_guard=true 1회 우회)으로 푼다.
create or replace function public.wms_sync_release_blocked(p_limit integer default 200)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n integer;
begin
  with latest as (
    select distinct on (o.listing_id) o.id, o.listing_id
      from public.stock_sync_outbox o
     where o.status = 'BLOCKED'
     order by o.listing_id, o.id desc
  ), picked as (
    select l.id, l.listing_id
      from latest l
     order by l.id
     limit greatest(1, coalesce(p_limit, 200))
  ), sup as (
    update public.stock_sync_outbox o
       set status = 'SUPERSEDED', updated_at = now()
      from picked p
     where o.listing_id = p.listing_id
       and o.status = 'BLOCKED'
       and o.id < p.id
    returning 1
  ), upd as (
    update public.stock_sync_outbox o
       set status = 'PENDING',
           bypass_drop_guard = true,
           bypass_approved_by = 'wms_sync_release_blocked',
           bypass_approved_at = now(),
           next_attempt_at = null,
           last_error = 'BLOCKED 해제(사람 확인 — 1회 그대로 반영)',
           updated_at = now()
      from picked p
     where o.id = p.id
    returning 1
  )
  select count(*) into n from upd;

  insert into public.sync_logs (direction, action, status, message)
  values ('SYSTEM', 'RELEASE_BLOCKED', 'OK',
          coalesce(n, 0) || '건을 다시 PENDING 으로 돌렸습니다(급락 가드 1회 우회)');

  return coalesce(n, 0);
end;
$$;

-- ---------------------------------------------------------------- 6. 권한
-- 화면(authenticated)은 새 조회·승인 RPC 두 개만 실행할 수 있다.
revoke all on function public.wms_sync_get_blocked() from public;
revoke all on function public.wms_sync_approve_blocked(bigint[]) from public;
revoke all on function public.wms_sync_release_blocked(integer) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.wms_sync_get_blocked() from anon';
    execute 'revoke all on function public.wms_sync_approve_blocked(bigint[]) from anon';
    execute 'revoke all on function public.wms_sync_release_blocked(integer) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.wms_sync_get_blocked() to authenticated';
    execute 'grant execute on function public.wms_sync_approve_blocked(bigint[]) to authenticated';
    execute 'revoke all on function public.wms_sync_release_blocked(integer) from authenticated';
  end if;
end $$;

commit;

-- =====================================================================
-- 적용 후 확인 (스테이징/운영 읽기 전용)
--   select column_name from information_schema.columns
--    where table_name='stock_sync_outbox'
--      and column_name in ('bypass_drop_guard','bypass_approved_by','bypass_approved_at');  -- 3행
--   select pg_get_function_identity_arguments(oid) from pg_proc
--    where proname in ('wms_sync_claim_outbox','wms_sync_get_blocked','wms_sync_approve_blocked');
--   -- blocked 0건이면: select public.wms_sync_get_blocked();  -- {"ok": true, "count": 0, ...}
--   -- 재고·금액 불변: select sum(stock) from public.products; (적용 전과 동일)
--   -- anon 은 실행 권한 없음, authenticated 는 get_blocked/approve_blocked 만
-- =====================================================================
