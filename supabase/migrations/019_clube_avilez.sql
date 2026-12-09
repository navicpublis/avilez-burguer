-- ════════════════════════════════════════════════════════════════
-- AVILEZ BURGUER — 019_clube_avilez.sql   (CLUBE AVILEZ — INCREMENTAL / SEGURA)
--
-- Cartão Fidelidade + Indique e Ganhe, para SITE e PDV, com UMA única fonte
-- de verdade: a tabela `orders`. Toda contabilização acontece no banco, num
-- único ponto (club_sync_order), disparado por trigger em `orders` — o site e
-- o PDV passam pela MESMA lógica.
--
-- 100% ADITIVA:
--   • só cria tabelas/funções/policies NOVAS (prefixo club_*);
--   • em tabelas existentes: só um índice novo em customers e triggers novos
--     em orders (que NÃO alteram o pedido);
--   • create_order e create_pdv_sale (da 018) são redefinidos a partir de uma
--     cópia EXATA do corpo atual, com blocos "[CLUBE]" acrescentados (ver fim);
--   • NÃO apaga, NÃO altera pedidos antigos, NÃO mexe em histórico financeiro;
--   • idempotente (if not exists / create or replace / drop ... if exists só
--     de objetos criados AQUI).
--
-- REGRAS (configuráveis em club_settings):
--   • programa começa DESLIGADO; ao ativar, started_at = horário REAL da
--     ativação (nunca antes da data planejada) → nada retroativo;
--   • pedido elegível = cliente identificado + criado depois do início +
--     não cancelado + valor em produtos (subtotal − descontos, SEM taxa de
--     entrega) >= mínimo + "pago e concluído":
--        site → status Entregue;  PDV → venda paga (paid_at) ;
--   • 1 selo por pedido (unique); 10 selos fecham o cartão automaticamente e
--     geram 1 hambúrguer grátis; o próximo cartão começa do zero;
--   • indicação: só cliente NOVO (nunca teve pedido não cancelado), 1 por
--     indicado (unique), sem autoindicação; vale na 1ª compra elegível;
--     suspeitas vão para "em_analise" (revisão do admin);
--   • metas de indicação (5 → 10%, 10 → hambúrguer) concedidas 1 vez cada;
--   • cancelamento estorna selo/indicação e devolve recompensa resgatada.
-- ════════════════════════════════════════════════════════════════

-- ═════════════════════ 0) UTILITÁRIOS ═════════════════════

-- chave do telefone para o clube: só dígitos, sem +55/0 inicial
create or replace function club_phone_key(p text)
returns text language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
  if length(d) in (12, 13) and left(d, 2) = '55' then d := substr(d, 3); end if;
  d := ltrim(d, '0');
  return nullif(d, '');
end $$;

-- busca rápida de cliente pela chave do telefone (índice novo, não destrutivo)
create index if not exists idx_customers_club_phone_key on customers (club_phone_key(phone_digits));

-- ═════════════════════ 1) CONFIGURAÇÃO ═════════════════════
create table if not exists club_settings (
  id                      int primary key default 1,
  active                  boolean not null default false,
  planned_start           date not null default date '2026-12-08',
  started_at              timestamptz,                 -- horário REAL da ativação
  min_order_value         numeric(10,2) not null default 30,
  stamps_per_cycle        int not null default 10,
  reward_product_ids      text[] not null default '{}',
  referral_goal_discount  int not null default 5,
  referral_discount_pct   numeric(5,2) not null default 10,
  referral_goal_burger    int not null default 10,
  reward_validity_days    int,                         -- null = sem validade
  review_max_per_day      int not null default 3,      -- + que isso em 24h → revisão
  updated_at              timestamptz not null default now(),
  constraint club_settings_single  check (id = 1),
  constraint club_settings_min     check (min_order_value >= 0),
  constraint club_settings_stamps  check (stamps_per_cycle between 1 and 100),
  constraint club_settings_goals   check (referral_goal_discount >= 1 and referral_goal_burger > referral_goal_discount),
  constraint club_settings_pct     check (referral_discount_pct > 0 and referral_discount_pct <= 100),
  constraint club_settings_valid   check (reward_validity_days is null or reward_validity_days > 0),
  constraint club_settings_review  check (review_max_per_day >= 1)
);
insert into club_settings(id) values (1) on conflict (id) do nothing;

-- pré-seleção dos hambúrgueres de recompensa pelo nome (só se ainda vazio;
-- o admin pode trocar depois). Não altera a tabela de produtos.
update club_settings s
   set reward_product_ids = coalesce((
         select array_agg(p.id order by p.name) from products p
          where p.name ~* 'doritos' or p.name ~* 'cheddar\s+duplo\s+bacon'), '{}')
 where s.id = 1 and s.reward_product_ids = '{}';

drop trigger if exists trg_club_settings_updated on club_settings;
create trigger trg_club_settings_updated before update on club_settings
  for each row execute function set_updated_at();

-- ═════════════════════ 2) PARTICIPANTES ═════════════════════
-- Um participante por TELEFONE (a identidade do clube). Reaproveita customers.
create table if not exists club_members (
  customer_id     uuid primary key references customers(id) on delete restrict,
  phone_key       text not null,
  referral_code   text not null,
  portal_token    uuid not null default gen_random_uuid(),   -- link secreto "Meu Clube"
  status          text not null default 'ativo',
  status_reason   text,
  joined_at       timestamptz not null default now(),
  joined_channel  text,
  updated_at      timestamptz not null default now(),
  constraint club_members_status_chk check (status in ('ativo','bloqueado'))
);
create unique index if not exists uq_club_members_phone  on club_members (phone_key);
create unique index if not exists uq_club_members_code   on club_members (referral_code);
create unique index if not exists uq_club_members_token  on club_members (portal_token);

drop trigger if exists trg_club_members_updated on club_members;
create trigger trg_club_members_updated before update on club_members
  for each row execute function set_updated_at();

-- ═════════════════════ 3) CARTÕES (ciclos completos) ═════════════════════
-- Só cartões FECHADOS ficam aqui; o cartão atual = selos válidos sem cycle_id.
create table if not exists club_cycles (
  id              uuid primary key default gen_random_uuid(),
  customer_id     uuid not null references club_members(customer_id) on delete restrict,
  number          int not null,
  stamps_required int not null,
  status          text not null default 'completo',
  completed_at    timestamptz not null default now(),
  cancelled_at    timestamptz,
  cancel_reason   text,
  constraint club_cycles_status_chk check (status in ('completo','cancelado'))
);
create unique index if not exists uq_club_cycles_number on club_cycles (customer_id, number);

-- ═════════════════════ 4) SELOS ═════════════════════
create table if not exists club_stamps (
  id              uuid primary key default gen_random_uuid(),
  customer_id     uuid not null references club_members(customer_id) on delete restrict,
  order_id        uuid references orders(id) on delete set null,
  order_number    text,
  channel         text not null,
  order_value     numeric(10,2) not null,
  cycle_id        uuid references club_cycles(id) on delete restrict,   -- null = cartão atual
  status          text not null default 'valido',
  created_at      timestamptz not null default now(),
  revoked_at      timestamptz,
  revoke_reason   text,
  constraint club_stamps_status_chk  check (status in ('valido','estornado')),
  constraint club_stamps_channel_chk check (channel in ('site','pdv','manual'))
);
-- UMA venda = no máximo UM selo (para sempre, mesmo estornado)
create unique index if not exists uq_club_stamps_order on club_stamps (order_id);
create index if not exists idx_club_stamps_member on club_stamps (customer_id, status, cycle_id, created_at);

-- ═════════════════════ 5) RECOMPENSAS ═════════════════════
create table if not exists club_rewards (
  id                    uuid primary key default gen_random_uuid(),
  customer_id           uuid not null references club_members(customer_id) on delete restrict,
  kind                  text not null,
  discount_pct          numeric(5,2),
  source                text not null,
  goal                  int,
  cycle_id              uuid references club_cycles(id) on delete restrict,
  status                text not null default 'disponivel',
  created_at            timestamptz not null default now(),
  expires_at            timestamptz,
  redeemed_at           timestamptz,
  redeemed_order_id     uuid references orders(id) on delete set null,
  redeemed_order_number text,
  redeemed_channel      text,
  chosen_product_id     text,
  chosen_product_name   text,
  discount_amount       numeric(10,2),
  redeemed_by           uuid,
  redeemed_by_name      text,
  cancelled_at          timestamptz,
  cancel_reason         text,
  constraint club_rewards_kind_chk   check (kind in ('hamburguer_gratis','desconto_percentual')),
  constraint club_rewards_source_chk check (source in ('fidelidade','indicacao_desconto','indicacao_hamburguer')),
  constraint club_rewards_status_chk check (status in ('disponivel','resgatada','cancelada','expirada'))
);
-- um pedido resgata no máximo UMA recompensa
create unique index if not exists uq_club_rewards_order on club_rewards (redeemed_order_id);
-- cada meta de indicação é concedida UMA vez por cliente (a cancelada não conta)
create unique index if not exists uq_club_rewards_goal on club_rewards (customer_id, source)
  where source <> 'fidelidade' and status <> 'cancelada';
-- um cartão gera UMA recompensa
create unique index if not exists uq_club_rewards_cycle on club_rewards (cycle_id)
  where cycle_id is not null and status <> 'cancelada';
create index if not exists idx_club_rewards_member on club_rewards (customer_id, status);

-- ═════════════════════ 6) INDICAÇÕES ═════════════════════
create table if not exists club_referrals (
  id                  uuid primary key default gen_random_uuid(),
  referrer_id         uuid not null references club_members(customer_id) on delete restrict,
  referred_id         uuid not null references club_members(customer_id) on delete restrict,
  code_used           text not null,
  channel             text not null,
  created_at          timestamptz not null default now(),
  first_order_id      uuid references orders(id) on delete set null,
  validated_order_id  uuid references orders(id) on delete set null,
  validated_channel   text,
  validated_at        timestamptz,
  status              text not null default 'pendente',
  reason              text,
  flags               jsonb not null default '[]',
  reviewed_by         uuid,
  reviewed_by_name    text,
  reviewed_at         timestamptz,
  constraint club_referrals_status_chk check (status in ('pendente','valida','recusada','em_analise')),
  constraint club_referrals_self_chk   check (referrer_id <> referred_id)
);
-- um indicado só pode ser indicado UMA vez na vida
create unique index if not exists uq_club_referrals_referred on club_referrals (referred_id);
-- um pedido valida no máximo UMA indicação
create unique index if not exists uq_club_referrals_order on club_referrals (validated_order_id);
create index if not exists idx_club_referrals_referrer on club_referrals (referrer_id, status);

-- ═════════════════════ 7) AUDITORIA ═════════════════════
create table if not exists club_events (
  id           bigint generated always as identity primary key,
  customer_id  uuid,
  order_id     uuid,
  kind         text not null,
  details      jsonb not null default '{}',
  actor_id     uuid,
  actor_name   text,
  created_at   timestamptz not null default now()
);
create index if not exists idx_club_events_customer on club_events (customer_id, created_at desc);
create index if not exists idx_club_events_kind on club_events (kind, created_at desc);

create or replace function club_log(p_customer uuid, p_order uuid, p_kind text, p_details jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into club_events(customer_id, order_id, kind, details, actor_id, actor_name)
  values (p_customer, p_order, p_kind, coalesce(p_details, '{}'::jsonb), auth.uid(),
          (select display_name from admin_profiles where id = auth.uid()));
$$;

-- ═════════════════════ 8) NÚCLEO ═════════════════════

create or replace function club_cfg()
returns club_settings language sql stable security definer set search_path = public as $$
  select * from club_settings where id = 1;
$$;

-- código de indicação: AVZ + 4 dígitos (6 se ficar escasso)
create or replace function club_new_referral_code()
returns text language plpgsql volatile security definer set search_path = public as $$
declare c text; i int;
begin
  for i in 1..40 loop
    c := 'AVZ' || case when i <= 25 then (1000 + floor(random() * 9000))::int::text
                       else (100000 + floor(random() * 900000))::int::text end;
    if not exists (select 1 from club_members where referral_code = c) then return c; end if;
  end loop;
  raise exception 'CLUBE_CODIGO_INDISPONIVEL';
end $$;

-- participante de um cliente (cria se preciso). Identidade = telefone.
create or replace function club_ensure_member(p_customer_id uuid, p_channel text default null)
returns club_members language plpgsql security definer set search_path = public as $$
declare v_key text; m club_members%rowtype;
begin
  if p_customer_id is null then return null; end if;
  select club_phone_key(phone_digits) into v_key from customers where id = p_customer_id;
  if v_key is null or length(v_key) not in (10, 11) then return null; end if;
  select * into m from club_members where phone_key = v_key;
  if found then return m; end if;
  insert into club_members(customer_id, phone_key, referral_code, joined_channel)
  values (p_customer_id, v_key, club_new_referral_code(), p_channel)
  on conflict do nothing;
  select * into m from club_members where phone_key = v_key;
  if found then
    perform club_log(m.customer_id, null, 'participante_criado', jsonb_build_object('canal', p_channel));
  end if;
  return m;
end $$;

-- participante já existente de um cliente (não cria)
create or replace function club_member_of(p_customer_id uuid)
returns club_members language sql stable security definer set search_path = public as $$
  select m.* from club_members m
    join customers c on club_phone_key(c.phone_digits) = m.phone_key
   where c.id = p_customer_id;
$$;

-- valor que conta para o clube: produtos − descontos, SEM taxa de entrega
create or replace function club_order_value(o orders)
returns numeric language sql immutable as $$
  select greatest(coalesce(o.subtotal, 0) - coalesce(o.discount, 0), 0);
$$;

-- "pago e concluído" + regras do clube (sem olhar se o programa está ligado)
create or replace function club_order_qualifies(o orders, s club_settings)
returns boolean language sql stable as $$
  select o.customer_id is not null
     and s.started_at is not null
     and o.created_at >= s.started_at
     and o.status <> 'cancelado'
     and ((o.channel = 'site' and o.status = 'entregue')
       or (o.channel = 'pdv'  and o.paid_at is not null))
     and club_order_value(o) >= s.min_order_value;
$$;

-- fecha cartões completos (10 selos → 1 hambúrguer grátis). Idempotente.
create or replace function club_check_cycles(p_customer uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s club_settings := club_cfg(); v_n int; v_cycle uuid; v_num int; v_reward uuid;
begin
  perform 1 from club_members where customer_id = p_customer for update;
  loop
    select count(*) into v_n from club_stamps
     where customer_id = p_customer and status = 'valido' and cycle_id is null;
    exit when v_n < s.stamps_per_cycle;
    select coalesce(max(number), 0) + 1 into v_num from club_cycles where customer_id = p_customer;
    insert into club_cycles(customer_id, number, stamps_required)
    values (p_customer, v_num, s.stamps_per_cycle) returning id into v_cycle;
    update club_stamps set cycle_id = v_cycle
     where id in (select id from club_stamps
                   where customer_id = p_customer and status = 'valido' and cycle_id is null
                   order by created_at, id limit s.stamps_per_cycle);
    insert into club_rewards(customer_id, kind, source, cycle_id, expires_at)
    values (p_customer, 'hamburguer_gratis', 'fidelidade', v_cycle,
            case when s.reward_validity_days is null then null else now() + make_interval(days => s.reward_validity_days) end)
    returning id into v_reward;
    perform club_log(p_customer, null, 'cartao_completo', jsonb_build_object('cartao', v_num, 'recompensa_id', v_reward));
  end loop;
end $$;

-- estorna um selo (pedido cancelado/excluído/deixou de valer)
create or replace function club_revoke_stamp(p_stamp_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare st club_stamps%rowtype; rw club_rewards%rowtype;
begin
  select * into st from club_stamps where id = p_stamp_id for update;
  if not found or st.status <> 'valido' then return; end if;
  perform 1 from club_members where customer_id = st.customer_id for update;

  if st.cycle_id is not null then
    select * into rw from club_rewards where cycle_id = st.cycle_id and status <> 'cancelada' for update;
    if found and rw.status = 'resgatada' then
      -- recompensa já usada: estorna o selo, mantém o cartão e alerta o admin
      update club_stamps set status = 'estornado', revoked_at = now(), revoke_reason = p_reason where id = st.id;
      perform club_log(st.customer_id, st.order_id, 'alerta_estorno_apos_resgate',
        jsonb_build_object('selo_id', st.id, 'recompensa_id', rw.id, 'motivo', p_reason));
      return;
    end if;
    -- recompensa ainda não usada: desfaz o cartão; os outros selos voltam ao cartão atual
    if found then
      update club_rewards set status = 'cancelada', cancelled_at = now(),
             cancel_reason = 'Cartão desfeito: selo estornado (' || p_reason || ')' where id = rw.id;
    end if;
    update club_cycles set status = 'cancelado', cancelled_at = now(), cancel_reason = p_reason where id = st.cycle_id;
    update club_stamps set cycle_id = null where cycle_id = st.cycle_id and id <> st.id;
    update club_stamps set status = 'estornado', revoked_at = now(), revoke_reason = p_reason, cycle_id = null where id = st.id;
    perform club_log(st.customer_id, st.order_id, 'cartao_desfeito', jsonb_build_object('selo_id', st.id, 'motivo', p_reason));
    perform club_check_cycles(st.customer_id);
  else
    update club_stamps set status = 'estornado', revoked_at = now(), revoke_reason = p_reason where id = st.id;
  end if;
  perform club_log(st.customer_id, st.order_id, 'selo_estornado', jsonb_build_object('motivo', p_reason));
end $$;

-- metas de indicação (5 → desconto, 10 → hambúrguer). Concede/cancela. Idempotente.
create or replace function club_check_referral_goals(p_referrer uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s club_settings := club_cfg(); v_n int; g record; rw club_rewards%rowtype;
begin
  perform 1 from club_members where customer_id = p_referrer for update;
  select count(*) into v_n from club_referrals where referrer_id = p_referrer and status = 'valida';
  for g in select * from (values
      ('indicacao_desconto'::text, s.referral_goal_discount, 'desconto_percentual'::text, s.referral_discount_pct),
      ('indicacao_hamburguer'::text, s.referral_goal_burger, 'hamburguer_gratis'::text, null::numeric)) t(source, goal, kind, pct)
  loop
    select * into rw from club_rewards
     where customer_id = p_referrer and source = g.source and status <> 'cancelada' for update;
    if v_n >= g.goal and not found then
      insert into club_rewards(customer_id, kind, discount_pct, source, goal, expires_at)
      values (p_referrer, g.kind, g.pct, g.source, g.goal,
              case when s.reward_validity_days is null then null else now() + make_interval(days => s.reward_validity_days) end);
      perform club_log(p_referrer, null, 'meta_indicacao_atingida', jsonb_build_object('meta', g.goal, 'tipo', g.kind));
    elsif v_n < g.goal and found then
      if rw.status = 'disponivel' or rw.status = 'expirada' then
        update club_rewards set status = 'cancelada', cancelled_at = now(),
               cancel_reason = 'Indicações válidas abaixo da meta' where id = rw.id;
        perform club_log(p_referrer, null, 'meta_indicacao_desfeita', jsonb_build_object('meta', g.goal));
      elsif rw.status = 'resgatada' then
        perform club_log(p_referrer, null, 'alerta_meta_desfeita_apos_resgate', jsonb_build_object('meta', g.goal, 'recompensa_id', rw.id));
      end if;
    end if;
  end loop;
end $$;

-- sinais de suspeita de uma indicação (→ "em_analise")
create or replace function club_referral_flags(r club_referrals, o orders)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s club_settings := club_cfg(); f jsonb := '[]'::jsonb; v_addr text; v_recent int;
begin
  -- mesmo endereço de entrega do indicador
  select lower(regexp_replace(coalesce(a.street,'') || '|' || coalesce(a.number,'') || '|' || coalesce(a.delivery_zone_id,''), '\s+', '', 'g'))
    into v_addr from customer_addresses a where a.id = o.address_id;
  if v_addr is not null and v_addr <> '||' and exists (
      select 1 from customer_addresses a
        join customers c on c.id = a.customer_id
        join club_members m on m.phone_key = club_phone_key(c.phone_digits)
       where m.customer_id = r.referrer_id
         and lower(regexp_replace(coalesce(a.street,'') || '|' || coalesce(a.number,'') || '|' || coalesce(a.delivery_zone_id,''), '\s+', '', 'g')) = v_addr) then
    f := f || '["mesmo_endereco_do_indicador"]'::jsonb;
  end if;
  -- muitas indicações validadas em 24h
  select count(*) into v_recent from club_referrals
   where referrer_id = r.referrer_id and id <> r.id
     and status in ('valida','em_analise') and validated_at > now() - interval '24 hours';
  if v_recent >= s.review_max_per_day then f := f || '["muitas_indicacoes_em_24h"]'::jsonb; end if;
  -- indicador bloqueado
  if exists (select 1 from club_members where customer_id = r.referrer_id and status = 'bloqueado') then
    f := f || '["indicador_bloqueado"]'::jsonb;
  end if;
  return f;
end $$;

-- ★ PONTO ÚNICO DE CONTABILIZAÇÃO (site e PDV). Idempotente: pode rodar várias
--   vezes para o mesmo pedido e o resultado é sempre o mesmo.
create or replace function club_sync_order(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype; s club_settings := club_cfg(); m club_members%rowtype;
  st club_stamps%rowtype; r club_referrals%rowtype; v_ok boolean; v_flags jsonb; v_referrer uuid;
begin
  select * into o from orders where id = p_order_id;
  if not found then return; end if;
  v_ok := club_order_qualifies(o, s);
  m := club_member_of(o.customer_id);

  -- recompensa usada num pedido cancelado volta a ficar disponível
  if o.status = 'cancelado' then
    update club_rewards set status = 'disponivel', redeemed_at = null, redeemed_order_id = null,
           redeemed_order_number = null, redeemed_channel = null,
           discount_amount = null, redeemed_by = null, redeemed_by_name = null
     where redeemed_order_id = o.id and status = 'resgatada'
     returning customer_id into v_referrer;
    if found then perform club_log(v_referrer, o.id, 'resgate_devolvido', jsonb_build_object('motivo', 'pedido cancelado')); end if;
  end if;

  -- ── SELO ──
  select * into st from club_stamps where order_id = o.id;
  if v_ok and s.active then
    if m.customer_id is null then m := club_ensure_member(o.customer_id, o.channel); end if;
    if m.customer_id is not null and m.status = 'ativo' then
      if st.id is null then
        insert into club_stamps(customer_id, order_id, order_number, channel, order_value)
        values (m.customer_id, o.id, o.order_number, o.channel, club_order_value(o))
        on conflict (order_id) do nothing;
        if found then
          perform club_log(m.customer_id, o.id, 'selo_concedido', jsonb_build_object('canal', o.channel, 'valor', club_order_value(o)));
          perform club_check_cycles(m.customer_id);
        end if;
      elsif st.status = 'estornado' then
        update club_stamps set status = 'valido', revoked_at = null, revoke_reason = null, cycle_id = null,
               order_value = club_order_value(o) where id = st.id;
        perform club_log(m.customer_id, o.id, 'selo_restaurado', '{}'::jsonb);
        perform club_check_cycles(m.customer_id);
      end if;
    end if;
  elsif not v_ok and st.id is not null and st.status = 'valido' then
    perform club_revoke_stamp(st.id, case when o.status = 'cancelado' then 'pedido cancelado' else 'pedido deixou de ser elegível' end);
  end if;

  -- ── INDICAÇÃO (lado do indicado) ──
  if m.customer_id is not null then
    select * into r from club_referrals where referred_id = m.customer_id for update;
    if found then
      if v_ok and s.active and r.status = 'pendente' then
        v_flags := club_referral_flags(r, o);
        update club_referrals set
          status = case when jsonb_array_length(v_flags) > 0 then 'em_analise' else 'valida' end,
          flags = v_flags, validated_order_id = o.id, validated_channel = o.channel, validated_at = now(),
          reason = case when jsonb_array_length(v_flags) > 0 then 'Revisão necessária' else null end
         where id = r.id;
        perform club_log(r.referrer_id, o.id,
          case when jsonb_array_length(v_flags) > 0 then 'indicacao_em_analise' else 'indicacao_validada' end,
          jsonb_build_object('indicado', r.referred_id, 'sinais', v_flags));
        perform club_check_referral_goals(r.referrer_id);
      elsif not v_ok and r.validated_order_id = o.id and r.status in ('valida','em_analise') then
        update club_referrals set status = 'pendente', validated_order_id = null, validated_channel = null,
               validated_at = null, flags = '[]', reason = 'Pedido que validou foi cancelado/deixou de valer'
         where id = r.id;
        perform club_log(r.referrer_id, o.id, 'indicacao_revertida', jsonb_build_object('indicado', r.referred_id));
        perform club_check_referral_goals(r.referrer_id);
      end if;
    end if;
  end if;
end $$;

-- registra a indicação no momento da 1ª compra do indicado (site ou PDV)
create or replace function club_register_referral(p_order_id uuid, p_code text, p_channel text)
returns void language plpgsql security definer set search_path = public as $$
declare
  o orders%rowtype; s club_settings := club_cfg(); v_code text; ref club_members%rowtype; me club_members%rowtype;
begin
  v_code := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  if v_code = '' then return; end if;
  select * into o from orders where id = p_order_id;
  if not found or o.customer_id is null then return; end if;
  if not s.active or s.started_at is null or o.created_at < s.started_at then return; end if;

  select * into ref from club_members where referral_code = v_code;
  if not found then
    perform club_log(null, o.id, 'indicacao_ignorada', jsonb_build_object('motivo', 'codigo_inexistente', 'codigo', v_code));
    return;
  end if;
  me := club_ensure_member(o.customer_id, p_channel);
  if me.customer_id is null then return; end if;

  if ref.customer_id = me.customer_id or ref.phone_key = me.phone_key then
    perform club_log(me.customer_id, o.id, 'indicacao_recusada', jsonb_build_object('motivo', 'autoindicacao', 'codigo', v_code));
    return;
  end if;
  if exists (select 1 from club_referrals where referred_id = me.customer_id) then
    perform club_log(me.customer_id, o.id, 'indicacao_ignorada', jsonb_build_object('motivo', 'ja_indicado', 'codigo', v_code));
    return;
  end if;
  -- cliente NOVO = nenhum pedido não cancelado antes deste (com o mesmo telefone, qualquer época)
  if exists (select 1 from orders x join customers c on c.id = x.customer_id
              where club_phone_key(c.phone_digits) = me.phone_key
                and x.id <> o.id and x.status <> 'cancelado' and x.created_at <= o.created_at) then
    perform club_log(me.customer_id, o.id, 'indicacao_ignorada', jsonb_build_object('motivo', 'cliente_existente', 'codigo', v_code));
    return;
  end if;

  insert into club_referrals(referrer_id, referred_id, code_used, channel, first_order_id)
  values (ref.customer_id, me.customer_id, v_code, p_channel, o.id)
  on conflict do nothing;
  if found then
    perform club_log(ref.customer_id, o.id, 'indicacao_registrada', jsonb_build_object('indicado', me.customer_id, 'canal', p_channel));
  end if;
end $$;

-- cliente pelo telefone (PDV): acha ou cadastra de forma simples
create or replace function club_resolve_customer(p_phone text, p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_key text; v_id uuid; v_name text := nullif(trim(coalesce(p_name, '')), '');
begin
  v_key := club_phone_key(p_phone);
  if v_key is null then return null; end if;
  if length(v_key) not in (10, 11) then raise exception 'CLUBE_TELEFONE_INVALIDO'; end if;
  select id into v_id from customers where club_phone_key(phone_digits) = v_key
   order by (phone_digits = v_key) desc, created_at limit 1;
  if v_id is null then
    insert into customers(name, phone, phone_digits, last_order_at)
    values (coalesce(v_name, 'Cliente'), p_phone, v_key, now()) returning id into v_id;
  else
    update customers set last_order_at = now(),
           name = case when v_name is not null and coalesce(trim(name), '') in ('', 'Cliente') then v_name else name end
     where id = v_id;
  end if;
  return v_id;
end $$;

-- reserva (valida e trava) uma recompensa para o pedido em criação.
-- Devolve o desconto calculado NO SERVIDOR. Site exige o token do "Meu Clube".
create or replace function club_reserve_reward(
  p_customer_id uuid, p_reward_id uuid, p_product_id text, p_priced jsonb,
  p_subtotal numeric, p_channel text, p_token text, p_other_discount numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s club_settings := club_cfg(); m club_members%rowtype; rw club_rewards%rowtype;
  v_disc numeric := 0; v_prod text := null; v_name text := null; it jsonb;
begin
  m := club_member_of(p_customer_id);
  if m.customer_id is null then raise exception 'CLUBE_CLIENTE_NAO_PARTICIPA'; end if;
  if m.status <> 'ativo' then raise exception 'CLUBE_PARTICIPANTE_BLOQUEADO'; end if;
  if p_channel = 'site' then
    if p_token is null or p_token <> m.portal_token::text then raise exception 'CLUBE_TOKEN_INVALIDO'; end if;
  elsif p_channel = 'pdv' then
    if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  else
    raise exception 'CLUBE_CANAL_INVALIDO';
  end if;
  if coalesce(p_other_discount, 0) > 0 then raise exception 'CLUBE_NAO_ACUMULA_DESCONTO'; end if;

  select * into rw from club_rewards where id = p_reward_id for update;
  if not found or rw.customer_id <> m.customer_id then raise exception 'CLUBE_RECOMPENSA_NAO_ENCONTRADA'; end if;
  if rw.status <> 'disponivel' then raise exception 'CLUBE_RECOMPENSA_INDISPONIVEL'; end if;
  if rw.expires_at is not null and rw.expires_at < now() then raise exception 'CLUBE_RECOMPENSA_EXPIRADA'; end if;

  if rw.kind = 'hamburguer_gratis' then
    v_prod := coalesce(nullif(trim(coalesce(p_product_id, '')), ''), rw.chosen_product_id);
    if v_prod is null or not (v_prod = any(s.reward_product_ids)) then raise exception 'CLUBE_PRODUTO_INVALIDO'; end if;
    select e.value into it from jsonb_array_elements(p_priced->'items') e
     where e.value->>'product_id' = v_prod limit 1;
    if it is null then raise exception 'CLUBE_PRODUTO_FORA_DO_PEDIDO'; end if;
    v_disc := (it->>'base_price')::numeric;               -- só o hambúrguer base; adicionais são cobrados
    select name into v_name from products where id = v_prod;
  else
    v_disc := round(p_subtotal * coalesce(rw.discount_pct, 0) / 100, 2);
  end if;
  v_disc := least(greatest(round(v_disc, 2), 0), p_subtotal);

  return jsonb_build_object('reward_id', rw.id, 'customer_id', m.customer_id, 'kind', rw.kind,
                            'discount', v_disc, 'product_id', v_prod, 'product_name', coalesce(v_name, it->>'name'));
end $$;

-- depois que o pedido existe: marca o resgate (mesma transação), registra a
-- indicação e contabiliza. Falha no resgate desfaz o pedido; falha na
-- indicação/contabilização NÃO derruba a venda (fica registrada para o admin).
create or replace function club_after_order_created(p_order_id uuid, p_ref_code text, p_reserve jsonb, p_channel text)
returns void language plpgsql security definer set search_path = public as $$
declare o orders%rowtype;
begin
  select * into o from orders where id = p_order_id;
  if p_reserve is not null then
    update club_rewards set status = 'resgatada', redeemed_at = now(), redeemed_order_id = o.id,
           redeemed_order_number = o.order_number, redeemed_channel = p_channel,
           chosen_product_id = p_reserve->>'product_id', chosen_product_name = p_reserve->>'product_name',
           discount_amount = (p_reserve->>'discount')::numeric, redeemed_by = auth.uid(),
           redeemed_by_name = (select display_name from admin_profiles where id = auth.uid())
     where id = (p_reserve->>'reward_id')::uuid and status = 'disponivel';
    if not found then raise exception 'CLUBE_RECOMPENSA_INDISPONIVEL'; end if;
    perform club_log((p_reserve->>'customer_id')::uuid, o.id, 'recompensa_resgatada',
      jsonb_build_object('canal', p_channel, 'produto', p_reserve->>'product_name', 'desconto', p_reserve->'discount'));
  end if;
  begin
    perform club_register_referral(o.id, p_ref_code, p_channel);
    perform club_sync_order(o.id);
  exception when others then
    perform club_log(null, o.id, 'erro_contabilizacao', jsonb_build_object('erro', sqlerrm));
  end;
end $$;

-- ═════════════════════ 9) TRIGGERS EM ORDERS (não alteram o pedido) ═════════════════════
create or replace function club_orders_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform club_sync_order(new.id);
  exception when others then
    -- nunca bloqueia o pedido; o erro fica registrado e pode ser reprocessado
    perform club_log(null, new.id, 'erro_contabilizacao', jsonb_build_object('erro', sqlerrm));
  end;
  return null;
end $$;

drop trigger if exists trg_orders_club_sync on orders;
create trigger trg_orders_club_sync
  after insert or update of status, paid_at, customer_id, subtotal, discount on orders
  for each row execute function club_orders_trigger();

-- pedido excluído pelo admin: estorna o que ele gerou (antes de sumir)
create or replace function club_orders_delete_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
declare st club_stamps%rowtype; r club_referrals%rowtype; v uuid;
begin
  begin
    select * into st from club_stamps where order_id = old.id;
    if found and st.status = 'valido' then perform club_revoke_stamp(st.id, 'pedido excluído'); end if;
    select * into r from club_referrals where validated_order_id = old.id for update;
    if found then
      update club_referrals set status = 'pendente', validated_order_id = null, validated_channel = null,
             validated_at = null, flags = '[]', reason = 'Pedido que validou foi excluído' where id = r.id;
      perform club_check_referral_goals(r.referrer_id);
    end if;
    update club_rewards set status = 'disponivel', redeemed_at = null, redeemed_order_id = null,
           redeemed_order_number = null, redeemed_channel = null,
           discount_amount = null, redeemed_by = null, redeemed_by_name = null
     where redeemed_order_id = old.id and status = 'resgatada' returning customer_id into v;
    if found then perform club_log(v, old.id, 'resgate_devolvido', jsonb_build_object('motivo', 'pedido excluído')); end if;
  exception when others then
    perform club_log(null, old.id, 'erro_contabilizacao', jsonb_build_object('erro', sqlerrm, 'evento', 'exclusao'));
  end;
  return old;
end $$;

drop trigger if exists trg_orders_club_delete on orders;
create trigger trg_orders_club_delete before delete on orders
  for each row execute function club_orders_delete_trigger();

-- ═════════════════════ 10) CONSULTAS ═════════════════════

-- expira recompensas vencidas (chamado nas consultas)
create or replace function club_expire_rewards(p_customer uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update club_rewards set status = 'expirada'
   where status = 'disponivel' and expires_at is not null and expires_at < now()
     and (p_customer is null or customer_id = p_customer);
  get diagnostics n = row_count;
  return n;
end $$;

-- resumo de um participante (uso interno das consultas)
create or replace function club_member_summary(p_customer uuid, p_full boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s club_settings := club_cfg(); m club_members%rowtype; v_stamps int; v_valid int; v_pend int; res jsonb;
begin
  select * into m from club_members where customer_id = p_customer;
  if not found then return null; end if;
  perform club_expire_rewards(p_customer);
  select count(*) into v_stamps from club_stamps where customer_id = p_customer and status = 'valido' and cycle_id is null;
  select count(*) filter (where status = 'valida'), count(*) filter (where status in ('pendente','em_analise'))
    into v_valid, v_pend from club_referrals where referrer_id = p_customer;
  res := jsonb_build_object(
    'status', m.status,
    'referral_code', m.referral_code,
    'stamps', v_stamps,
    'stamps_per_cycle', s.stamps_per_cycle,
    'cycle_number', (select count(*) from club_cycles where customer_id = p_customer and status = 'completo') + 1,
    'cycles_completed', (select count(*) from club_cycles where customer_id = p_customer and status = 'completo'),
    'referrals_valid', v_valid,
    'referrals_pending', v_pend,
    'goal_discount', s.referral_goal_discount, 'discount_pct', s.referral_discount_pct,
    'goal_burger', s.referral_goal_burger,
    'rewards_available', (select count(*) from club_rewards where customer_id = p_customer and status = 'disponivel'));
  if p_full then
    res := res || jsonb_build_object(
      'joined_at', m.joined_at,
      'rewards', coalesce((select jsonb_agg(jsonb_build_object(
          'id', id, 'kind', kind, 'source', source, 'discount_pct', discount_pct, 'status', status,
          'created_at', created_at, 'expires_at', expires_at, 'redeemed_at', redeemed_at,
          'redeemed_order_number', redeemed_order_number, 'redeemed_channel', redeemed_channel,
          'chosen_product_id', chosen_product_id, 'chosen_product_name', chosen_product_name)
          order by created_at desc) from club_rewards where customer_id = p_customer and status <> 'cancelada'), '[]'::jsonb),
      'stamps_history', coalesce((select jsonb_agg(jsonb_build_object(
          'order_number', order_number, 'channel', channel, 'value', order_value, 'status', status, 'created_at', created_at)
          order by created_at desc) from (select * from club_stamps where customer_id = p_customer
                                          order by created_at desc limit 60) x), '[]'::jsonb),
      'reward_products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
          from products p where p.id = any(s.reward_product_ids)), '[]'::jsonb),
      'cycles', coalesce((select jsonb_agg(jsonb_build_object(
          'number', c.number, 'completed_at', c.completed_at, 'stamps', c.stamps_required,
          'reward_status', r.status, 'product', r.chosen_product_name, 'redeemed_at', r.redeemed_at)
          order by c.number desc)
          from club_cycles c left join club_rewards r on r.cycle_id = c.id and r.status <> 'cancelada'
         where c.customer_id = p_customer and c.status = 'completo'), '[]'::jsonb));
  end if;
  return res;
end $$;

-- informações públicas do programa (site)
create or replace function club_public_info()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'active', s.active and s.started_at is not null and now() >= s.started_at,
    'min_order_value', s.min_order_value, 'stamps_per_cycle', s.stamps_per_cycle,
    'goal_discount', s.referral_goal_discount, 'discount_pct', s.referral_discount_pct,
    'goal_burger', s.referral_goal_burger,
    'reward_products', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name)
        from products p where p.id = any(s.reward_product_ids)), '[]'::jsonb))
  from club_settings s where s.id = 1;
$$;

-- tentativas de identificação (limite anti-adivinhação)
create table if not exists club_identify_attempts (
  id          bigint generated always as identity primary key,
  phone_key   text not null,
  ok          boolean not null,
  created_at  timestamptz not null default now()
);
create index if not exists idx_club_identify_attempts on club_identify_attempts (phone_key, created_at desc);

-- pedido "pago e concluído" (independe do valor mínimo e do programa)
create or replace function club_order_concluded(o orders)
returns boolean language sql immutable as $$
  select o.status <> 'cancelado'
     and ((o.channel = 'site' and o.status = 'entregue') or (o.channel = 'pdv' and o.paid_at is not null));
$$;

-- identificação SEM cadastro: WhatsApp + nº de um pedido seu (pago e concluído)
-- + valor total desse pedido. Devolve o link secreto do "Meu Clube".
-- Até 5 erros por telefone por hora; a mensagem não diz qual dado errou.
create or replace function club_identify(p_phone text, p_order_number text, p_total numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_key text := club_phone_key(p_phone); v_num text; v_digits text; o orders%rowtype; m club_members%rowtype;
begin
  if v_key is null or length(v_key) not in (10, 11) then raise exception 'CLUBE_TELEFONE_INVALIDO'; end if;
  if (select count(*) from club_identify_attempts
       where phone_key = v_key and not ok and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'CLUBE_MUITAS_TENTATIVAS';
  end if;
  v_num := upper(regexp_replace(coalesce(p_order_number, ''), '[\s#]', '', 'g'));
  v_digits := regexp_replace(v_num, '\D', '', 'g');
  select x.* into o from orders x join customers c on c.id = x.customer_id
   where club_phone_key(c.phone_digits) = v_key
     and (upper(x.order_number) = v_num
          or (v_num ~ '^[0-9]+$' and v_digits <> '' and regexp_replace(x.order_number, '\D', '', 'g')::bigint = v_digits::bigint))
     and abs(x.total - coalesce(p_total, -1)) < 0.01
   order by x.created_at desc limit 1;
  if o.id is null or not club_order_concluded(o) then
    -- sem exception: a tentativa errada PRECISA ficar gravada (limite por hora)
    insert into club_identify_attempts(phone_key, ok) values (v_key, false);
    return jsonb_build_object('ok', false, 'error', 'CLUBE_DADOS_NAO_CONFEREM');
  end if;
  insert into club_identify_attempts(phone_key, ok) values (v_key, true);
  m := club_member_of(o.customer_id);
  if m.customer_id is null then m := club_ensure_member(o.customer_id, 'identificacao'); end if;
  if m.customer_id is null then raise exception 'CLUBE_DADOS_NAO_CONFEREM'; end if;
  perform club_log(m.customer_id, o.id, 'identificacao_site', '{}'::jsonb);
  return jsonb_build_object('ok', true, 'portal_token', m.portal_token);
end $$;

-- escolha do hambúrguer na página do Clube (fica guardada p/ site ou balcão)
create or replace function club_choose_reward(p_token uuid, p_reward_id uuid, p_product_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m club_members%rowtype; rw club_rewards%rowtype; s club_settings := club_cfg(); v_name text;
begin
  select * into m from club_members where portal_token = p_token;
  if not found then raise exception 'CLUBE_TOKEN_INVALIDO'; end if;
  if not (p_product_id = any(s.reward_product_ids)) then raise exception 'CLUBE_PRODUTO_INVALIDO'; end if;
  select name into v_name from products where id = p_product_id;
  update club_rewards set chosen_product_id = p_product_id, chosen_product_name = v_name
   where id = p_reward_id and customer_id = m.customer_id and status = 'disponivel' and kind = 'hamburguer_gratis'
  returning * into rw;
  if not found then raise exception 'CLUBE_RECOMPENSA_INDISPONIVEL'; end if;
  perform club_log(m.customer_id, null, 'hamburguer_escolhido', jsonb_build_object('produto', v_name));
  return jsonb_build_object('reward_id', rw.id, 'chosen_product_id', rw.chosen_product_id, 'chosen_product_name', rw.chosen_product_name);
end $$;

-- página "Meu Clube" pelo link secreto: tudo do cliente + ids p/ resgate no site
create or replace function club_portal(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m club_members%rowtype; v_name text;
begin
  select * into m from club_members where portal_token = p_token;
  if not found then raise exception 'CLUBE_TOKEN_INVALIDO'; end if;
  select split_part(trim(name), ' ', 1) into v_name from customers where id = m.customer_id;
  return jsonb_build_object('found', true, 'first_name', v_name) || club_member_summary(m.customer_id, true)
      || jsonb_build_object('referrals', coalesce((select jsonb_agg(jsonb_build_object(
            'name', left(split_part(trim(c.name), ' ', 1), 2) || '***', 'status', r.status, 'created_at', r.created_at)
            order by r.created_at desc)
            from club_referrals r join customers c on c.id = r.referred_id where r.referrer_id = m.customer_id), '[]'::jsonb));
end $$;

-- a partir do link de rastreio do pedido: situação do selo deste pedido e, só
-- quando o pedido estiver PAGO E CONCLUÍDO, o link "Meu Clube" do dono
-- (um pedido falso feito com o telefone de outra pessoa não dá acesso).
create or replace function club_order_info(p_public_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o orders%rowtype; m club_members%rowtype; s club_settings := club_cfg(); res jsonb;
begin
  select * into o from orders where public_token = p_public_token;
  if not found or o.customer_id is null or not s.active or s.started_at is null then
    return jsonb_build_object('found', false);
  end if;
  res := jsonb_build_object('found', true,
    'concluded', club_order_concluded(o),
    'eligible_time', o.created_at >= s.started_at,
    'order_value', club_order_value(o), 'min_order_value', s.min_order_value,
    'stamp', (select status from club_stamps where order_id = o.id));
  if club_order_concluded(o) then
    m := club_member_of(o.customer_id);
    if m.customer_id is null then m := club_ensure_member(o.customer_id, o.channel); end if;
    if m.customer_id is not null then
      res := res || jsonb_build_object('portal_token', m.portal_token) || club_member_summary(m.customer_id, false);
    end if;
  end if;
  return res;
end $$;

-- PDV: identifica o cliente pelo telefone antes de finalizar a venda
create or replace function club_staff_lookup(p_phone text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_key text := club_phone_key(p_phone); c customers%rowtype; m club_members%rowtype; v_new boolean;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  if v_key is null or length(v_key) not in (10, 11) then raise exception 'CLUBE_TELEFONE_INVALIDO'; end if;
  select * into c from customers where club_phone_key(phone_digits) = v_key
   order by (phone_digits = v_key) desc, created_at limit 1;
  v_new := not exists (select 1 from orders x join customers cc on cc.id = x.customer_id
                        where club_phone_key(cc.phone_digits) = v_key and x.status <> 'cancelado');
  if c.id is null then
    return jsonb_build_object('found', false, 'is_new', true, 'program', club_public_info());
  end if;
  m := club_member_of(c.id);
  if m.customer_id is null then m := club_ensure_member(c.id, 'pdv'); end if;
  return jsonb_build_object('found', true, 'is_new', v_new, 'customer_id', c.id, 'name', c.name,
      'already_referred', exists (select 1 from club_referrals where referred_id = m.customer_id),
      'program', club_public_info())
    || coalesce(club_member_summary(m.customer_id, true), '{}'::jsonb);
end $$;

-- ═════════════════════ 11) ADMIN ═════════════════════

-- ativa o programa: início = horário REAL da ativação (nunca antes da data planejada)
create or replace function club_activate()
returns jsonb language plpgsql security definer set search_path = public as $$
declare s club_settings;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  update club_settings set active = true,
         started_at = coalesce(started_at, greatest(now(), (planned_start::timestamp at time zone 'America/Sao_Paulo')))
   where id = 1 returning * into s;
  perform club_log(null, null, 'programa_ativado', jsonb_build_object('inicio', s.started_at));
  return to_jsonb(s);
end $$;

create or replace function club_deactivate()
returns jsonb language plpgsql security definer set search_path = public as $$
declare s club_settings;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  update club_settings set active = false where id = 1 returning * into s;
  perform club_log(null, null, 'programa_pausado', '{}'::jsonb);
  return to_jsonb(s);
end $$;

-- ajustes (o início nunca pode ser movido para trás depois de ativado)
create or replace function club_update_settings(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s club_settings;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into s from club_settings where id = 1 for update;
  if p ? 'planned_start' and s.started_at is not null then raise exception 'CLUBE_INICIO_JA_DEFINIDO'; end if;
  update club_settings set
    planned_start          = coalesce((p->>'planned_start')::date, planned_start),
    min_order_value        = coalesce((p->>'min_order_value')::numeric, min_order_value),
    stamps_per_cycle       = coalesce((p->>'stamps_per_cycle')::int, stamps_per_cycle),
    reward_product_ids     = case when p ? 'reward_product_ids'
                                  then array(select jsonb_array_elements_text(p->'reward_product_ids'))
                                  else reward_product_ids end,
    referral_goal_discount = coalesce((p->>'referral_goal_discount')::int, referral_goal_discount),
    referral_discount_pct  = coalesce((p->>'referral_discount_pct')::numeric, referral_discount_pct),
    referral_goal_burger   = coalesce((p->>'referral_goal_burger')::int, referral_goal_burger),
    reward_validity_days   = case when p ? 'reward_validity_days' then nullif(p->>'reward_validity_days','')::int
                                  else reward_validity_days end,
    review_max_per_day     = coalesce((p->>'review_max_per_day')::int, review_max_per_day)
   where id = 1 returning * into s;
  if exists (select 1 from unnest(s.reward_product_ids) x where not exists (select 1 from products where id = x)) then
    raise exception 'CLUBE_PRODUTO_INVALIDO';
  end if;
  perform club_log(null, null, 'configuracao_alterada', p);
  return to_jsonb(s);
end $$;

-- revisão de indicação: aprovar (em_analise → valida) ou recusar
create or replace function club_review_referral(p_id uuid, p_approve boolean, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r club_referrals%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into r from club_referrals where id = p_id for update;
  if not found then raise exception 'CLUBE_INDICACAO_NAO_ENCONTRADA'; end if;
  if p_approve then
    if r.status <> 'em_analise' then raise exception 'CLUBE_INDICACAO_NAO_ESTA_EM_ANALISE'; end if;
    update club_referrals set status = 'valida', reason = nullif(trim(coalesce(p_reason,'')), ''),
           reviewed_by = auth.uid(), reviewed_by_name = (select display_name from admin_profiles where id = auth.uid()),
           reviewed_at = now() where id = r.id;
  else
    if r.status = 'recusada' then return to_jsonb(r); end if;
    if nullif(trim(coalesce(p_reason,'')), '') is null then raise exception 'MOTIVO_OBRIGATORIO'; end if;
    update club_referrals set status = 'recusada', reason = trim(p_reason),
           reviewed_by = auth.uid(), reviewed_by_name = (select display_name from admin_profiles where id = auth.uid()),
           reviewed_at = now() where id = r.id;
  end if;
  perform club_log(r.referrer_id, r.validated_order_id, case when p_approve then 'indicacao_aprovada' else 'indicacao_recusada' end,
                   jsonb_build_object('indicacao_id', r.id, 'motivo', p_reason));
  perform club_check_referral_goals(r.referrer_id);
  select * into r from club_referrals where id = p_id;
  return to_jsonb(r);
end $$;

-- cancelar uma recompensa disponível (com motivo)
create or replace function club_cancel_reward(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare rw club_rewards%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if nullif(trim(coalesce(p_reason,'')), '') is null then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  update club_rewards set status = 'cancelada', cancelled_at = now(), cancel_reason = trim(p_reason)
   where id = p_id and status in ('disponivel','expirada') returning * into rw;
  if not found then raise exception 'CLUBE_RECOMPENSA_INDISPONIVEL'; end if;
  perform club_log(rw.customer_id, null, 'recompensa_cancelada', jsonb_build_object('recompensa_id', rw.id, 'motivo', p_reason));
  return to_jsonb(rw);
end $$;

-- bloquear/desbloquear participante (bloqueado não ganha nem resgata)
create or replace function club_set_member_status(p_customer uuid, p_status text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m club_members%rowtype;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_status not in ('ativo','bloqueado') then raise exception 'STATUS_INVALIDO'; end if;
  update club_members set status = p_status, status_reason = nullif(trim(coalesce(p_reason,'')), '')
   where customer_id = p_customer returning * into m;
  if not found then raise exception 'CLUBE_PARTICIPANTE_NAO_ENCONTRADO'; end if;
  perform club_log(p_customer, null, 'participante_' || p_status, jsonb_build_object('motivo', p_reason));
  return to_jsonb(m);
end $$;

-- reprocessa pedidos desde uma data (nunca antes do início). Idempotente.
create or replace function club_reprocess(p_from timestamptz default null)
returns int language plpgsql security definer set search_path = public as $$
declare s club_settings := club_cfg(); o record; n int := 0;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if s.started_at is null then return 0; end if;
  for o in select id from orders where created_at >= greatest(s.started_at, coalesce(p_from, s.started_at)) order by created_at loop
    perform club_sync_order(o.id); n := n + 1;
  end loop;
  perform club_log(null, null, 'reprocessamento', jsonb_build_object('pedidos', n, 'desde', p_from));
  return n;
end $$;

-- ═════════════════════ 12) RLS — nada público; escrita só pelas funções ═════════════════════
alter table club_settings  enable row level security;
alter table club_members   enable row level security;
alter table club_cycles    enable row level security;
alter table club_stamps    enable row level security;
alter table club_rewards   enable row level security;
alter table club_referrals enable row level security;
alter table club_events    enable row level security;

drop policy if exists club_settings_admin_read on club_settings;
create policy club_settings_admin_read on club_settings for select using (is_admin());
drop policy if exists club_members_admin_read on club_members;
create policy club_members_admin_read on club_members for select using (is_admin());
drop policy if exists club_cycles_admin_read on club_cycles;
create policy club_cycles_admin_read on club_cycles for select using (is_admin());
drop policy if exists club_stamps_admin_read on club_stamps;
create policy club_stamps_admin_read on club_stamps for select using (is_admin());
drop policy if exists club_rewards_admin_read on club_rewards;
create policy club_rewards_admin_read on club_rewards for select using (is_admin());
drop policy if exists club_referrals_admin_read on club_referrals;
create policy club_referrals_admin_read on club_referrals for select using (is_admin());
drop policy if exists club_events_admin_read on club_events;
create policy club_events_admin_read on club_events for select using (is_admin());

-- ── permissões das funções ──
-- internas (só chamadas por outras funções/triggers)
revoke all on function club_log(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function club_cfg() from public, anon, authenticated;
revoke all on function club_new_referral_code() from public, anon, authenticated;
revoke all on function club_ensure_member(uuid, text) from public, anon, authenticated;
revoke all on function club_member_of(uuid) from public, anon, authenticated;
revoke all on function club_order_value(orders) from public, anon, authenticated;
revoke all on function club_order_qualifies(orders, club_settings) from public, anon, authenticated;
revoke all on function club_check_cycles(uuid) from public, anon, authenticated;
revoke all on function club_revoke_stamp(uuid, text) from public, anon, authenticated;
revoke all on function club_check_referral_goals(uuid) from public, anon, authenticated;
revoke all on function club_referral_flags(club_referrals, orders) from public, anon, authenticated;
revoke all on function club_sync_order(uuid) from public, anon, authenticated;
revoke all on function club_register_referral(uuid, text, text) from public, anon, authenticated;
revoke all on function club_resolve_customer(text, text) from public, anon, authenticated;
revoke all on function club_reserve_reward(uuid, uuid, text, jsonb, numeric, text, text, numeric) from public, anon, authenticated;
revoke all on function club_after_order_created(uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function club_orders_trigger() from public, anon, authenticated;
revoke all on function club_orders_delete_trigger() from public, anon, authenticated;
revoke all on function club_expire_rewards(uuid) from public, anon, authenticated;
revoke all on function club_member_summary(uuid, boolean) from public, anon, authenticated;
-- site (sem login)
revoke all on function club_public_info() from public;
revoke all on function club_identify(text, text, numeric) from public;
revoke all on function club_choose_reward(uuid, uuid, text) from public;
revoke all on function club_portal(uuid) from public;
revoke all on function club_order_info(uuid) from public;
grant execute on function club_public_info(), club_identify(text, text, numeric), club_choose_reward(uuid, uuid, text),
  club_portal(uuid), club_order_info(uuid) to anon, authenticated;
revoke all on function club_order_concluded(orders) from public, anon, authenticated;
alter table club_identify_attempts enable row level security;
drop policy if exists club_identify_attempts_admin_read on club_identify_attempts;
create policy club_identify_attempts_admin_read on club_identify_attempts for select using (is_admin());
-- PDV (equipe) e admin
revoke all on function club_staff_lookup(text), club_activate(), club_deactivate(), club_update_settings(jsonb),
  club_review_referral(uuid, boolean, text), club_cancel_reward(uuid, text),
  club_set_member_status(uuid, text, text), club_reprocess(timestamptz) from public, anon;
grant execute on function club_staff_lookup(text), club_activate(), club_deactivate(), club_update_settings(jsonb),
  club_review_referral(uuid, boolean, text), club_cancel_reward(uuid, text),
  club_set_member_status(uuid, text, text), club_reprocess(timestamptz) to authenticated;

-- resumo do clube para o comprovante do PDV / retorno da venda
create or replace function club_receipt_info(p_order_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o orders%rowtype; m club_members%rowtype;
begin
  select * into o from orders where id = p_order_id;
  if not found or o.customer_id is null then return null; end if;
  m := club_member_of(o.customer_id);
  if m.customer_id is null then return null; end if;
  return jsonb_build_object(
    'stamp', (select status from club_stamps where order_id = o.id),
    'redeemed', (select jsonb_build_object('kind', kind, 'product', chosen_product_name, 'discount', discount_amount)
                   from club_rewards where redeemed_order_id = o.id),
    'referral', (select status from club_referrals where first_order_id = o.id or validated_order_id = o.id limit 1))
    || club_member_summary(m.customer_id, false);
end $$;
revoke all on function club_receipt_info(uuid) from public, anon, authenticated;

-- ════════════════════════════════════════════════════════════════
-- 13) INTEGRAÇÃO COM O CHECKOUT DO SITE E COM O PDV
--     create_order e create_pdv_sale abaixo são CÓPIA EXATA da 018 (gerada
--     automaticamente a partir do arquivo), apenas com os blocos "[CLUBE]"
--     acrescentados. Mesmo contrato: payloads antigos continuam funcionando
--     igual (sem telefone/código/recompensa = comportamento idêntico).
--     Campos NOVOS e opcionais do payload:
--       site: referral_code, club_reward{reward_id, product_id, token}
--       PDV : customer{phone, name}, referral_code, club_reward{reward_id, product_id}
--     create or replace preserva as permissões (grants) já existentes.
-- ════════════════════════════════════════════════════════════════

create or replace function create_order(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_zone        delivery_zones%rowtype;
  v_phone       text;
  v_customer_id uuid;
  v_address_id  uuid;
  v_priced      jsonb;
  v_subtotal    numeric := 0;
  v_fee         numeric := 0;
  v_discount    numeric := 0;
  v_total       numeric := 0;
  v_coupon      jsonb;
  v_coupon_id   text := null;
  v_coupon_code text := null;
  v_per_customer int;
  v_used_by_customer int;
  v_order_id    uuid;
  v_token       uuid;
  v_number      text;
  v_club        jsonb := null;   -- [CLUBE]
begin
  select * into v_zone from delivery_zones
   where id = payload->>'delivery_zone_id' and active;
  if not found then raise exception 'BAIRRO_INDISPONIVEL'; end if;
  v_fee := v_zone.delivery_fee;

  v_priced := price_order_items(payload->'items');
  v_subtotal := (v_priced->>'subtotal')::numeric;

  v_phone := normalize_phone(payload#>>'{customer,phone}');
  if v_phone is not null then
    select id into v_customer_id from customers where phone_digits = v_phone;
  end if;
  if v_customer_id is null then
    insert into customers(name, phone, phone_digits, last_order_at)
    values (coalesce(payload#>>'{customer,name}',''), payload#>>'{customer,phone}', v_phone, now())
    returning id into v_customer_id;
  else
    update customers set name = coalesce(payload#>>'{customer,name}', name), last_order_at = now()
     where id = v_customer_id;
  end if;

  v_coupon := validate_coupon(payload->>'coupon_code', v_subtotal);
  if (v_coupon->>'valid')::boolean then
    v_coupon_id := v_coupon->>'coupon_id';
    v_coupon_code := v_coupon->>'code';
    select usage_limit_per_customer into v_per_customer from coupons where id = v_coupon_id;
    if v_per_customer is not null and v_per_customer > 0 then
      select count(*) into v_used_by_customer from coupon_usages
        where coupon_id = v_coupon_id and customer_id = v_customer_id;
      if v_used_by_customer >= v_per_customer then
        v_coupon_id := null; v_coupon_code := null;
      end if;
    end if;
  end if;
  if v_coupon_id is not null then
    v_discount := coalesce((v_coupon->>'discount')::numeric, 0);
  end if;
  -- [CLUBE] resgate de recompensa no site (exige o link secreto do cliente;
  --          não acumula com cupom; desconto calculado aqui, no servidor)
  if nullif(payload#>>'{club_reward,reward_id}', '') is not null then
    v_club := club_reserve_reward(v_customer_id, (payload#>>'{club_reward,reward_id}')::uuid,
                payload#>>'{club_reward,product_id}', v_priced, v_subtotal, 'site',
                payload#>>'{club_reward,token}', v_discount);
    v_discount := (v_club->>'discount')::numeric;
  end if;
  v_total := greatest(v_subtotal + v_fee - v_discount, 0);

  insert into customer_addresses(customer_id, street, number, complement, delivery_zone_id, reference, cep)
  values (v_customer_id, payload#>>'{address,street}', payload#>>'{address,number}',
          coalesce(payload#>>'{address,complement}',''), v_zone.id,
          coalesce(payload#>>'{address,reference}',''), coalesce(payload#>>'{address,cep}',''))
  returning id into v_address_id;

  v_number := 'AVLZ-' || lpad(nextval('order_number_seq')::text, 4, '0');

  insert into orders(
    order_number, customer_id, address_id, status, payment_method, change_for,
    subtotal, delivery_fee, discount, total, coupon_id, coupon_code, customer_notes,
    customer_name, customer_phone, delivery_zone_name, address_snapshot, channel)
  values (
    v_number, v_customer_id, v_address_id, 'recebido',
    (payload->>'payment_method')::payment_method, nullif(payload->>'change_for','')::numeric,
    v_subtotal, v_fee, v_discount, v_total, v_coupon_id, v_coupon_code,
    coalesce(payload->>'customer_notes',''),
    payload#>>'{customer,name}', payload#>>'{customer,phone}', v_zone.name,
    trim(both ' ' from coalesce(payload#>>'{address,street}','') || ', ' || coalesce(payload#>>'{address,number}','')),
    'site')
  returning id, public_token into v_order_id, v_token;

  perform insert_priced_items(v_order_id, v_priced->'items');

  -- [CLUBE] marca o resgate (mesma transação), registra indicação e contabiliza
  perform club_after_order_created(v_order_id, payload->>'referral_code', v_club, 'site');

  insert into order_status_history(order_id, previous_status, new_status, changed_by)
  values (v_order_id, null, 'recebido', null);

  if v_coupon_id is not null then
    insert into coupon_usages(coupon_id, order_id, customer_id)
    values (v_coupon_id, v_order_id, v_customer_id)
    on conflict (coupon_id, order_id) do nothing;
    update coupons set usage_count = usage_count + 1 where id = v_coupon_id;
  end if;

  return jsonb_build_object(
    'order_id', v_order_id, 'public_token', v_token, 'order_number', v_number,
    'total', v_total, 'subtotal', v_subtotal, 'delivery_fee', v_fee, 'discount', v_discount,
    'items', v_priced->'items', 'club_discount', coalesce((v_club->>'discount')::numeric, 0));
end $$;

create or replace function create_pdv_sale(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_req uuid; v_existing uuid; v_session uuid;
  v_priced jsonb; v_subtotal numeric; v_discount numeric := 0; v_total numeric;
  v_dtype text; v_dval numeric; v_max_pct numeric;
  v_needs_auth boolean := false; a record;
  v_methods text[]; p jsonb; v_pos int; v_sum numeric := 0; v_change numeric := 0;
  v_method text; v_amount numeric; v_received numeric; v_pay_method payment_method;
  v_count int; v_order uuid; v_number text; v_allow_neg boolean;
  v_club jsonb := null; v_club_customer uuid := null;   -- [CLUBE]
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  v_req := nullif(payload->>'client_request_id','')::uuid;
  if v_req is null then raise exception 'ID_DA_VENDA_OBRIGATORIO'; end if;

  -- anti-duplicação: o mesmo id (duplo clique / reenvio) devolve a venda já feita
  perform pg_advisory_xact_lock(hashtext('pdv_sale:' || v_req::text));
  select id into v_existing from orders where client_request_id = v_req;
  if v_existing is not null then
    return pdv_sale_result(v_existing) || jsonb_build_object('duplicate', true);
  end if;

  select id into v_session from cash_sessions where status = 'aberto' limit 1;
  if v_session is null then raise exception 'CAIXA_FECHADO'; end if;

  -- preço: MESMA regra do site
  v_priced := price_order_items(payload->'items');
  v_subtotal := (v_priced->>'subtotal')::numeric;

  -- desconto: operador até o limite configurado; acima disso precisa de admin
  v_dtype := payload#>>'{discount,type}';
  v_dval := coalesce((payload#>>'{discount,value}')::numeric, 0);
  if v_dval < 0 then raise exception 'DESCONTO_INVALIDO'; end if;
  if v_dval > 0 then
    if v_dtype = 'pct' then
      if v_dval > 100 then raise exception 'DESCONTO_INVALIDO'; end if;
      v_discount := round(v_subtotal * v_dval / 100, 2);
    elsif v_dtype = 'fixed' then
      v_discount := round(v_dval, 2);
    else
      raise exception 'DESCONTO_INVALIDO';
    end if;
    v_discount := least(v_discount, v_subtotal);
    if length(trim(coalesce(payload#>>'{discount,reason}', ''))) = 0 then raise exception 'MOTIVO_DO_DESCONTO_OBRIGATORIO'; end if;
    select operator_max_discount_pct into v_max_pct from pdv_settings where id = 1;
    if not is_admin() and v_discount > round(v_subtotal * coalesce(v_max_pct, 0) / 100, 2) then
      v_needs_auth := true;
    end if;
  end if;
  -- [CLUBE] cliente pelo telefone (opcional; cadastra se não existir) + resgate no balcão
  v_club_customer := club_resolve_customer(payload#>>'{customer,phone}',
                       coalesce(nullif(trim(payload#>>'{customer,name}'), ''), nullif(trim(payload->>'customer_name'), '')));
  if nullif(payload#>>'{club_reward,reward_id}', '') is not null then
    if v_club_customer is null then raise exception 'CLUBE_CLIENTE_OBRIGATORIO'; end if;
    v_club := club_reserve_reward(v_club_customer, (payload#>>'{club_reward,reward_id}')::uuid,
                payload#>>'{club_reward,product_id}', v_priced, v_subtotal, 'pdv', null, v_discount);
    v_discount := (v_club->>'discount')::numeric;
  end if;
  v_total := round(v_subtotal - v_discount, 2);

  v_allow_neg := coalesce((payload->>'allow_negative_stock')::boolean, false);
  if v_allow_neg and not is_admin() then v_needs_auth := true; end if;
  if v_needs_auth then
    select * into a from pdv_authorize(payload->>'authorization_pin');
  end if;

  -- pagamentos: valida ANTES de gravar qualquer coisa
  select array['Dinheiro','PIX','Cartão de Débito','Cartão de Crédito'] || coalesce(extra_payment_methods, '{}')
    into v_methods from pdv_settings where id = 1;
  v_count := jsonb_array_length(coalesce(payload->'payments', '[]'::jsonb));
  if v_total > 0 and v_count = 0 then raise exception 'PAGAMENTO_OBRIGATORIO'; end if;
  for p in select value from jsonb_array_elements(coalesce(payload->'payments', '[]'::jsonb)) loop
    v_method := p->>'method';
    v_amount := round((p->>'amount')::numeric, 2);
    v_received := nullif(p->>'received','')::numeric;
    if v_method is null or not (v_method = any(v_methods)) then raise exception 'FORMA_DE_PAGAMENTO_INVALIDA: %', coalesce(v_method,''); end if;
    if v_amount is null or v_amount <= 0 then raise exception 'VALOR_DE_PAGAMENTO_INVALIDO'; end if;
    if v_received is not null then
      if v_method <> 'Dinheiro' then raise exception 'TROCO_SO_EM_DINHEIRO'; end if;
      if v_received < v_amount then raise exception 'VALOR_RECEBIDO_MENOR'; end if;
      v_change := v_change + round(v_received - v_amount, 2);
    end if;
    v_sum := v_sum + v_amount;
  end loop;
  if round(v_sum, 2) <> v_total then
    raise exception 'PAGAMENTO_NAO_CONFERE: pago % / total %', round(v_sum, 2), v_total;
  end if;

  v_pay_method := case
    when v_count = 0 then 'Dinheiro'::payment_method
    when v_count > 1 then 'Dividido'::payment_method
    else case (payload#>>'{payments,0,method}')
           when 'Dinheiro' then 'Dinheiro'::payment_method
           when 'PIX' then 'PIX'::payment_method
           when 'Cartão de Débito' then 'Cartão de Débito'::payment_method
           when 'Cartão de Crédito' then 'Cartão de Crédito'::payment_method
           else 'Outro'::payment_method end
  end;

  v_number := 'PDV-' || lpad(nextval('order_number_seq')::text, 4, '0');
  insert into orders(order_number, status, payment_method, subtotal, delivery_fee, discount, total,
                     discount_reason, customer_notes, customer_name, delivery_zone_name, address_snapshot,
                     customer_id, customer_phone, channel, operator_id, operator_name, client_request_id, cash_session_id,
                     paid_at, change_given, confirmed_at)
  values (v_number, 'confirmado', v_pay_method, v_subtotal, 0, v_discount, v_total,
          coalesce(nullif(trim(coalesce(payload#>>'{discount,reason}','')), ''),
                   case when v_club is not null then 'Clube Avilez — recompensa' end),
          coalesce(payload->>'notes', ''),
          coalesce(nullif(trim(payload->>'customer_name'), ''), nullif(trim(payload#>>'{customer,name}'), ''), 'Balcão'),
          'Balcão', 'Retirada no balcão',
          v_club_customer, (select phone from customers where id = v_club_customer),
          'pdv', auth.uid(), staff_name(), v_req, v_session,
          now(), v_change, now())
  returning id into v_order;

  perform insert_priced_items(v_order, v_priced->'items');

  -- [CLUBE] marca o resgate (mesma transação), registra indicação e contabiliza
  perform club_after_order_created(v_order, payload->>'referral_code', v_club, 'pdv');

  v_pos := 0;
  for p in select value from jsonb_array_elements(coalesce(payload->'payments', '[]'::jsonb)) loop
    v_pos := v_pos + 1;
    v_received := nullif(p->>'received','')::numeric;
    insert into order_payments(order_id, method, amount, received, change, position)
    values (v_order, p->>'method', round((p->>'amount')::numeric, 2), v_received,
            case when v_received is null then 0 else round(v_received - (p->>'amount')::numeric, 2) end, v_pos);
  end loop;

  insert into order_status_history(order_id, previous_status, new_status, changed_by)
  values (v_order, null, 'confirmado', auth.uid());

  -- baixa de estoque na MESMA transação (falta de ingrediente desfaz a venda)
  perform consume_stock_core(v_order, v_allow_neg,
    'Baixa automática — venda PDV ' || v_number || case when v_allow_neg then ' (saldo negativo autorizado)' else '' end);

  if v_needs_auth then
    insert into cash_audit(session_id, action, reason, actor_id, actor_name, authorized_by, authorized_by_name)
    values (v_session, 'autorizar_venda ' || v_number,
            concat_ws(' | ', case when v_discount > 0 then 'desconto ' || v_discount end,
                             case when v_allow_neg then 'estoque negativo' end),
            auth.uid(), staff_name(), a.admin_id, a.admin_name);
  end if;

  return pdv_sale_result(v_order) || jsonb_build_object('club', club_receipt_info(v_order));   -- [CLUBE]
end $$;
