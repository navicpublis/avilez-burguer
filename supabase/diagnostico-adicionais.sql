-- ════════════════════════════════════════════════════════════════
-- AVILEZ BURGUER — diagnostico-adicionais.sql   (SOMENTE LEITURA)
-- NÃO é migration. Só SELECTs: não altera nada. Rode no SQL Editor
-- (que usa o papel postgres e enxerga tudo, ignorando a RLS).
-- ════════════════════════════════════════════════════════════════

-- 1) A tabela de adicionais do pedido existe? Com quais colunas/tipos?
select column_name, data_type, is_nullable
  from information_schema.columns
 where table_schema = 'public' and table_name = 'order_item_addons'
 order by ordinal_position;

-- 2) RLS ligada e quais policies existem? (RLS ligada + nenhuma policy =
--    o Admin recebe ZERO adicionais, mesmo eles estando gravados)
select c.relname as tabela, c.relrowsecurity as rls_ligada,
       coalesce(string_agg(p.polname, ', '), '(nenhuma policy)') as policies
  from pg_class c
  left join pg_policy p on p.polrelid = c.oid
 where c.relname in ('order_items', 'order_item_addons')
 group by c.relname, c.relrowsecurity;

-- 3) Itens cobrados ACIMA do preço atual do produto, com os adicionais que
--    o banco gravou para eles (explica valores como R$ 34,90 num produto de
--    R$ 30,00). "diferenca" deve bater com "soma_adicionais".
select o.order_number, o.created_at, oi.product_name_snapshot as produto,
       oi.quantity, oi.unit_price as preco_unitario_cobrado,
       p.price as preco_produto_hoje, p.promotional_price as promo_hoje,
       oi.unit_price - p.price as diferenca,
       coalesce(sum(a.price_snapshot * coalesce(a.quantity, 1)), 0) as soma_adicionais,
       string_agg(coalesce(a.quantity, 1) || 'x ' || a.addon_name_snapshot || ' (' || a.price_snapshot || ')', ', ') as adicionais_gravados
  from order_items oi
  join orders o on o.id = oi.order_id
  left join products p on p.id = oi.product_id
  left join order_item_addons a on a.order_item_id = oi.id
 where p.price is not null and oi.unit_price > p.price
 group by o.order_number, o.created_at, oi.id, oi.product_name_snapshot, oi.quantity, oi.unit_price, p.price, p.promotional_price
 order by o.created_at desc
 limit 50;

-- 4) Preços atuais dos adicionais (para conferir com o que foi cobrado)
select g.name as grupo, g.max_choices, a.id, a.name, a.price, a.available
  from addons a join addon_groups g on g.id = a.group_id
 order by g.sort_order, a.sort_order;
