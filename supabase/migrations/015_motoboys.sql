-- ════════════════════════════════════════════════════════════════
-- AVILEZ BURGUER — 015_motoboys.sql   (MÓDULO MOTOBOYS — INCREMENTAL / SEGURA)
--
-- Controle de motoboys: cadastro, plantão, vínculo automático das entregas,
-- fechamento do dia e histórico.
--
-- 100% ADITIVA:
--   • só cria tabelas/funções/policies NOVAS (prefixo motoboy_*);
--   • NÃO altera nenhuma linha de pedidos, produtos, estoque, cupons, bairros;
--   • NÃO usa DROP TABLE / TRUNCATE / DELETE em massa / reset;
--   • idempotente (if not exists / create or replace / drop policy|trigger if
--     exists — só de objetos criados AQUI).
--
-- ÚNICO PONTO DE CONTATO com o fluxo existente: um trigger AFTER na tabela
-- orders (trg_orders_motoboy_link). Ele NÃO modifica o pedido; apenas registra,
-- em motoboy_deliveries, a entrega do pedido para o motoboy de plantão quando o
-- pedido de delivery é aceito (sai de "recebido"). É blindado com EXCEPTION:
-- se algo falhar ali, a mudança de status do pedido segue normalmente.
--
-- SEGURANÇA: tudo é admin-only (reaproveita is_admin() / admin_profiles).
-- Nenhuma leitura pública. Escritas de plantão/entregas/fechamento só via
-- funções SECURITY DEFINER que exigem is_admin().
--
-- DIA OPERACIONAL: o "dia" de um plantão é a data (horário de Brasília) do
-- início do plantão, com virada às 05:00 — um plantão que começa 00:30 ainda
-- conta para o dia anterior (a noite da hamburgueria não é cortada à meia-noite).
-- ════════════════════════════════════════════════════════════════

-- ── util: dia operacional (virada 05:00, America/Sao_Paulo) ─────
create or replace function motoboy_business_date(p_ts timestamptz default now())
returns date language sql stable set search_path = public as $$
  select ((p_ts at time zone 'America/Sao_Paulo') - interval '5 hours')::date
$$;

-- ════════════════════════════════════════════════════════════════
-- 1) CADASTRO
-- ════════════════════════════════════════════════════════════════
create table if not exists motoboys (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  whatsapp    text not null,                 -- só dígitos, DDD + número (10 ou 11)
  daily_rate  numeric(10,2) not null,         -- diária própria de cada motoboy
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint motoboys_name_chk     check (length(btrim(name)) > 0),
  constraint motoboys_whatsapp_chk check (whatsapp ~ '^[1-9][0-9]9?[0-9]{8}$'),
  constraint motoboys_daily_chk    check (daily_rate >= 0)
);
-- evita cadastro duplicado acidental (mesmo WhatsApp ou mesmo nome)
create unique index if not exists uq_motoboys_whatsapp on motoboys (whatsapp);
create unique index if not exists uq_motoboys_name     on motoboys (lower(btrim(name)));

drop trigger if exists trg_motoboys_updated on motoboys;
create trigger trg_motoboys_updated before update on motoboys
  for each row execute function set_updated_at();

-- histórico básico do cadastro (quem/quando/o que mudou)
create table if not exists motoboy_history (
  id          bigint generated always as identity primary key,
  motoboy_id  uuid not null references motoboys(id) on delete cascade,
  action      text not null,                 -- criado | editado | ativado | desativado
  changes     jsonb not null default '{}',
  changed_by  uuid,
  created_at  timestamptz not null default now()
);
create index if not exists idx_motoboy_history_mb on motoboy_history (motoboy_id, created_at desc);

create or replace function motoboys_log_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare v jsonb := '{}'::jsonb; v_action text;
begin
  if tg_op = 'INSERT' then
    insert into motoboy_history(motoboy_id, action, changes, changed_by)
    values (new.id, 'criado', jsonb_build_object(
      'name', new.name, 'whatsapp', new.whatsapp, 'daily_rate', new.daily_rate, 'active', new.active), auth.uid());
    return null;
  end if;
  if new.name       is distinct from old.name       then v := v || jsonb_build_object('name',       jsonb_build_object('de', old.name,       'para', new.name)); end if;
  if new.whatsapp   is distinct from old.whatsapp   then v := v || jsonb_build_object('whatsapp',   jsonb_build_object('de', old.whatsapp,   'para', new.whatsapp)); end if;
  if new.daily_rate is distinct from old.daily_rate then v := v || jsonb_build_object('daily_rate', jsonb_build_object('de', old.daily_rate, 'para', new.daily_rate)); end if;
  if new.active     is distinct from old.active     then v := v || jsonb_build_object('active',     jsonb_build_object('de', old.active,     'para', new.active)); end if;
  if v = '{}'::jsonb then return null; end if;
  v_action := case
    when new.active is distinct from old.active and new.active then 'ativado'
    when new.active is distinct from old.active then 'desativado'
    else 'editado' end;
  insert into motoboy_history(motoboy_id, action, changes, changed_by) values (new.id, v_action, v, auth.uid());
  return null;
end $$;

drop trigger if exists trg_motoboys_history on motoboys;
create trigger trg_motoboys_history after insert or update on motoboys
  for each row execute function motoboys_log_change();

-- ════════════════════════════════════════════════════════════════
-- 2) PLANTÕES (histórico nunca sobrescrito: cada plantão é uma linha)
-- ════════════════════════════════════════════════════════════════
create table if not exists motoboy_shifts (
  id                    uuid primary key default gen_random_uuid(),
  motoboy_id            uuid not null references motoboys(id) on delete restrict,
  business_date         date not null,
  motoboy_name_snapshot text not null,
  daily_rate_snapshot   numeric(10,2) not null,  -- diária registrada no início do plantão
  started_at            timestamptz not null default now(),
  ended_at              timestamptz,
  started_by            uuid,
  ended_by              uuid,
  created_at            timestamptz not null default now(),
  constraint motoboy_shifts_period_chk check (ended_at is null or ended_at >= started_at)
);
create index if not exists idx_motoboy_shifts_date on motoboy_shifts (business_date, started_at);
create index if not exists idx_motoboy_shifts_mb   on motoboy_shifts (motoboy_id, started_at desc);
-- no máximo UM plantão aberto por vez (a operação tem um "motoboy de plantão")
create unique index if not exists uq_motoboy_shifts_one_open
  on motoboy_shifts ((ended_at is null)) where ended_at is null;

-- não deixa desativar quem está de plantão (evita plantão "órfão")
create or replace function motoboys_guard_deactivate()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.active and not new.active
     and exists (select 1 from motoboy_shifts where motoboy_id = new.id and ended_at is null) then
    raise exception 'MOTOBOY_EM_PLANTAO';
  end if;
  return new;
end $$;
drop trigger if exists trg_motoboys_guard on motoboys;
create trigger trg_motoboys_guard before update of active on motoboys
  for each row execute function motoboys_guard_deactivate();

-- ════════════════════════════════════════════════════════════════
-- 3) ENTREGAS (1 pedido = no máximo 1 entrega → sem duplicidade)
-- ════════════════════════════════════════════════════════════════
create table if not exists motoboy_deliveries (
  id               uuid primary key default gen_random_uuid(),
  order_id         uuid not null references orders(id) on delete cascade,
  motoboy_id       uuid not null references motoboys(id) on delete restrict,
  shift_id         uuid not null references motoboy_shifts(id) on delete restrict,
  business_date    date not null,
  assigned_at      timestamptz not null default now(),
  fee              numeric(10,2) not null default 0,   -- taxa DAQUELE pedido (congelada)
  order_number     text,                               -- snapshot p/ relatório
  order_status     order_status,                       -- espelho do status do pedido
  counted          boolean not null default true,      -- entra no fechamento?
  uncounted_reason text,
  uncounted_at     timestamptz,
  uncounted_by     uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint motoboy_deliveries_fee_chk check (fee >= 0)
);
create unique index if not exists uq_motoboy_deliveries_order on motoboy_deliveries (order_id);
create index if not exists idx_motoboy_deliveries_date on motoboy_deliveries (business_date, motoboy_id);
create index if not exists idx_motoboy_deliveries_shift on motoboy_deliveries (shift_id);

drop trigger if exists trg_motoboy_deliveries_updated on motoboy_deliveries;
create trigger trg_motoboy_deliveries_updated before update on motoboy_deliveries
  for each row execute function set_updated_at();

-- vínculo automático: pedido de delivery aceito + motoboy de plantão ⇒ entrega.
-- NÃO altera o pedido. Pedidos antigos nunca são reatribuídos (on conflict).
create or replace function motoboy_link_order()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_shift motoboy_shifts%rowtype;
begin
  begin
    -- mantém o espelho do status (ex.: cancelado ⇒ sai do total automaticamente)
    if tg_op = 'UPDATE' and new.status is distinct from old.status then
      update motoboy_deliveries set order_status = new.status
       where order_id = new.id and order_status is distinct from new.status;
    end if;

    if new.status in ('confirmado','producao','entrega','entregue')
       and (tg_op = 'INSERT' or old.status is distinct from new.status)
       and coalesce(new.delivery_zone_name, '') !~* 'retirada'
       and not exists (select 1 from motoboy_deliveries where order_id = new.id) then
      select * into v_shift from motoboy_shifts where ended_at is null limit 1;
      if found then
        insert into motoboy_deliveries(order_id, motoboy_id, shift_id, business_date,
                                       fee, order_number, order_status)
        values (new.id, v_shift.motoboy_id, v_shift.id, v_shift.business_date,
                greatest(coalesce(new.delivery_fee, 0), 0), new.order_number, new.status)
        on conflict (order_id) do nothing;
      end if;
    end if;
  exception when others then
    -- nunca bloqueia o pedido por causa do módulo de motoboys
    raise warning 'motoboy_link_order (%): %', new.id, sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists trg_orders_motoboy_link on orders;
create trigger trg_orders_motoboy_link after insert or update of status on orders
  for each row execute function motoboy_link_order();

-- ════════════════════════════════════════════════════════════════
-- 4) FECHAMENTOS (snapshot imutável; reabertura explícita e registrada)
-- ════════════════════════════════════════════════════════════════
create table if not exists motoboy_closures (
  id               uuid primary key default gen_random_uuid(),
  business_date    date not null,
  status           text not null default 'fechado',
  deliveries_count int  not null default 0,
  fees_total       numeric(10,2) not null default 0,
  daily_total      numeric(10,2) not null default 0,
  total_amount     numeric(10,2) not null default 0,
  closed_at        timestamptz not null default now(),
  closed_by        uuid,
  reopened_at      timestamptz,
  reopened_by      uuid,
  reopen_reason    text,
  constraint motoboy_closures_status_chk check (status in ('fechado','reaberto'))
);
-- só UM fechamento vigente por dia (os reabertos ficam como histórico)
create unique index if not exists uq_motoboy_closures_day
  on motoboy_closures (business_date) where status = 'fechado';
create index if not exists idx_motoboy_closures_date on motoboy_closures (business_date desc);

create table if not exists motoboy_closure_lines (
  id                uuid primary key default gen_random_uuid(),
  closure_id        uuid not null references motoboy_closures(id) on delete cascade,
  motoboy_id        uuid references motoboys(id) on delete set null,
  motoboy_name      text not null,
  motoboy_whatsapp  text,
  shifts            jsonb not null default '[]',
  deliveries        jsonb not null default '[]',   -- entregas daquele momento (com taxa)
  deliveries_count  int  not null default 0,
  fees_total        numeric(10,2) not null default 0,
  daily_rate        numeric(10,2) not null default 0,  -- diária daquele momento
  total             numeric(10,2) not null default 0,
  sort_order        int not null default 0
);
create index if not exists idx_motoboy_closure_lines_closure on motoboy_closure_lines (closure_id);

-- cálculo ÚNICO do dia (usado pela prévia E pelo fechamento — mesma fonte).
-- TOTAL = diária registrada + taxas das entregas contabilizadas (não canceladas).
create or replace function motoboy_compute_lines(p_date date)
returns jsonb language sql stable set search_path = public as $$
  with mb as (
    select s.motoboy_id,
           min(s.started_at) as first_start,
           (array_agg(s.daily_rate_snapshot   order by s.started_at))[1] as daily_rate,
           (array_agg(s.motoboy_name_snapshot order by s.started_at))[1] as name_snap,
           jsonb_agg(jsonb_build_object('id', s.id, 'started_at', s.started_at, 'ended_at', s.ended_at)
                     order by s.started_at) as shifts
      from motoboy_shifts s
     where s.business_date = p_date
     group by s.motoboy_id
  ), dbase as (
    select d.*, o.customer_name, o.customer_phone, o.address_snapshot, o.delivery_zone_name,
           o.total as order_total, o.payment_method, o.change_for,
           a.street, a.number, a.complement, a.reference,
           coalesce(o.status, d.order_status) as cur_status,
           (d.counted and coalesce(o.status, d.order_status) is distinct from 'cancelado'::order_status) as effective
      from motoboy_deliveries d
      left join orders o on o.id = d.order_id
      left join customer_addresses a on a.id = o.address_id
     where d.business_date = p_date
  ), dl as (
    select motoboy_id,
           jsonb_agg(jsonb_build_object(
             'id', id, 'order_id', order_id, 'order_number', order_number,
             'assigned_at', assigned_at, 'fee', fee, 'counted', counted,
             'order_status', cur_status, 'effective', effective,
             'uncounted_reason', uncounted_reason,
             'customer_name', customer_name, 'customer_phone', customer_phone,
             'street', street, 'number', number, 'complement', complement, 'reference', reference,
             'address_snapshot', address_snapshot, 'zone', delivery_zone_name,
             'order_total', order_total, 'payment_method', payment_method, 'change_for', change_for
           ) order by assigned_at) as deliveries,
           count(*) filter (where effective)::int as cnt,
           coalesce(sum(fee) filter (where effective), 0) as fees
      from dbase group by motoboy_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'motoboy_id', mb.motoboy_id,
           'name', mb.name_snap,
           'whatsapp', m.whatsapp,
           'shifts', mb.shifts,
           'daily_rate', mb.daily_rate,
           'deliveries', coalesce(dl.deliveries, '[]'::jsonb),
           'deliveries_count', coalesce(dl.cnt, 0),
           'fees_total', coalesce(dl.fees, 0),
           'total', mb.daily_rate + coalesce(dl.fees, 0)
         ) order by mb.first_start), '[]'::jsonb)
    from mb
    left join dl on dl.motoboy_id = mb.motoboy_id
    left join motoboys m on m.id = mb.motoboy_id
$$;

-- resumo de um dia: se fechado, devolve o SNAPSHOT (nunca recalcula);
-- se aberto, devolve a prévia calculada agora.
create or replace function motoboy_day_summary(p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c motoboy_closures%rowtype; v_lines jsonb; v_reopens int;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select count(*) into v_reopens from motoboy_closures where business_date = p_date and status = 'reaberto';

  select * into c from motoboy_closures where business_date = p_date and status = 'fechado';
  if found then
    select coalesce(jsonb_agg(jsonb_build_object(
             'motoboy_id', l.motoboy_id, 'name', l.motoboy_name, 'whatsapp', l.motoboy_whatsapp,
             'shifts', l.shifts, 'daily_rate', l.daily_rate, 'deliveries', l.deliveries,
             'deliveries_count', l.deliveries_count, 'fees_total', l.fees_total, 'total', l.total
           ) order by l.sort_order), '[]'::jsonb)
      into v_lines from motoboy_closure_lines l where l.closure_id = c.id;
    return jsonb_build_object(
      'date', p_date, 'closed', true, 'lines', v_lines,
      'deliveries_count', c.deliveries_count, 'fees_total', c.fees_total,
      'daily_total', c.daily_total, 'total', c.total_amount,
      'closed_at', c.closed_at, 'closure_id', c.id,
      'has_open_shift', false, 'reopen_count', v_reopens);
  end if;

  v_lines := motoboy_compute_lines(p_date);
  return jsonb_build_object(
    'date', p_date, 'closed', false, 'lines', v_lines,
    'deliveries_count', (select coalesce(sum((l->>'deliveries_count')::int), 0) from jsonb_array_elements(v_lines) l),
    'fees_total',       (select coalesce(sum((l->>'fees_total')::numeric), 0) from jsonb_array_elements(v_lines) l),
    'daily_total',      (select coalesce(sum((l->>'daily_rate')::numeric), 0) from jsonb_array_elements(v_lines) l),
    'total',            (select coalesce(sum((l->>'total')::numeric), 0) from jsonb_array_elements(v_lines) l),
    'closed_at', null, 'closure_id', null,
    'has_open_shift', exists(select 1 from motoboy_shifts where business_date = p_date and ended_at is null),
    'reopen_count', v_reopens);
end $$;

-- lista de dias de um período (histórico)
create or replace function motoboy_days_overview(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare d date; r jsonb := '[]'::jsonb; s jsonb;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'PERIODO_INVALIDO'; end if;
  if p_to - p_from > 400 then raise exception 'PERIODO_MUITO_LONGO'; end if;
  for d in select distinct business_date from motoboy_shifts
            where business_date between p_from and p_to order by business_date desc loop
    s := motoboy_day_summary(d);
    r := r || jsonb_build_array(jsonb_build_object(
      'date', d, 'closed', s->'closed', 'total', s->'total', 'fees_total', s->'fees_total',
      'deliveries_count', s->'deliveries_count', 'reopen_count', s->'reopen_count',
      'has_open_shift', s->'has_open_shift',
      'motoboys', (select coalesce(jsonb_agg(l->>'name'), '[]'::jsonb) from jsonb_array_elements(s->'lines') l)));
  end loop;
  return r;
end $$;

-- ════════════════════════════════════════════════════════════════
-- 5) AÇÕES (todas exigem admin)
-- ════════════════════════════════════════════════════════════════

-- iniciar plantão
create or replace function motoboy_start_shift(p_motoboy_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m motoboys%rowtype; v_date date := motoboy_business_date(now()); v motoboy_shifts%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into m from motoboys where id = p_motoboy_id for share;
  if not found then raise exception 'MOTOBOY_NAO_ENCONTRADO'; end if;
  if not m.active then raise exception 'MOTOBOY_INATIVO'; end if;
  if exists (select 1 from motoboy_closures where business_date = v_date and status = 'fechado') then
    raise exception 'DIA_FECHADO';
  end if;
  if exists (select 1 from motoboy_shifts where ended_at is null) then
    raise exception 'PLANTAO_JA_ABERTO';
  end if;
  begin
    insert into motoboy_shifts(motoboy_id, business_date, motoboy_name_snapshot, daily_rate_snapshot, started_by)
    values (m.id, v_date, m.name, m.daily_rate, auth.uid())
    returning * into v;
  exception when unique_violation then
    raise exception 'PLANTAO_JA_ABERTO';
  end;
  return to_jsonb(v);
end $$;

-- encerrar plantão (pelo id, para não encerrar o plantão errado com a tela desatualizada)
create or replace function motoboy_end_shift(p_shift_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v motoboy_shifts%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  update motoboy_shifts set ended_at = now(), ended_by = auth.uid()
   where id = p_shift_id and ended_at is null
  returning * into v;
  if not found then raise exception 'PLANTAO_NAO_ABERTO'; end if;
  return to_jsonb(v);
end $$;

-- trocar motoboy: encerra o atual e inicia o novo no MESMO instante (atômico)
create or replace function motoboy_switch_shift(p_current_shift_id uuid, p_motoboy_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m motoboys%rowtype; cur motoboy_shifts%rowtype; v motoboy_shifts%rowtype;
        v_now timestamptz := now(); v_date date := motoboy_business_date(now());
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into m from motoboys where id = p_motoboy_id for share;
  if not found then raise exception 'MOTOBOY_NAO_ENCONTRADO'; end if;
  if not m.active then raise exception 'MOTOBOY_INATIVO'; end if;
  select * into cur from motoboy_shifts where id = p_current_shift_id and ended_at is null for update;
  if not found then raise exception 'PLANTAO_NAO_ABERTO'; end if;
  if cur.motoboy_id = m.id then raise exception 'MESMO_MOTOBOY'; end if;
  if exists (select 1 from motoboy_closures where business_date = v_date and status = 'fechado') then
    raise exception 'DIA_FECHADO';
  end if;
  update motoboy_shifts set ended_at = v_now, ended_by = auth.uid() where id = cur.id;
  insert into motoboy_shifts(motoboy_id, business_date, motoboy_name_snapshot, daily_rate_snapshot, started_at, started_by)
  values (m.id, v_date, m.name, m.daily_rate, v_now, auth.uid())
  returning * into v;
  return to_jsonb(v);
end $$;

-- retirar/devolver uma entrega do fechamento (NUNCA apaga o pedido)
create or replace function motoboy_set_delivery_counted(p_delivery_id uuid, p_counted boolean, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d motoboy_deliveries%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into d from motoboy_deliveries where id = p_delivery_id for update;
  if not found then raise exception 'ENTREGA_NAO_ENCONTRADA'; end if;
  if exists (select 1 from motoboy_closures where business_date = d.business_date and status = 'fechado') then
    raise exception 'DIA_FECHADO';
  end if;
  update motoboy_deliveries set
    counted          = coalesce(p_counted, true),
    uncounted_reason = case when coalesce(p_counted, true) then null else nullif(btrim(coalesce(p_reason, '')), '') end,
    uncounted_at     = case when coalesce(p_counted, true) then null else now() end,
    uncounted_by     = case when coalesce(p_counted, true) then null else auth.uid() end
  where id = d.id
  returning * into d;
  return to_jsonb(d);
end $$;

-- fechar o dia: grava o SNAPSHOT (diária e taxas daquele momento)
create or replace function motoboy_close_day(p_date date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_lines jsonb; v_id uuid;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_date is null then raise exception 'DATA_INVALIDA'; end if;
  perform pg_advisory_xact_lock(hashtext('motoboy_close_day'), p_date - date '2000-01-01');
  if exists (select 1 from motoboy_closures where business_date = p_date and status = 'fechado') then
    raise exception 'DIA_JA_FECHADO';
  end if;
  if exists (select 1 from motoboy_shifts where business_date = p_date and ended_at is null) then
    raise exception 'PLANTAO_EM_ABERTO';
  end if;
  v_lines := motoboy_compute_lines(p_date);
  if jsonb_array_length(v_lines) = 0 then raise exception 'SEM_PLANTOES'; end if;

  insert into motoboy_closures(business_date, deliveries_count, fees_total, daily_total, total_amount, closed_by)
  select p_date,
         coalesce(sum((l->>'deliveries_count')::int), 0),
         coalesce(sum((l->>'fees_total')::numeric), 0),
         coalesce(sum((l->>'daily_rate')::numeric), 0),
         coalesce(sum((l->>'total')::numeric), 0),
         auth.uid()
    from jsonb_array_elements(v_lines) l
  returning id into v_id;

  insert into motoboy_closure_lines(closure_id, motoboy_id, motoboy_name, motoboy_whatsapp, shifts, deliveries,
                                    deliveries_count, fees_total, daily_rate, total, sort_order)
  select v_id, (l->>'motoboy_id')::uuid, l->>'name', l->>'whatsapp', l->'shifts', l->'deliveries',
         (l->>'deliveries_count')::int, (l->>'fees_total')::numeric, (l->>'daily_rate')::numeric,
         (l->>'total')::numeric, (ord - 1)::int
    from jsonb_array_elements(v_lines) with ordinality as t(l, ord);

  return motoboy_day_summary(p_date);
end $$;

-- reabrir um dia fechado (ação explícita, com motivo; o fechamento antigo fica no histórico)
create or replace function motoboy_reopen_day(p_date date, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  update motoboy_closures
     set status = 'reaberto', reopened_at = now(), reopened_by = auth.uid(), reopen_reason = btrim(p_reason)
   where business_date = p_date and status = 'fechado';
  if not found then raise exception 'DIA_NAO_FECHADO'; end if;
  return motoboy_day_summary(p_date);
end $$;

-- ════════════════════════════════════════════════════════════════
-- 6) RLS — SOMENTE admin. Sem leitura pública em NENHUMA tabela.
--    Cadastro: admin lê/escreve direto. Demais: admin só LÊ; escrita só
--    pelas funções acima (regras de negócio garantidas no banco).
-- ════════════════════════════════════════════════════════════════
alter table motoboys              enable row level security;
alter table motoboy_history       enable row level security;
alter table motoboy_shifts        enable row level security;
alter table motoboy_deliveries    enable row level security;
alter table motoboy_closures      enable row level security;
alter table motoboy_closure_lines enable row level security;

drop policy if exists motoboys_admin_all on motoboys;
create policy motoboys_admin_all on motoboys
  for all using (is_admin()) with check (is_admin());

drop policy if exists motoboy_history_admin_read on motoboy_history;
create policy motoboy_history_admin_read on motoboy_history for select using (is_admin());

drop policy if exists motoboy_shifts_admin_read on motoboy_shifts;
create policy motoboy_shifts_admin_read on motoboy_shifts for select using (is_admin());

drop policy if exists motoboy_deliveries_admin_read on motoboy_deliveries;
create policy motoboy_deliveries_admin_read on motoboy_deliveries for select using (is_admin());

drop policy if exists motoboy_closures_admin_read on motoboy_closures;
create policy motoboy_closures_admin_read on motoboy_closures for select using (is_admin());

drop policy if exists motoboy_closure_lines_admin_read on motoboy_closure_lines;
create policy motoboy_closure_lines_admin_read on motoboy_closure_lines for select using (is_admin());

-- ── permissões das funções ─────────────────────────────────────
revoke all on function motoboy_compute_lines(date)        from public, anon, authenticated;
revoke all on function motoboy_link_order()                from public, anon, authenticated;
revoke all on function motoboys_log_change()               from public, anon, authenticated;
revoke all on function motoboys_guard_deactivate()         from public, anon, authenticated;

revoke all on function motoboy_day_summary(date)                          from public, anon;
revoke all on function motoboy_days_overview(date, date)                  from public, anon;
revoke all on function motoboy_start_shift(uuid)                          from public, anon;
revoke all on function motoboy_end_shift(uuid)                            from public, anon;
revoke all on function motoboy_switch_shift(uuid, uuid)                   from public, anon;
revoke all on function motoboy_set_delivery_counted(uuid, boolean, text)  from public, anon;
revoke all on function motoboy_close_day(date)                            from public, anon;
revoke all on function motoboy_reopen_day(date, text)                     from public, anon;

grant execute on function motoboy_business_date(timestamptz)               to authenticated;
grant execute on function motoboy_day_summary(date)                         to authenticated;
grant execute on function motoboy_days_overview(date, date)                 to authenticated;
grant execute on function motoboy_start_shift(uuid)                         to authenticated;
grant execute on function motoboy_end_shift(uuid)                           to authenticated;
grant execute on function motoboy_switch_shift(uuid, uuid)                  to authenticated;
grant execute on function motoboy_set_delivery_counted(uuid, boolean, text) to authenticated;
grant execute on function motoboy_close_day(date)                           to authenticated;
grant execute on function motoboy_reopen_day(date, text)                    to authenticated;
