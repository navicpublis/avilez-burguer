-- ════════════════════════════════════════════════════════════════
-- AVILEZ BURGUER — 017_orders_listing_performance.sql
-- Desempenho da aba Pedidos (paginação no servidor + filtros).
--
-- 100% NÃO DESTRUTIVA: só cria ÍNDICES (if not exists) e UMA função de
-- leitura. Não altera, move nem apaga nenhum dado. Pode rodar de novo.
-- Rode no SQL Editor depois da 016.
-- ════════════════════════════════════════════════════════════════

-- 1) Índices -----------------------------------------------------------
-- Paginação por cursor: ORDER BY created_at DESC, id DESC + filtro de data.
create index if not exists idx_orders_created_id
  on orders (created_at desc, id desc);

-- Filtro por status dentro de um período (ex.: "Entregues" nos últimos 7 dias)
-- e a lista de pedidos EM ANDAMENTO que fica fixada em "Hoje".
create index if not exists idx_orders_status_created
  on orders (status, created_at desc, id desc);

-- Detalhe sob demanda / linha do tempo de UM pedido.
create index if not exists idx_status_history_order_created
  on order_status_history (order_id, created_at);

-- (order_items(order_id) e order_item_addons(order_item_id) já têm índice
--  desde a 001/016.)

-- 2) Contagem por status no período (chips de filtro) -------------------
-- Uma consulta agregada no servidor em vez de baixar os pedidos para contar.
-- Só administradores ativos recebem números (os demais recebem {}).
create or replace function admin_order_counts(p_from timestamptz default null, p_to timestamptz default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when not is_admin() then '{}'::jsonb else coalesce((
    select jsonb_object_agg(status, n)
      from (
        select status::text as status, count(*) as n
          from orders
         where (p_from is null or created_at >= p_from)
           and (p_to   is null or created_at <  p_to)
         group by status
      ) t
  ), '{}'::jsonb) end;
$$;

revoke all on function admin_order_counts(timestamptz, timestamptz) from public;
grant execute on function admin_order_counts(timestamptz, timestamptz) to authenticated;

-- 3) Estatísticas atualizadas para o planejador usar os índices novos.
analyze orders;
analyze order_status_history;
