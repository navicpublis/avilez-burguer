import { useEffect, useState } from "react";

import { subscribeAdminOrderEvents } from "@/lib/realtime";

import {
  listOrders,
  getOrder,
  subscribe,
  ensureFullHistory,
  hydrateAdminOrders,
  type ManagedOrder,
} from "@/services/orders-store";
import { isSupabaseConfigured } from "@/lib/supabase";

/**
 * Recarga do histórico completo após eventos Realtime: AGRUPADA (debounce).
 * Uma mudança de status gera 2 eventos (orders + order_status_history); antes
 * cada um, em cada hook montado, baixava o histórico inteiro de novo.
 */
let debounceTimer: number | null = null;
function scheduleHydrate(delay = 1500) {
  if (debounceTimer != null) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    void hydrateAdminOrders();
  }, delay);
}

/**
 * HISTÓRICO COMPLETO de pedidos (com itens) — para Relatórios, Clientes e
 * Dashboard. Carrega sob demanda quando a tela é aberta. A aba Pedidos NÃO
 * usa este hook (usa o feed paginado: useOrdersFeed).
 */
export function useOrders(): ManagedOrder[] {
  const [orders, setOrders] = useState<ManagedOrder[]>(listOrders);
  useEffect(() => {
    const refresh = () => setOrders(listOrders());
    void ensureFullHistory();
    const unsubLocal = subscribe(refresh); // mirror local → re-render
    const unsubRealtime = subscribeAdminOrderEvents(() => {
      if (isSupabaseConfigured) scheduleHydrate();
      else refresh();
    });
    return () => {
      unsubLocal();
      unsubRealtime();
    };
  }, []);
  return orders;
}

/** Um pedido específico do mirror local (modo sem Supabase / telas antigas). */
export function useOrder(id: string): ManagedOrder | null {
  const [order, setOrder] = useState<ManagedOrder | null>(() => getOrder(id));
  useEffect(() => {
    const refresh = () => setOrder(getOrder(id));
    const unsubLocal = subscribe(refresh);
    return () => {
      unsubLocal();
    };
  }, [id]);
  return order;
}
