-- =====================================================================
-- analo 012 : 자동 발주확인 · 자동 취소승인 봇 설정과 처리 내역
-- 작성 2026-12-17
--
-- 왜
--   대표님 PC 의 24H 봇(tkinter)이 하던 네이버 스마트스토어 "자동 발주확인 +
--   발송 대기 주문 취소승인 + ntfy 휴대폰 알림"을 analo-sync 서버(52.79.43.204)로
--   옮기고, analo-wms 웹에서 켜고 끄며 처리 내역을 보게 한다.
--   · Q&A 문의 답변은 이 기능에 넣지 않는다.
--   · 반품(RETURN)·교환(EXCHANGE) 클레임은 절대 건드리지 않는다.
--   · 기존 재고 수량·금액·로젠 엑셀·반품 기능은 바꾸지 않는다(이 마이그레이션은
--     새 테이블 2개와 함수 1개, 권한만 만든다. 기존 테이블을 수정하지 않는다).
--
-- 기본값은 반드시 OFF
--   auto_confirm_enabled = false, auto_cancel_enabled = false (PC 봇과 충돌 방지)
--   ntfy_enabled = true
--   ntfy_topic = 'Analo_order_secret99' (기존 PC 봇과 같은 토픽)
--
-- 보안 (2026-12-17 제미나이 프로 Neon 높음 상의 반영)
--   · anon 은 두 테이블 모두 전면 차단.
--   · authenticated 는 wms_has_permission('can_outbound') 가 있을 때만 SELECT.
--   · bot_settings.ntfy_topic 은 ntfy.sh 공개 토픽이라 브라우저에 내려가면
--     누구나 구독·발행할 수 있다. 그래서 authenticated 에게는 테이블 전체가 아니라
--     아래 컬럼만 SELECT 권한을 준다(ntfy_topic 제외). 서버(analo-sync)는
--     postgres 역할로 읽으므로 영향이 없다.
--   · 설정 변경은 security definer RPC wms_set_bot_settings 하나만 쓴다.
--     authenticated 만 실행 가능(anon·public 차단), can_outbound 필수.
--     NULL 로 넘긴 항목은 바꾸지 않는다(부분 업데이트, 동시 편집 덮어쓰기 방지).
--
-- 처리 내역 상태(서버가 선점 → 호출 → 확정)
--   IN_PROGRESS(호출 전 선점) · SUCCESS · FAILED(일시 실패, 백오프 재시도)
--   FAILED_PERMANENT(영구 실패, 재시도 안 함) · SKIPPED(AUTO_CANCEL_SKIPPED)
--   부분 유니크 인덱스로 같은 주문·같은 동작의 중복 처리/알림을 원천 차단한다.
--
-- 여러 번 실행해도 안전하다(create if not exists / create or replace).
-- =====================================================================

begin;

-- ---------------------------------------------------------------- 1. 설정 (단일 행)
create table if not exists public.bot_settings (
  id integer primary key default 1 check (id = 1),
  auto_confirm_enabled boolean not null default false,
  auto_cancel_enabled boolean not null default false,
  ntfy_enabled boolean not null default true,
  ntfy_topic text not null default 'Analo_order_secret99',
  updated_at timestamptz not null default now(),
  updated_by uuid
);

comment on table public.bot_settings is
  '네이버 자동 발주확인·자동 취소승인 봇 설정(단일 행 id=1). 기본은 발주·취소 모두 OFF.';
comment on column public.bot_settings.auto_confirm_enabled is
  'true 면 PAYED + placeOrderStatus=NOT_YET 주문을 자동 발주확인한다. 기본 false(PC 봇과 충돌 방지).';
comment on column public.bot_settings.auto_cancel_enabled is
  'true 면 발송 대기(PAYED) 주문의 CANCEL/CANCEL_REQUEST 만 자동 취소승인한다. 기본 false.';
comment on column public.bot_settings.ntfy_enabled is
  'true 면 발주확인·취소승인·보류 결과를 ntfy 로 휴대폰에 알린다.';
comment on column public.bot_settings.ntfy_topic is
  'ntfy.sh 토픽 이름. ntfy.sh 는 공개 토픽이라 authenticated 에게는 SELECT 권한을 주지 않는다(서버만 읽는다).';

insert into public.bot_settings (id) values (1)
on conflict (id) do nothing;

alter table public.bot_settings enable row level security;

revoke all on table public.bot_settings from anon;
revoke all on table public.bot_settings from public;
revoke all on table public.bot_settings from authenticated;

-- ntfy_topic 만 빼고 컬럼 단위로 SELECT 허용
grant select (id, auto_confirm_enabled, auto_cancel_enabled, ntfy_enabled, updated_at, updated_by)
  on table public.bot_settings to authenticated;

drop policy if exists bot_settings_read on public.bot_settings;
create policy bot_settings_read on public.bot_settings for select to authenticated
  using (public.wms_has_permission('can_outbound'));

-- ---------------------------------------------------------------- 2. 처리 내역
create table if not exists public.bot_action_logs (
  id bigserial primary key,
  action_type text not null,
  product_order_id text not null default '',
  order_no text not null default '',
  item_summary text not null default '',
  status text not null,
  message text not null default '',
  created_at timestamptz not null default now(),
  -- 2026-12-17 제미나이 상의 반영: 재시도 백오프·알림 1회 보장용
  error_code text not null default '',
  attempt_count integer not null default 1,
  next_retry_at timestamptz,
  ntfy_sent boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint bot_action_logs_action_type_check check (
    action_type in ('AUTO_CONFIRM', 'AUTO_CANCEL', 'AUTO_CANCEL_SKIPPED', 'ERROR')
  ),
  constraint bot_action_logs_status_check check (
    status in ('IN_PROGRESS', 'SUCCESS', 'FAILED', 'FAILED_PERMANENT', 'SKIPPED')
  )
);

comment on table public.bot_action_logs is
  '자동 발주확인·취소승인 봇의 처리 내역. 서버(analo-sync)만 쓰고 웹은 can_outbound 로 읽기만 한다.';
comment on column public.bot_action_logs.action_type is
  'AUTO_CONFIRM(발주확인) | AUTO_CANCEL(취소승인) | AUTO_CANCEL_SKIPPED(승인 보류) | ERROR(봇 오류)';
comment on column public.bot_action_logs.product_order_id is
  '네이버 productOrderId. 모든 멱등 키의 기준(부분 취소는 새 productOrderId 가 파생된다).';
comment on column public.bot_action_logs.status is
  'IN_PROGRESS(선점) | SUCCESS | FAILED(일시 실패·재시도) | FAILED_PERMANENT | SKIPPED';

create unique index if not exists uq_bot_action_logs_terminal_or_active
  on public.bot_action_logs (product_order_id, action_type)
  where status in ('IN_PROGRESS', 'SUCCESS', 'FAILED_PERMANENT', 'SKIPPED');

create index if not exists idx_bot_action_logs_created_desc
  on public.bot_action_logs (created_at desc);

create index if not exists idx_bot_action_logs_action_status_created
  on public.bot_action_logs (action_type, status, created_at desc);

alter table public.bot_action_logs enable row level security;

revoke all on table public.bot_action_logs from anon;
revoke all on table public.bot_action_logs from public;
revoke all on table public.bot_action_logs from authenticated;
revoke all on sequence public.bot_action_logs_id_seq from anon;
revoke all on sequence public.bot_action_logs_id_seq from public;

grant select on table public.bot_action_logs to authenticated;

drop policy if exists bot_action_logs_read on public.bot_action_logs;
create policy bot_action_logs_read on public.bot_action_logs for select to authenticated
  using (public.wms_has_permission('can_outbound'));

-- ---------------------------------------------------------------- 3. 설정 변경 RPC
-- p_* 를 NULL 로 넘기면 그 항목은 바꾸지 않는다(켜는 스위치 하나만 부분 업데이트).
-- 반환에는 ntfy_topic 을 절대 넣지 않는다.
create or replace function public.wms_set_bot_settings(
  p_auto_confirm boolean default null,
  p_auto_cancel boolean default null,
  p_ntfy boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.bot_settings%rowtype;
begin
  if to_regprocedure('public.wms_has_permission(text)') is not null then
    if not public.wms_has_permission('can_outbound') then
      return jsonb_build_object('ok', false, 'error', 'forbidden', 'need', 'can_outbound');
    end if;
  end if;

  if p_auto_confirm is null and p_auto_cancel is null and p_ntfy is null then
    return jsonb_build_object('ok', false, 'error', 'no_change');
  end if;

  insert into public.bot_settings (id) values (1)
  on conflict (id) do nothing;

  update public.bot_settings
     set auto_confirm_enabled = coalesce(p_auto_confirm, auto_confirm_enabled),
         auto_cancel_enabled = coalesce(p_auto_cancel, auto_cancel_enabled),
         ntfy_enabled = coalesce(p_ntfy, ntfy_enabled),
         updated_at = now(),
         updated_by = auth.uid()
   where id = 1
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'auto_confirm_enabled', v_row.auto_confirm_enabled,
    'auto_cancel_enabled', v_row.auto_cancel_enabled,
    'ntfy_enabled', v_row.ntfy_enabled,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke all on function public.wms_set_bot_settings(boolean, boolean, boolean) from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function public.wms_set_bot_settings(boolean, boolean, boolean) from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.wms_set_bot_settings(boolean, boolean, boolean) to authenticated';
  end if;
end $$;

commit;

-- =====================================================================
-- 적용 후 확인
--   select id, auto_confirm_enabled, auto_cancel_enabled, ntfy_enabled from public.bot_settings;   -- 1 | f | f | t
--   select has_table_privilege('anon', 'public.bot_settings', 'select');            -- f
--   select has_column_privilege('authenticated', 'public.bot_settings', 'ntfy_topic', 'select');   -- f
--   select has_column_privilege('authenticated', 'public.bot_settings', 'auto_confirm_enabled', 'select'); -- t
--   select has_function_privilege('anon', 'public.wms_set_bot_settings(boolean,boolean,boolean)', 'execute');          -- f
--   select has_function_privilege('authenticated', 'public.wms_set_bot_settings(boolean,boolean,boolean)', 'execute'); -- t
-- =====================================================================
