-- ════════════════════════════════════════════════════════════════
-- AVILEZ BURGUER — 016_item_personalization.sql
-- Adicionais com QUANTIDADE + personalização POR UNIDADE + detalhamento
-- de preço (base / adicionais / total) gravado no pedido.
--
-- 100% INCREMENTAL E NÃO DESTRUTIVA:
--   • não apaga tabela, coluna nem linha; não altera pedidos existentes;
--   • só ADD COLUMN IF NOT EXISTS, CREATE ... IF NOT EXISTS, policies e
--     CREATE OR REPLACE das funções create_order / get_order_by_token;
--   • pode rodar mais de uma vez (idempotente).
-- Pedidos antigos continuam válidos: colunas novas ficam NULL e o app
-- calcula o detalhamento a partir de unit_price/price_snapshot.
--
-- Rode no SQL Editor DEPOIS das migrations 001→015.
-- ════════════════════════════════════════════════════════════════

-- 1) order_item_addons -------------------------------------------------
-- O 001 declarava addon_id uuid → addons(id) TEXT: o Postgres recusa essa FK
-- ("cannot be implemented") e a tabela NÃO era criada por ele, nem a policy
-- de leitura do admin (002). Se a sua tabela foi criada depois por outro
-- caminho, ela pode estar com RLS ligada e SEM policy → o create_order
-- (security definer) grava, mas o Admin lê ZERO adicionais. Aqui garantimos
-- tabela + colunas + policy, sem tocar nos dados que já existem.
create table if not exists order_item_addons (
  id                  uuid primary key default gen_random_uuid(),
  order_item_id       uuid not null references order_items(id) on delete cascade,
  addon_id            text,
  addon_name_snapshot text not null,
  price_snapshot      numeric(10,2) not null default 0
);
create index if not exists idx_item_addons_item on order_item_addons(order_item_id);

alter table order_item_addons add column if not exists quantity    int;
alter table order_item_addons add column if not exists unit_price  numeric(10,2);
alter table order_item_addons add column if not exists total_price numeric(10,2);
alter table order_item_addons add column if not exists addon_ref   text;   -- id do adicional no catálogo (sem FK: histórico nunca quebra)
alter table order_item_addons add column if not exists position    int;

-- linhas antigas: quantity NULL é lido como 1 pelo app (não reescrevemos histórico)
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'order_item_addons_quantity_chk') then
    alter table order_item_addons add constraint order_item_addons_quantity_chk
      check (quantity is null or quantity > 0) not valid;
  end if;
end $$;

-- 2) order_items: detalhamento da unidade ------------------------------
alter table order_items add column if not exists base_price   numeric(10,2);  -- preço base do produto
alter table order_items add column if not exists addons_total numeric(10,2);  -- soma dos adicionais (por unidade)
alter table order_items add column if not exists unit_label   text;           -- "Hambúrguer 1"
alter table order_items add column if not exists position     int;            -- ordem do item no pedido

-- 3) RLS / permissões de leitura do Admin -------------------------------
alter table order_item_addons enable row level security;
drop policy if exists oia_admin_all on order_item_addons;
create policy oia_admin_all on order_item_addons for all using (is_admin()) with check (is_admin());
grant select, insert, update, delete on order_item_addons to authenticated;
grant select, insert, update, delete on order_items       to authenticated;

-- 4) create_order --------------------------------------------------------
-- Mesmo contrato do 009 (payload/retorno), com:
--   • adicionais com quantidade: entradas repetidas são agrupadas e a soma
--     de "quantity" (padrão 1) vira a quantidade gravada;
--   • preço revalidado no CATÁLOGO: base do produto (promo válida) e preço de
--     cada adicional (por addon_ref). Itens/adicionais fora do catálogo (ex.:
--     o "Combo (...)" dinâmico) usam o preço enviado, como antes;
--   • quantidades inválidas são recusadas (QUANTIDADE_INVALIDA);
--   • grava base_price / addons_total / unit_label / position;
--   • devolve "items" com o detalhamento gravado (o site monta o WhatsApp
--     com ESTES valores → banco, Admin, comanda e WhatsApp iguais).
create or replace function create_order(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_zone        delivery_zones%rowtype;
  v_phone       text;
  v_customer_id uuid;
  v_address_id  uuid;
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
  it            jsonb;
  ad            jsonb;
  v_pos         int;
  v_item_id     uuid;
  v_base        numeric;
  v_qty         int;
  v_unit        numeric;
  v_line        numeric;
  v_addons      jsonb;
  v_addons_tot  numeric;
  v_items       jsonb := '[]'::jsonb;   -- itens já precificados (normalizados)
begin
  select * into v_zone from delivery_zones
   where id = payload->>'delivery_zone_id' and active;
  if not found then raise exception 'BAIRRO_INDISPONIVEL'; end if;
  v_fee := v_zone.delivery_fee;

  if jsonb_array_length(coalesce(payload->'items','[]'::jsonb)) = 0 then
    raise exception 'PEDIDO_VAZIO';
  end if;

  -- 1) precifica cada item UMA vez (mesma conta para subtotal e gravação)
  for it, v_pos in
    select e.value, e.ordinality::int
      from jsonb_array_elements(payload->'items') with ordinality e
  loop
    v_qty := coalesce((it->>'quantity')::int, 1);
    if v_qty < 1 or v_qty > 99 then raise exception 'QUANTIDADE_INVALIDA'; end if;

    -- preço base: catálogo (promo válida) > enviado
    select case when p.promotional_price is not null and p.promotional_price > 0
                     and p.promotional_price < p.price
                then p.promotional_price else p.price end
      into v_base
      from products p where p.id = nullif(it->>'product_id','');
    v_base := greatest(coalesce(v_base, (it->>'unit_price')::numeric, 0), 0);

    -- adicionais: valida quantidade, agrupa iguais, preço do catálogo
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

  -- cliente (upsert por telefone normalizado) — precisa vir antes do limite por cliente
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

  -- cupom: validação global no banco + limite POR CLIENTE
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
    customer_name, customer_phone, delivery_zone_name, address_snapshot)
  values (
    v_number, v_customer_id, v_address_id, 'recebido',
    (payload->>'payment_method')::payment_method, nullif(payload->>'change_for','')::numeric,
    v_subtotal, v_fee, v_discount, v_total, v_coupon_id, v_coupon_code,
    coalesce(payload->>'customer_notes',''),
    payload#>>'{customer,name}', payload#>>'{customer,phone}', v_zone.name,
    trim(both ' ' from coalesce(payload#>>'{address,street}','') || ', ' || coalesce(payload#>>'{address,number}','')))
  returning id, public_token into v_order_id, v_token;

  -- 2) grava itens e adicionais exatamente como precificados acima
  for it in select value from jsonb_array_elements(v_items) loop
    insert into order_items(order_id, product_id, product_name_snapshot, quantity, unit_price, subtotal, notes,
                            base_price, addons_total, unit_label, position)
    values (v_order_id, it->>'product_id', it->>'name', (it->>'quantity')::int,
            (it->>'unit_price')::numeric, (it->>'subtotal')::numeric, it->>'notes',
            (it->>'base_price')::numeric, (it->>'addons_total')::numeric, it->>'unit_label', (it->>'position')::int)
    returning id into v_item_id;

    for ad in select value from jsonb_array_elements(it->'addons') loop
      -- addon_id fica NULL de propósito (tipo varia entre instalações); a
      -- referência ao catálogo vai em addon_ref.
      insert into order_item_addons(order_item_id, addon_name_snapshot, price_snapshot,
                                    quantity, unit_price, total_price, addon_ref, position)
      values (v_item_id, ad->>'name', (ad->>'unit_price')::numeric,
              (ad->>'quantity')::int, (ad->>'unit_price')::numeric, (ad->>'total')::numeric,
              ad->>'addon_ref', (ad->>'position')::int);
    end loop;
  end loop;

  insert into order_status_history(order_id, previous_status, new_status, changed_by)
  values (v_order_id, null, 'recebido', null);

  -- registra uso do cupom (idempotente) + incrementa o contador global
  if v_coupon_id is not null then
    insert into coupon_usages(coupon_id, order_id, customer_id)
    values (v_coupon_id, v_order_id, v_customer_id)
    on conflict (coupon_id, order_id) do nothing;
    update coupons set usage_count = usage_count + 1 where id = v_coupon_id;
  end if;

  return jsonb_build_object(
    'order_id', v_order_id, 'public_token', v_token, 'order_number', v_number,
    'total', v_total, 'subtotal', v_subtotal, 'delivery_fee', v_fee, 'discount', v_discount,
    'items', v_items);
end $$;

grant execute on function create_order(jsonb) to anon, authenticated;

-- 5) get_order_by_token: devolve também os adicionais e a unidade ---------
create or replace function get_order_by_token(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o orders%rowtype; v_items jsonb; v_hist jsonb;
begin
  select * into o from orders where public_token = p_token;
  if not found then return null; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', oi.product_name_snapshot, 'quantity', oi.quantity,
           'unit_price', oi.unit_price, 'subtotal', oi.subtotal, 'notes', oi.notes,
           'base_price', oi.base_price, 'addons_total', oi.addons_total, 'unit_label', oi.unit_label,
           'addons', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'name', a.addon_name_snapshot,
                      'quantity', coalesce(a.quantity, 1),
                      'unit_price', coalesce(a.unit_price, a.price_snapshot),
                      'total', coalesce(a.total_price, coalesce(a.unit_price, a.price_snapshot) * coalesce(a.quantity, 1)))
                      order by a.position nulls last, a.id), '[]'::jsonb)
               from order_item_addons a where a.order_item_id = oi.id))
           order by oi.position nulls last, oi.id), '[]')
    into v_items from order_items oi where oi.order_id = o.id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'status', new_status, 'at', created_at) order by created_at), '[]')
    into v_hist from order_status_history where order_id = o.id;

  -- devolve só o necessário para o acompanhamento (sem expor outros dados)
  return jsonb_build_object(
    'order_number', o.order_number, 'status', o.status,
    'payment_method', o.payment_method, 'subtotal', o.subtotal,
    'delivery_fee', o.delivery_fee, 'discount', o.discount, 'total', o.total,
    'customer_name', o.customer_name, 'created_at', o.created_at,
    'delivered_at', o.delivered_at, 'items', v_items, 'history', v_hist);
end $$;

grant execute on function get_order_by_token(uuid) to anon, authenticated;
