-- ════════════════════════════════════════════════════════════════
-- AVILEZ BURGUER — 018_pdv.sql
-- PDV (ponto de venda no balcão): papéis, caixa, pagamentos divididos,
-- venda transacional e relatórios.
--
-- 100% INCREMENTAL E NÃO DESTRUTIVA:
--   • só ADD COLUMN / CREATE ... IF NOT EXISTS / novos valores de enum /
--     CREATE OR REPLACE de funções; nenhuma tabela, coluna ou linha apagada;
--   • pedidos existentes ficam com origem 'site' (valor padrão);
--   • pode rodar mais de uma vez.
-- Rode no SQL Editor DEPOIS da 017.
-- ════════════════════════════════════════════════════════════════

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- 0) Novos valores de enum (precisam vir antes, fora de uso nesta transação)
alter type payment_method add value if not exists 'Cartão de Débito';
alter type payment_method add value if not exists 'Cartão de Crédito';
alter type payment_method add value if not exists 'Dividido';
alter type payment_method add value if not exists 'Outro';
alter type movement_type  add value if not exists 'estorno';

-- ════════════════════════ 1) PAPÉIS E PIN ════════════════════════
-- admin_profiles.role já existe ('Administrador'). Novo papel: 'Operador'
-- → só usa o PDV. Todos os perfis atuais continuam administradores.
alter table admin_profiles add column if not exists pin_hash text;

-- is_admin(): perfil ativo que NÃO é operador (mesma regra de antes para os
-- perfis existentes). Todas as policies/funções do Admin continuam usando-a.
create or replace function is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from admin_profiles p
     where p.id = auth.uid() and p.active and coalesce(p.role, 'Administrador') <> 'Operador'
  );
$$;

-- is_staff(): qualquer perfil ativo (administrador OU operador) → PDV.
create or replace function is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from admin_profiles p where p.id = auth.uid() and p.active);
$$;

create or replace function staff_name()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select display_name from admin_profiles where id = auth.uid()), 'Operador');
$$;

-- Segurança: o usuário pode editar o PRÓPRIO perfil (nome/foto), mas nunca
-- o papel, o "ativo" ou o PIN por update direto (operador virando admin).
create or replace function admin_profiles_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.role is distinct from old.role or new.active is distinct from old.active)
     and not is_admin() then
    raise exception 'NAO_AUTORIZADO';
  end if;
  if new.pin_hash is distinct from old.pin_hash
     and coalesce(current_setting('avilez.pin_update', true), '') <> '1' then
    raise exception 'NAO_AUTORIZADO';
  end if;
  return new;
end $$;
drop trigger if exists trg_admin_profiles_guard on admin_profiles;
create trigger trg_admin_profiles_guard before update on admin_profiles
  for each row execute function admin_profiles_guard();

-- Administrador define o PRÓPRIO PIN (4 a 8 dígitos) para autorizar ações
-- de operadores no balcão. Guardado com hash (bcrypt), nunca em texto.
create or replace function set_my_pin(p_pin text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_pin !~ '^\d{4,8}$' then raise exception 'PIN_INVALIDO'; end if;
  perform set_config('avilez.pin_update', '1', true);
  update admin_profiles set pin_hash = crypt(p_pin, gen_salt('bf')) where id = auth.uid();
end $$;

-- Quem autoriza: o próprio usuário se for admin; senão um admin pelo PIN.
-- Devolve (id, nome) do autorizador ou lança AUTORIZACAO_NECESSARIA.
create or replace function pdv_authorize(p_pin text)
returns table(admin_id uuid, admin_name text)
language plpgsql security definer set search_path = public, extensions as $$
begin
  if is_admin() then
    return query select auth.uid(), staff_name();
    return;
  end if;
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  if coalesce(p_pin, '') = '' then raise exception 'AUTORIZACAO_NECESSARIA'; end if;
  return query
    select p.id, p.display_name from admin_profiles p
     where p.active and coalesce(p.role, 'Administrador') <> 'Operador'
       and p.pin_hash is not null and p.pin_hash = crypt(p_pin, p.pin_hash)
     limit 1;
  if not found then raise exception 'PIN_INCORRETO'; end if;
end $$;

-- ═════════════════════ 2) CONFIGURAÇÃO DO PDV ═════════════════════
create table if not exists pdv_settings (
  id                     int primary key default 1 check (id = 1),
  extra_payment_methods  text[] not null default '{}',   -- "outras formas" (ex.: Vale-refeição)
  operator_max_discount_pct numeric(5,2) not null default 0, -- acima disso: PIN de admin
  updated_at             timestamptz not null default now()
);
insert into pdv_settings(id) values (1) on conflict (id) do nothing;

-- ═══════════════════════ 3) CAIXA ═══════════════════════
create table if not exists cash_sessions (
  id              uuid primary key default gen_random_uuid(),
  status          text not null default 'aberto' check (status in ('aberto','fechado')),
  opening_amount  numeric(10,2) not null check (opening_amount >= 0),
  opened_by       uuid,
  opened_by_name  text,
  opened_at       timestamptz not null default now(),
  opening_notes   text default '',
  closed_at       timestamptz,
  closed_by       uuid,
  closed_by_name  text
);
-- um único caixa: no máximo UMA sessão aberta por vez
create unique index if not exists uq_cash_single_open on cash_sessions ((true)) where status = 'aberto';
create index if not exists idx_cash_sessions_opened on cash_sessions (opened_at desc);

-- sangria / suprimento (nunca apagados; correção = cancelamento com motivo)
create table if not exists cash_movements (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references cash_sessions(id),
  type             text not null check (type in ('sangria','suprimento')),
  amount           numeric(10,2) not null check (amount > 0),
  reason           text not null check (length(trim(reason)) > 0),
  created_by       uuid,
  created_by_name  text,
  created_at       timestamptz not null default now(),
  cancelled_at     timestamptz,
  cancelled_by     uuid,
  cancelled_by_name text,
  cancel_reason    text
);
create index if not exists idx_cash_movements_session on cash_movements (session_id, created_at);

-- fechamento CONGELADO (histórico): cada fechamento é uma linha imutável.
-- Uma reabertura autorizada não altera fechamentos anteriores.
create table if not exists cash_closures (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references cash_sessions(id),
  summary          jsonb not null,            -- números no momento do fechamento
  expected_cash    numeric(10,2) not null,
  counted_cash     numeric(10,2) not null check (counted_cash >= 0),
  difference       numeric(10,2) not null,
  notes            text default '',
  closed_by        uuid,
  closed_by_name   text,
  closed_at        timestamptz not null default now()
);
create index if not exists idx_cash_closures_session on cash_closures (session_id, closed_at);

-- log de ações sensíveis do caixa (reabertura, correções)
create table if not exists cash_audit (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid references cash_sessions(id),
  action      text not null,
  reason      text default '',
  actor_id    uuid,
  actor_name  text,
  authorized_by uuid,
  authorized_by_name text,
  created_at  timestamptz not null default now()
);

-- ═══════════════════ 4) PEDIDOS: ORIGEM, OPERADOR, PAGAMENTOS ═══════════════════
alter table orders add column if not exists channel           text not null default 'site';
alter table orders add column if not exists operator_id       uuid;
alter table orders add column if not exists operator_name     text;
alter table orders add column if not exists client_request_id uuid;
alter table orders add column if not exists cash_session_id   uuid references cash_sessions(id);
alter table orders add column if not exists paid_at           timestamptz;
alter table orders add column if not exists change_given      numeric(10,2);
alter table orders add column if not exists discount_reason   text;
alter table orders add column if not exists cancelled_by      uuid;
alter table orders add column if not exists cancelled_by_name text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'orders_channel_chk') then
    alter table orders add constraint orders_channel_chk check (channel in ('site','pdv','manual'));
  end if;
end $$;
create unique index if not exists uq_orders_client_request on orders (client_request_id) where client_request_id is not null;
create index if not exists idx_orders_channel_created on orders (channel, created_at desc, id desc);
create index if not exists idx_orders_cash_session on orders (cash_session_id) where cash_session_id is not null;

create table if not exists order_payments (
  id         uuid primary key default gen_random_uuid(),
  order_id   uuid not null references orders(id) on delete cascade,
  method     text not null,
  amount     numeric(10,2) not null check (amount > 0),   -- valor que quita a venda
  received   numeric(10,2),                                -- dinheiro entregue pelo cliente
  change     numeric(10,2) not null default 0,             -- troco
  position   int,
  created_at timestamptz not null default now()
);
create index if not exists idx_order_payments_order on order_payments (order_id);
create index if not exists idx_order_payments_method on order_payments (method);

-- ═════════════════════ 5) RLS ═════════════════════
alter table pdv_settings   enable row level security;
alter table cash_sessions  enable row level security;
alter table cash_movements enable row level security;
alter table cash_closures  enable row level security;
alter table cash_audit     enable row level security;
alter table order_payments enable row level security;

-- leitura: equipe (admin/operador). Escrita: SÓ pelas funções abaixo.
drop policy if exists pdvset_staff_read on pdv_settings;
create policy pdvset_staff_read on pdv_settings for select using (is_staff());
drop policy if exists pdvset_admin_write on pdv_settings;
create policy pdvset_admin_write on pdv_settings for update using (is_admin()) with check (is_admin());
drop policy if exists cs_staff_read on cash_sessions;
create policy cs_staff_read on cash_sessions for select using (is_staff());
drop policy if exists cm_staff_read on cash_movements;
create policy cm_staff_read on cash_movements for select using (is_staff());
drop policy if exists cc_staff_read on cash_closures;
create policy cc_staff_read on cash_closures for select using (is_staff());
drop policy if exists ca_admin_read on cash_audit;
create policy ca_admin_read on cash_audit for select using (is_admin());
drop policy if exists op_admin_read on order_payments;
create policy op_admin_read on order_payments for select using (is_admin());

-- operador: lê só as vendas do PDV do caixa ABERTO (reimpressão / conferência)
drop policy if exists ord_staff_open_session on orders;
create policy ord_staff_open_session on orders for select using (
  is_staff() and channel = 'pdv'
  and cash_session_id in (select id from cash_sessions where status = 'aberto'));
drop policy if exists oi_staff_open_session on order_items;
create policy oi_staff_open_session on order_items for select using (
  is_staff() and exists (select 1 from orders o where o.id = order_id and o.channel = 'pdv'
    and o.cash_session_id in (select id from cash_sessions where status = 'aberto')));
drop policy if exists oia_staff_open_session on order_item_addons;
create policy oia_staff_open_session on order_item_addons for select using (
  is_staff() and exists (select 1 from order_items i join orders o on o.id = i.order_id
    where i.id = order_item_id and o.channel = 'pdv'
      and o.cash_session_id in (select id from cash_sessions where status = 'aberto')));
drop policy if exists op_staff_open_session on order_payments;
create policy op_staff_open_session on order_payments for select using (
  is_staff() and exists (select 1 from orders o where o.id = order_id and o.channel = 'pdv'
    and o.cash_session_id in (select id from cash_sessions where status = 'aberto')));

grant select on pdv_settings, cash_sessions, cash_movements, cash_closures, cash_audit, order_payments to authenticated;
grant update on pdv_settings to authenticated;

-- ═════════════ 6) PREÇO: UMA ÚNICA REGRA PARA SITE E PDV ═════════════
-- Extraída do create_order (016) sem mudar o resultado: base do produto pelo
-- catálogo (promo válida), adicionais agrupados com quantidade e preço do
-- catálogo, combo/itens fora do catálogo pelo valor enviado.
create or replace function price_order_items(p_items jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  it jsonb; v_pos int; v_base numeric; v_qty int; v_unit numeric; v_line numeric;
  v_addons jsonb; v_addons_tot numeric; v_subtotal numeric := 0; v_items jsonb := '[]'::jsonb;
begin
  if jsonb_array_length(coalesce(p_items, '[]'::jsonb)) = 0 then
    raise exception 'PEDIDO_VAZIO';
  end if;
  for it, v_pos in
    select e.value, e.ordinality::int from jsonb_array_elements(p_items) with ordinality e
  loop
    v_qty := coalesce((it->>'quantity')::int, 1);
    if v_qty < 1 or v_qty > 99 then raise exception 'QUANTIDADE_INVALIDA'; end if;

    v_base := null;
    select case when p.promotional_price is not null and p.promotional_price > 0
                     and p.promotional_price < p.price
                then p.promotional_price else p.price end
      into v_base
      from products p where p.id = nullif(it->>'product_id','');
    v_base := greatest(coalesce(v_base, (it->>'unit_price')::numeric, 0), 0);

    if exists (
      select 1 from jsonb_array_elements(coalesce(it->'addons','[]'::jsonb)) a
       where coalesce((a.value->>'quantity')::int, 1) < 1
          or coalesce((a.value->>'quantity')::int, 1) > 50
    ) then
      raise exception 'QUANTIDADE_INVALIDA';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
             'addon_ref', g.ref, 'name', g.name, 'unit_price', g.unit,
             'quantity', g.q, 'total', round(g.unit * g.q, 2), 'position', g.first_ord)
             order by g.first_ord), '[]'::jsonb),
           coalesce(sum(round(g.unit * g.q, 2)), 0)
      into v_addons, v_addons_tot
      from (
        select x.ref, x.name, x.unit, sum(x.q)::int as q, min(x.ord)::int as first_ord
          from (
            select nullif(coalesce(a.value->>'addon_ref', a.value->>'addon_id'), '') as ref,
                   coalesce(nullif(a.value->>'name',''), cat.name, '') as name,
                   greatest(coalesce(cat.price, (a.value->>'price')::numeric, 0), 0) as unit,
                   coalesce((a.value->>'quantity')::int, 1) as q,
                   a.ordinality as ord
              from jsonb_array_elements(coalesce(it->'addons','[]'::jsonb)) with ordinality a
              left join addons cat
                on cat.id = nullif(coalesce(a.value->>'addon_ref', a.value->>'addon_id'), '')
          ) x
         group by x.ref, x.name, x.unit
      ) g;

    v_unit := round(v_base + v_addons_tot, 2);
    v_line := round(v_unit * v_qty, 2);
    v_subtotal := v_subtotal + v_line;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'position', v_pos,
      'product_id', nullif(it->>'product_id',''),
      'name', coalesce(it->>'name',''),
      'quantity', v_qty,
      'base_price', v_base,
      'addons_total', v_addons_tot,
      'unit_price', v_unit,
      'subtotal', v_line,
      'notes', coalesce(it->>'notes',''),
      'unit_label', nullif(it->>'unit_label',''),
      'addons', v_addons));
  end loop;
  return jsonb_build_object('items', v_items, 'subtotal', round(v_subtotal, 2));
end $$;
revoke all on function price_order_items(jsonb) from public, anon, authenticated;

-- grava itens/adicionais já precificados (site e PDV)
create or replace function insert_priced_items(p_order_id uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare it jsonb; ad jsonb; v_item_id uuid;
begin
  for it in select value from jsonb_array_elements(p_items) loop
    insert into order_items(order_id, product_id, product_name_snapshot, quantity, unit_price, subtotal, notes,
                            base_price, addons_total, unit_label, position)
    values (p_order_id, it->>'product_id', it->>'name', (it->>'quantity')::int,
            (it->>'unit_price')::numeric, (it->>'subtotal')::numeric, it->>'notes',
            (it->>'base_price')::numeric, (it->>'addons_total')::numeric, it->>'unit_label', (it->>'position')::int)
    returning id into v_item_id;
    for ad in select value from jsonb_array_elements(it->'addons') loop
      insert into order_item_addons(order_item_id, addon_name_snapshot, price_snapshot,
                                    quantity, unit_price, total_price, addon_ref, position)
      values (v_item_id, ad->>'name', (ad->>'unit_price')::numeric,
              (ad->>'quantity')::int, (ad->>'unit_price')::numeric, (ad->>'total')::numeric,
              ad->>'addon_ref', (ad->>'position')::int);
    end loop;
  end loop;
end $$;
revoke all on function insert_priced_items(uuid, jsonb) from public, anon, authenticated;

-- create_order (site): mesmo contrato e resultado da 016, agora usando a
-- precificação compartilhada.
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
    'items', v_priced->'items');
end $$;
grant execute on function create_order(jsonb) to anon, authenticated;

-- ═════════════════════ 7) ESTOQUE ═════════════════════
-- Núcleo da baixa (igual ao 007) + opção de permitir saldo negativo quando
-- um administrador autoriza. Idempotente: nunca baixa duas vezes.
create or replace function consume_stock_core(p_order_id uuid, p_allow_negative boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare r record; v_prev numeric; v_new numeric; v_falta text := '';
begin
  if exists (select 1 from stock_movements where order_id = p_order_id and type = 'saida_automatica') then
    return;
  end if;
  if not p_allow_negative then
    for r in
      select rec.ingredient_id, i.name, i.current_stock, sum(rec.quantity * oi.quantity) as need
        from order_items oi
        join recipes rec on rec.product_id = oi.product_id
        join ingredients i on i.id = rec.ingredient_id
       where oi.order_id = p_order_id and oi.product_id is not null
       group by rec.ingredient_id, i.name, i.current_stock
    loop
      if coalesce(r.current_stock,0) < r.need then
        v_falta := v_falta || case when v_falta = '' then '' else ', ' end || r.name;
      end if;
    end loop;
    if v_falta <> '' then raise exception 'ESTOQUE_INSUFICIENTE: %', v_falta; end if;
  end if;
  for r in
    select rec.ingredient_id, sum(rec.quantity * oi.quantity) as need
      from order_items oi
      join recipes rec on rec.product_id = oi.product_id
     where oi.order_id = p_order_id and oi.product_id is not null
     group by rec.ingredient_id
  loop
    select current_stock into v_prev from ingredients where id = r.ingredient_id for update;
    v_new := coalesce(v_prev,0) - r.need;
    update ingredients set current_stock = v_new where id = r.ingredient_id;
    insert into stock_movements(ingredient_id, type, quantity, previous_stock, new_stock, order_id, reason, created_by)
    values (r.ingredient_id, 'saida_automatica', r.need, v_prev, v_new, p_order_id, p_reason, auth.uid());
  end loop;
end $$;
revoke all on function consume_stock_core(uuid, boolean, text) from public, anon, authenticated;

-- mantém a função antiga (site) com o mesmo comportamento
create or replace function consume_stock_for_order(p_order_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform consume_stock_core(p_order_id, false, 'Baixa automática por confirmação de pedido');
end $$;
revoke execute on function consume_stock_for_order(uuid) from anon, authenticated;

-- estorno: devolve o que a venda baixou (uma única vez), sem apagar nada
create or replace function restock_order(p_order_id uuid, p_reason text)
returns int language plpgsql security definer set search_path = public as $$
declare r record; v_prev numeric; v_new numeric; n int := 0;
begin
  if exists (select 1 from stock_movements where order_id = p_order_id and type = 'estorno') then
    return 0;
  end if;
  for r in
    select ingredient_id, sum(quantity) as qty from stock_movements
     where order_id = p_order_id and type = 'saida_automatica' group by ingredient_id
  loop
    select current_stock into v_prev from ingredients where id = r.ingredient_id for update;
    v_new := coalesce(v_prev,0) + r.qty;
    update ingredients set current_stock = v_new where id = r.ingredient_id;
    insert into stock_movements(ingredient_id, type, quantity, previous_stock, new_stock, order_id, reason, created_by)
    values (r.ingredient_id, 'estorno', r.qty, v_prev, v_new, p_order_id, p_reason, auth.uid());
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function restock_order(uuid, text) from public, anon, authenticated;

-- ═════════════════════ 8) CAIXA: FUNÇÕES ═════════════════════
create or replace function cash_session_summary(p_session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s cash_sessions%rowtype; v jsonb;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  select * into s from cash_sessions where id = p_session_id;
  if not found then raise exception 'CAIXA_NAO_ENCONTRADO'; end if;
  with sales as (
    select * from orders where cash_session_id = s.id and channel = 'pdv'
  ), pays as (
    select p.method, sum(p.amount) as total, count(*) as n
      from order_payments p join sales o on o.id = p.order_id
     where o.status <> 'cancelado' group by p.method
  ), mov as (
    select type, sum(amount) as total, count(*) as n from cash_movements
     where session_id = s.id and cancelled_at is null group by type
  )
  select jsonb_build_object(
    'session_id', s.id, 'status', s.status,
    'opened_at', s.opened_at, 'opened_by_name', s.opened_by_name,
    'opening_amount', s.opening_amount,
    'sales_count',     (select count(*) from sales where status <> 'cancelado'),
    'sales_total',     coalesce((select sum(total) from sales where status <> 'cancelado'), 0),
    'discount_total',  coalesce((select sum(discount) from sales where status <> 'cancelado'), 0),
    'cancelled_count', (select count(*) from sales where status = 'cancelado'),
    'cancelled_total', coalesce((select sum(total) from sales where status = 'cancelado'), 0),
    'by_method',       coalesce((select jsonb_object_agg(method, total) from pays), '{}'::jsonb),
    'cash_sales',      coalesce((select total from pays where method = 'Dinheiro'), 0),
    'pix_sales',       coalesce((select total from pays where method = 'PIX'), 0),
    'card_sales',      coalesce((select sum(total) from pays where method in ('Cartão de Débito','Cartão de Crédito')), 0),
    'other_sales',     coalesce((select sum(total) from pays where method not in ('Dinheiro','PIX','Cartão de Débito','Cartão de Crédito')), 0),
    'sangrias',        coalesce((select total from mov where type = 'sangria'), 0),
    'sangrias_count',  coalesce((select n from mov where type = 'sangria'), 0),
    'suprimentos',     coalesce((select total from mov where type = 'suprimento'), 0),
    'suprimentos_count', coalesce((select n from mov where type = 'suprimento'), 0)
  ) into v;
  -- dinheiro esperado na gaveta = inicial + vendas em dinheiro + suprimentos − sangrias
  v := v || jsonb_build_object('expected_cash',
         round((v->>'opening_amount')::numeric + (v->>'cash_sales')::numeric
               + (v->>'suprimentos')::numeric - (v->>'sangrias')::numeric, 2));
  return v;
end $$;

create or replace function pdv_current_session()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  select id into v_id from cash_sessions where status = 'aberto' limit 1;
  if v_id is null then return null; end if;
  return cash_session_summary(v_id);
end $$;

create or replace function open_cash_session(p_opening_amount numeric, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_opening_amount is null or p_opening_amount < 0 then raise exception 'VALOR_INVALIDO'; end if;
  perform pg_advisory_xact_lock(hashtext('avilez_cash'));
  if exists (select 1 from cash_sessions where status = 'aberto') then
    raise exception 'CAIXA_JA_ABERTO';
  end if;
  insert into cash_sessions(opening_amount, opened_by, opened_by_name, opening_notes)
  values (round(p_opening_amount, 2), auth.uid(), staff_name(), coalesce(p_notes, ''))
  returning id into v_id;
  return cash_session_summary(v_id);
end $$;

create or replace function add_cash_movement(p_type text, p_amount numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_sum jsonb;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_type not in ('sangria','suprimento') then raise exception 'TIPO_INVALIDO'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'VALOR_INVALIDO'; end if;
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  perform pg_advisory_xact_lock(hashtext('avilez_cash'));
  select id into v_id from cash_sessions where status = 'aberto' for update;
  if v_id is null then raise exception 'CAIXA_FECHADO'; end if;
  if p_type = 'sangria' then
    v_sum := cash_session_summary(v_id);
    if round(p_amount, 2) > (v_sum->>'expected_cash')::numeric then
      raise exception 'SALDO_INSUFICIENTE';
    end if;
  end if;
  insert into cash_movements(session_id, type, amount, reason, created_by, created_by_name)
  values (v_id, p_type, round(p_amount, 2), trim(p_reason), auth.uid(), staff_name());
  return cash_session_summary(v_id);
end $$;

-- correção de movimentação: cancela (com motivo e autorização), nunca apaga
create or replace function cancel_cash_movement(p_movement_id uuid, p_reason text, p_pin text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record; m cash_movements%rowtype;
begin
  select * into a from pdv_authorize(p_pin);
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  select * into m from cash_movements where id = p_movement_id for update;
  if not found then raise exception 'MOVIMENTACAO_NAO_ENCONTRADA'; end if;
  if m.cancelled_at is not null then return cash_session_summary(m.session_id); end if;
  if (select status from cash_sessions where id = m.session_id) <> 'aberto' then raise exception 'CAIXA_FECHADO'; end if;
  update cash_movements set cancelled_at = now(), cancelled_by = a.admin_id, cancelled_by_name = a.admin_name,
         cancel_reason = trim(p_reason) where id = m.id;
  insert into cash_audit(session_id, action, reason, actor_id, actor_name, authorized_by, authorized_by_name)
  values (m.session_id, 'cancelar_' || m.type, trim(p_reason), auth.uid(), staff_name(), a.admin_id, a.admin_name);
  return cash_session_summary(m.session_id);
end $$;

create or replace function close_cash_session(p_counted_cash numeric, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_sum jsonb; v_expected numeric; v_closure uuid;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_counted_cash is null or p_counted_cash < 0 then raise exception 'VALOR_INVALIDO'; end if;
  perform pg_advisory_xact_lock(hashtext('avilez_cash'));
  select id into v_id from cash_sessions where status = 'aberto' for update;
  if v_id is null then raise exception 'CAIXA_FECHADO'; end if;
  v_sum := cash_session_summary(v_id);
  v_expected := (v_sum->>'expected_cash')::numeric;
  insert into cash_closures(session_id, summary, expected_cash, counted_cash, difference, notes, closed_by, closed_by_name)
  values (v_id, v_sum, v_expected, round(p_counted_cash, 2), round(p_counted_cash - v_expected, 2),
          coalesce(p_notes, ''), auth.uid(), staff_name())
  returning id into v_closure;
  update cash_sessions set status = 'fechado', closed_at = now(), closed_by = auth.uid(), closed_by_name = staff_name()
   where id = v_id;
  return (select to_jsonb(c) from cash_closures c where c.id = v_closure);
end $$;

-- reabrir: só o ÚLTIMO caixa, só com autorização de admin; os fechamentos
-- anteriores continuam salvos (não são alterados nem apagados).
create or replace function reopen_cash_session(p_session_id uuid, p_reason text, p_pin text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record;
begin
  select * into a from pdv_authorize(p_pin);
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  perform pg_advisory_xact_lock(hashtext('avilez_cash'));
  if exists (select 1 from cash_sessions where status = 'aberto') then raise exception 'CAIXA_JA_ABERTO'; end if;
  if p_session_id <> (select id from cash_sessions order by opened_at desc limit 1) then
    raise exception 'SO_ULTIMO_CAIXA';
  end if;
  update cash_sessions set status = 'aberto', closed_at = null, closed_by = null, closed_by_name = null
   where id = p_session_id and status = 'fechado';
  if not found then raise exception 'CAIXA_NAO_ENCONTRADO'; end if;
  insert into cash_audit(session_id, action, reason, actor_id, actor_name, authorized_by, authorized_by_name)
  values (p_session_id, 'reabrir', trim(p_reason), auth.uid(), staff_name(), a.admin_id, a.admin_name);
  return cash_session_summary(p_session_id);
end $$;

-- ═════════════════════ 9) VENDA DO PDV (transação única) ═════════════════════
-- payload: {
--   client_request_id: uuid (obrigatório — repetir = mesma venda, sem duplicar),
--   items: [... mesmo formato do site ...],
--   discount: { type: 'fixed'|'pct', value: number, reason: text } | null,
--   payments: [{ method, amount, received? }],
--   customer_name?, notes?, allow_negative_stock?: bool, authorization_pin?
-- }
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
                     channel, operator_id, operator_name, client_request_id, cash_session_id,
                     paid_at, change_given, confirmed_at)
  values (v_number, 'confirmado', v_pay_method, v_subtotal, 0, v_discount, v_total,
          nullif(trim(coalesce(payload#>>'{discount,reason}','')), ''),
          coalesce(payload->>'notes', ''),
          coalesce(nullif(trim(payload->>'customer_name'), ''), 'Balcão'),
          'Balcão', 'Retirada no balcão',
          'pdv', auth.uid(), staff_name(), v_req, v_session,
          now(), v_change, now())
  returning id into v_order;

  perform insert_priced_items(v_order, v_priced->'items');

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

  return pdv_sale_result(v_order);
end $$;

-- resultado padrão de uma venda (usado na criação e na repetição)
create or replace function pdv_sale_result(p_order_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'order_id', o.id, 'order_number', o.order_number, 'created_at', o.created_at,
    'status', o.status, 'subtotal', o.subtotal, 'discount', o.discount, 'total', o.total,
    'change', coalesce(o.change_given, 0), 'operator_name', o.operator_name,
    'customer_name', o.customer_name, 'notes', o.customer_notes,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', i.product_id, 'name', i.product_name_snapshot, 'quantity', i.quantity,
        'base_price', i.base_price, 'addons_total', i.addons_total, 'unit_price', i.unit_price,
        'subtotal', i.subtotal, 'notes', i.notes, 'unit_label', i.unit_label,
        'addons', coalesce((select jsonb_agg(jsonb_build_object(
            'addon_ref', a.addon_ref, 'name', a.addon_name_snapshot, 'quantity', coalesce(a.quantity,1),
            'unit_price', coalesce(a.unit_price, a.price_snapshot),
            'total', coalesce(a.total_price, coalesce(a.unit_price, a.price_snapshot) * coalesce(a.quantity,1)))
            order by a.position nulls last, a.id) from order_item_addons a where a.order_item_id = i.id), '[]'::jsonb))
        order by i.position nulls last, i.id) from order_items i where i.order_id = o.id), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object('method', p.method, 'amount', p.amount, 'received', p.received, 'change', p.change)
        order by p.position) from order_payments p where p.order_id = o.id), '[]'::jsonb))
  from orders o where o.id = p_order_id;
$$;
revoke all on function pdv_sale_result(uuid) from public, anon, authenticated;

-- ═════════════════════ 10) CANCELAMENTO (qualquer pedido) ═════════════════════
-- Motivo e responsável obrigatórios; a venda é preservada (status cancelado);
-- estorno de estoque opcional (uma única vez). Operador precisa do PIN.
create or replace function cancel_order_v2(p_order_id uuid, p_reason text, p_restock boolean default false, p_pin text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a record; o orders%rowtype; n int := 0;
begin
  select * into a from pdv_authorize(p_pin);
  if length(trim(coalesce(p_reason,''))) = 0 then raise exception 'MOTIVO_OBRIGATORIO'; end if;
  select * into o from orders where id = p_order_id for update;
  if not found then raise exception 'PEDIDO_NAO_ENCONTRADO'; end if;
  if o.status = 'cancelado' then
    return jsonb_build_object('order_id', o.id, 'status', o.status, 'restocked', 0);
  end if;
  if o.channel = 'pdv' and o.cash_session_id is not null
     and (select status from cash_sessions where id = o.cash_session_id) <> 'aberto' then
    raise exception 'CAIXA_DA_VENDA_FECHADO';
  end if;
  update orders set status = 'cancelado', cancelled_at = now(), cancellation_reason = trim(p_reason),
         cancelled_by = a.admin_id, cancelled_by_name = a.admin_name
   where id = o.id;
  insert into order_status_history(order_id, previous_status, new_status, changed_by)
  values (o.id, o.status, 'cancelado', a.admin_id);
  if p_restock then
    n := restock_order(o.id, 'Estorno por cancelamento — ' || coalesce(o.order_number, '') || ': ' || trim(p_reason));
  end if;
  if o.cash_session_id is not null then
    insert into cash_audit(session_id, action, reason, actor_id, actor_name, authorized_by, authorized_by_name)
    values (o.cash_session_id, 'cancelar_venda ' || coalesce(o.order_number, ''), trim(p_reason),
            auth.uid(), staff_name(), a.admin_id, a.admin_name);
  end if;
  return jsonb_build_object('order_id', o.id, 'status', 'cancelado', 'restocked', n);
end $$;

-- operador acompanha a venda do balcão: Em produção → Entregue (só vendas do
-- PDV do caixa aberto; o resto do fluxo continua exclusivo do Admin)
create or replace function pdv_set_status(p_order_id uuid, p_status order_status)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o orders%rowtype;
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  if p_status not in ('producao','entregue') then raise exception 'STATUS_INVALIDO'; end if;
  select * into o from orders where id = p_order_id for update;
  if not found or o.channel <> 'pdv' then raise exception 'PEDIDO_NAO_ENCONTRADO'; end if;
  if o.status in ('cancelado','entregue') or o.status = p_status then
    return jsonb_build_object('order_id', o.id, 'status', o.status);
  end if;
  if not is_admin() and (o.cash_session_id is null
     or (select status from cash_sessions where id = o.cash_session_id) <> 'aberto') then
    raise exception 'NAO_AUTORIZADO';
  end if;
  update orders set status = p_status,
         production_started_at = case when p_status = 'producao' and production_started_at is null then now() else production_started_at end,
         delivered_at = case when p_status = 'entregue' and delivered_at is null then now() else delivered_at end
   where id = o.id;
  insert into order_status_history(order_id, previous_status, new_status, changed_by)
  values (o.id, o.status, p_status, auth.uid());
  return jsonb_build_object('order_id', o.id, 'status', p_status);
end $$;

-- ═════════════════════ 11) RELATÓRIOS DO PDV (no servidor) ═════════════════════
-- filtros: período, operador, forma de pagamento, produto
create or replace function pdv_report(p_from timestamptz default null, p_to timestamptz default null,
  p_operator uuid default null, p_method text default null, p_product text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not is_admin() then raise exception 'NAO_AUTORIZADO'; end if;
  with s as (
    select o.* from orders o
     where o.channel = 'pdv'
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and (p_operator is null or o.operator_id = p_operator)
       and (p_method is null or exists (select 1 from order_payments p where p.order_id = o.id and p.method = p_method))
       and (p_product is null or exists (select 1 from order_items i where i.order_id = o.id and i.product_id = p_product))
  ), ok as (select * from s where status <> 'cancelado')
  select jsonb_build_object(
    'revenue', coalesce((select sum(total) from ok), 0),
    'sales_count', (select count(*) from ok),
    'avg_ticket', coalesce((select round(avg(total), 2) from ok), 0),
    'discount_total', coalesce((select sum(discount) from ok), 0),
    'cancelled_count', (select count(*) from s where status = 'cancelado'),
    'cancelled_total', coalesce((select sum(total) from s where status = 'cancelado'), 0),
    'by_method', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'total', total, 'count', n) order by total desc)
        from (select p.method, sum(p.amount) total, count(*) n from order_payments p join ok on ok.id = p.order_id group by p.method) x), '[]'::jsonb),
    'top_products', coalesce((select jsonb_agg(jsonb_build_object('product_id', product_id, 'name', name, 'qty', qty, 'revenue', revenue) order by qty desc)
        from (select i.product_id, max(i.product_name_snapshot) as name, sum(i.quantity) qty, sum(i.subtotal) revenue
                from order_items i join ok on ok.id = i.order_id group by i.product_id order by qty desc limit 10) x), '[]'::jsonb),
    'by_operator', coalesce((select jsonb_agg(jsonb_build_object('operator_id', operator_id, 'name', name, 'total', total, 'count', n) order by total desc)
        from (select operator_id, max(operator_name) name, sum(total) total, count(*) n from ok group by operator_id) x), '[]'::jsonb),
    'cash_movements', coalesce((select jsonb_agg(jsonb_build_object('type', m.type, 'amount', m.amount, 'reason', m.reason,
          'by', m.created_by_name, 'at', m.created_at, 'cancelled', m.cancelled_at is not null) order by m.created_at desc)
        from (select * from cash_movements m
               where (p_from is null or m.created_at >= p_from) and (p_to is null or m.created_at < p_to)
               order by m.created_at desc limit 200) m), '[]'::jsonb)
  ) into v;
  return v;
end $$;

-- lista paginada (cursor created_at,id) com os mesmos filtros
create or replace function pdv_sales_page(p_from timestamptz default null, p_to timestamptz default null,
  p_operator uuid default null, p_method text default null, p_product text default null,
  p_cursor_created timestamptz default null, p_cursor_id uuid default null, p_limit int default 20)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb; v_lim int := least(greatest(coalesce(p_limit, 20), 1), 100);
begin
  if not is_staff() then raise exception 'NAO_AUTORIZADO'; end if;
  select coalesce(jsonb_agg(r order by r.created_at desc, r.id desc), '[]'::jsonb) into v from (
    select o.id, o.order_number, o.created_at, o.status, o.total, o.discount, o.payment_method,
           o.operator_name, o.customer_name, o.change_given, o.cancellation_reason, o.cancelled_by_name,
           (select coalesce(sum(quantity), 0) from order_items i where i.order_id = o.id) as item_count,
           (select coalesce(jsonb_agg(jsonb_build_object('method', p.method, 'amount', p.amount) order by p.position), '[]'::jsonb)
              from order_payments p where p.order_id = o.id) as payments
      from orders o
     where o.channel = 'pdv'
       -- operador: só o caixa aberto; admin: tudo
       and (is_admin() or o.cash_session_id in (select id from cash_sessions where status = 'aberto'))
       and (p_from is null or o.created_at >= p_from)
       and (p_to is null or o.created_at < p_to)
       and (p_operator is null or o.operator_id = p_operator)
       and (p_method is null or exists (select 1 from order_payments p where p.order_id = o.id and p.method = p_method))
       and (p_product is null or exists (select 1 from order_items i where i.order_id = o.id and i.product_id = p_product))
       and (p_cursor_created is null or o.created_at < p_cursor_created
            or (o.created_at = p_cursor_created and o.id < p_cursor_id))
     order by o.created_at desc, o.id desc
     limit v_lim + 1
  ) r;
  return v;
end $$;

-- mais vendidos (para os atalhos do PDV): últimos 30 dias, site + PDV
create or replace function pdv_top_products(p_limit int default 8)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when not is_staff() then '[]'::jsonb else coalesce((
    select jsonb_agg(product_id order by qty desc) from (
      select i.product_id, sum(i.quantity) qty
        from order_items i join orders o on o.id = i.order_id
       where o.created_at >= now() - interval '30 days' and o.status <> 'cancelado' and i.product_id is not null
       group by i.product_id order by qty desc limit least(greatest(p_limit, 1), 30)) x), '[]'::jsonb) end;
$$;

-- histórico de caixas (fechamentos congelados)
create or replace function pdv_cash_history(p_limit int default 30)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when not is_admin() then '[]'::jsonb else coalesce((
    select jsonb_agg(x order by x.opened_at desc) from (
      select s.id, s.status, s.opened_at, s.opened_by_name, s.opening_amount, s.closed_at, s.closed_by_name,
             (select to_jsonb(c) from cash_closures c where c.session_id = s.id order by c.closed_at desc limit 1) as last_closure,
             (select count(*) from cash_closures c where c.session_id = s.id) as closures
        from cash_sessions s order by s.opened_at desc limit least(greatest(p_limit, 1), 200)) x), '[]'::jsonb) end;
$$;

-- ═════════════════════ 12) PERMISSÕES DE EXECUÇÃO ═════════════════════
revoke all on function set_my_pin(text), pdv_authorize(text), cash_session_summary(uuid), pdv_current_session(),
  open_cash_session(numeric, text), add_cash_movement(text, numeric, text), cancel_cash_movement(uuid, text, text),
  close_cash_session(numeric, text), reopen_cash_session(uuid, text, text), create_pdv_sale(jsonb),
  cancel_order_v2(uuid, text, boolean, text), pdv_report(timestamptz, timestamptz, uuid, text, text),
  pdv_sales_page(timestamptz, timestamptz, uuid, text, text, timestamptz, uuid, int),
  pdv_top_products(int), pdv_cash_history(int), pdv_set_status(uuid, order_status), is_staff(), staff_name() from public, anon;
grant execute on function set_my_pin(text), cash_session_summary(uuid), pdv_current_session(),
  open_cash_session(numeric, text), add_cash_movement(text, numeric, text), cancel_cash_movement(uuid, text, text),
  close_cash_session(numeric, text), reopen_cash_session(uuid, text, text), create_pdv_sale(jsonb),
  cancel_order_v2(uuid, text, boolean, text), pdv_report(timestamptz, timestamptz, uuid, text, text),
  pdv_sales_page(timestamptz, timestamptz, uuid, text, text, timestamptz, uuid, int),
  pdv_top_products(int), pdv_cash_history(int), pdv_set_status(uuid, order_status), is_staff(), staff_name() to authenticated;
-- pdv_authorize é interna (só chamada pelas funções acima)
revoke all on function pdv_authorize(text) from authenticated;
