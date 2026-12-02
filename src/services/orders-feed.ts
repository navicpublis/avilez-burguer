/**
 * orders-feed — listagem da ABA PEDIDOS com carregamento inteligente.
 *
 *  • Abre em "Hoje" + pedidos EM ANDAMENTO de qualquer dia (regra atual: o que
 *    está em aberto nunca some da tela).
 *  • Paginação REAL no Supabase: 20 por vez, cursor (created_at, id) — sem
 *    duplicar nem pular pedidos quando chegam pedidos novos entre as páginas.
 *  • Filtros de período (hoje/ontem/7/30 dias/personalizado/tudo), status e
 *    busca aplicados NO SERVIDOR. "Tudo" só é consultado quando pedido.
 *  • A listagem traz só a tabela `orders` + nº de itens. Itens, adicionais,
 *    histórico e endereço completo: sob demanda (useOrderDetail).
 *  • Realtime incremental por um canal ÚNICO: pedido novo entra no topo (se
 *    casar com o filtro), mudança de status atualiza só aquele card.
 *
 * Sem Supabase (modo local/dev), o mesmo contrato é atendido a partir do
 * mirror local, com os mesmos filtros e "páginas".
 */
import { useEffect, useState, useSyncExternalStore } from "react";

import { isSupabaseConfigured } from "@/lib/supabase";
import { subscribeAdminOrderEvents, type AdminOrderEvent } from "@/lib/realtime";
import {
  ACTIVE_STATUSES,
  fetchActiveOrders,
  fetchOrderCounts,
  fetchOrderDetail,
  fetchOrderRow,
  fetchOrdersPage,
  fetchRecentOrdersLite,
  rowToManagedOrder,
} from "@/lib/db";
import { getOrder, listOrders, onOrderPatched, subscribe as subscribeMirror, type ManagedOrder, type OrderPatch } from "./orders-store";
import type { OrderStatus } from "./order-status";

export const PAGE_SIZE = 20;

export type FeedPeriod = "hoje" | "ontem" | "7d" | "30d" | "custom" | "tudo";
export type FeedStatus = "todos" | OrderStatus;

export const FEED_PERIODS: { key: FeedPeriod; label: string }[] = [
  { key: "hoje", label: "Hoje" },
  { key: "ontem", label: "Ontem" },
  { key: "7d", label: "Últimos 7 dias" },
  { key: "30d", label: "Últimos 30 dias" },
  { key: "custom", label: "Período" },
  { key: "tudo", label: "Histórico completo" },
];

export interface FeedFilter {
  period: FeedPeriod;
  /** yyyy-mm-dd (período personalizado) */
  customFrom?: string;
  customTo?: string;
  status: FeedStatus;
  search: string;
  /** origem: todos, site ou PDV (balcão) */
  channel?: "todos" | "site" | "pdv";
}

export interface FeedState {
  filter: FeedFilter;
  /** pedidos visíveis, do mais recente ao mais antigo, sem repetição */
  orders: ManagedOrder[];
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  /** contagem por status no período (null = indisponível) */
  counts: Record<string, number> | null;
}

// ─────────────────────────── datas ───────────────────────────
function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function parseDay(s?: string): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Intervalo [from, to) em ISO, no fuso do aparelho. Ausente = sem limite. */
export function feedRange(f: Pick<FeedFilter, "period" | "customFrom" | "customTo">, now = new Date()): { from?: string; to?: string } {
  const today = startOfDay(now);
  switch (f.period) {
    case "hoje":
      return { from: today.toISOString() };
    case "ontem":
      return { from: addDays(today, -1).toISOString(), to: today.toISOString() };
    case "7d":
      return { from: addDays(today, -6).toISOString() };
    case "30d":
      return { from: addDays(today, -29).toISOString() };
    case "custom": {
      const a = parseDay(f.customFrom);
      const b = parseDay(f.customTo);
      return { from: a?.toISOString(), to: b ? addDays(b, 1).toISOString() : undefined };
    }
    default:
      return {};
  }
}

const byNewest = (a: ManagedOrder, b: ManagedOrder) =>
  a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : String(b.dbId ?? b.id).localeCompare(String(a.dbId ?? a.id));
const keyOf = (o: Pick<ManagedOrder, "id" | "dbId">) => o.dbId ?? o.id;

/** Junta listas sem repetir (a versão mais recente de cada pedido vence). */
function mergeUnique(...lists: ManagedOrder[][]): ManagedOrder[] {
  const m = new Map<string, ManagedOrder>();
  lists.forEach((l) => l.forEach((o) => m.set(keyOf(o), o)));
  return [...m.values()].sort(byNewest);
}

/** O pedido casa com o filtro atual? (usado no Realtime e no modo local) */
export function matchesFilter(o: Pick<ManagedOrder, "createdAt" | "status" | "id" | "customer" | "channel">, f: FeedFilter, pinActive: boolean): boolean {
  if (f.status !== "todos" && o.status !== f.status) return false;
  if (f.channel && f.channel !== "todos" && (o.channel ?? "site") !== f.channel) return false;
  const q = f.search.trim().toLowerCase();
  if (q) {
    const digits = q.replace(/\D/g, "");
    const hit =
      o.id.toLowerCase().includes(q) ||
      o.customer.name.toLowerCase().includes(q) ||
      o.customer.neighborhood.toLowerCase().includes(q) ||
      (/^[\d\s()+-]+$/.test(q) && digits.length >= 3 && o.customer.phone.replace(/\D/g, "").includes(digits));
    if (!hit) return false;
  }
  if (pinActive && ACTIVE_STATUSES.includes(o.status)) return true;
  const { from, to } = feedRange(f);
  if (from && o.createdAt < from) return false;
  if (to && o.createdAt >= to) return false;
  return true;
}

const chan = (f: FeedFilter) => (f.channel && f.channel !== "todos" ? f.channel : null);

/** "Hoje" sem busca: em andamento de qualquer dia ficam fixados na tela. */
const pinsActive = (f: FeedFilter) => f.period === "hoje" && !f.search.trim();

// ─────────────────────────── store ───────────────────────────
let state: FeedState = {
  filter: { period: "hoje", status: "todos", search: "" },
  orders: [],
  hasMore: false,
  loading: false,
  loadingMore: false,
  error: null,
  counts: null,
};
let cursor: { createdAt: string; id: string } | null = null;
let localShown = PAGE_SIZE; // modo local: quantos mostrar
let reqId = 0;
let loadedOnce = false;
const listeners = new Set<() => void>();

function set(patch: Partial<FeedState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export function getFeedState(): FeedState {
  return state;
}

// ---------- modo local (sem Supabase) ----------
function computeLocal(f: FeedFilter) {
  const all = listOrders().filter((o) => matchesFilter(o, f, pinsActive(f)));
  const counts: Record<string, number> = {};
  listOrders()
    .filter((o) => matchesFilter(o, { ...f, status: "todos", search: "" }, pinsActive(f)))
    .forEach((o) => (counts[o.status] = (counts[o.status] ?? 0) + 1));
  return {
    orders: all.slice(0, localShown).map((o) => ({ ...o, itemCount: o.items.reduce((s, i) => s + i.qty, 0), detailLoaded: true })),
    hasMore: all.length > localShown,
    counts,
  };
}

/** (Re)carrega a primeira página do filtro atual. */
async function reload(keepVisible = false): Promise<void> {
  const f = state.filter;
  const my = ++reqId;
  loadedOnce = true;
  if (!isSupabaseConfigured) {
    localShown = PAGE_SIZE;
    set({ ...computeLocal(f), loading: false, loadingMore: false, error: null });
    return;
  }
  set({ loading: true, error: null, ...(keepVisible ? {} : { orders: [], hasMore: false }) });
  const { from, to } = feedRange(f);
  const statuses = f.status === "todos" ? undefined : [f.status];
  try {
    const wantPins = pinsActive(f) && (f.status === "todos" || ACTIVE_STATUSES.includes(f.status));
    const [page, pins] = await Promise.all([
      fetchOrdersPage({ from, to, statuses, search: f.search, channel: chan(f), limit: PAGE_SIZE }),
      wantPins ? fetchActiveOrders() : Promise.resolve([] as ManagedOrder[]),
    ]);
    if (my !== reqId) return; // filtro mudou no meio do caminho
    const pinned = pins.filter((o) => matchesFilter(o, f, true));
    cursor = page.nextCursor;
    set({ orders: mergeUnique(pinned, page.orders), hasMore: !!page.nextCursor, loading: false });
    // contagens: depois da lista (não atrasa o primeiro desenho)
    // a contagem por status do servidor não separa por origem: com filtro de
    // origem os números ficam ocultos (em vez de mostrar números errados)
    const counts = chan(f) ? null : await fetchOrderCounts(from, to);
    if (my !== reqId) return;
    if (counts && pinsActive(f) && from) {
      pinned.filter((o) => o.createdAt < from).forEach((o) => (counts[o.status] = (counts[o.status] ?? 0) + 1));
    }
    set({ counts });
  } catch (e) {
    if (my !== reqId) return;
    set({ loading: false, error: e instanceof Error ? e.message : "Erro ao carregar pedidos." });
  }
}

/** Próxima página (somente quando o usuário pede). */
export async function loadMoreOrders(): Promise<void> {
  if (state.loadingMore || !state.hasMore) return;
  if (!isSupabaseConfigured) {
    localShown += PAGE_SIZE;
    set(computeLocal(state.filter));
    return;
  }
  const f = state.filter;
  const my = reqId;
  set({ loadingMore: true, error: null });
  try {
    const { from, to } = feedRange(f);
    const page = await fetchOrdersPage({
      from,
      to,
      statuses: f.status === "todos" ? undefined : [f.status],
      search: f.search,
      channel: chan(f),
      cursor,
      limit: PAGE_SIZE,
    });
    if (my !== reqId) return;
    cursor = page.nextCursor;
    set({ orders: mergeUnique(state.orders, page.orders), hasMore: !!page.nextCursor, loadingMore: false });
  } catch (e) {
    if (my !== reqId) return;
    set({ loadingMore: false, error: e instanceof Error ? e.message : "Erro ao carregar mais pedidos." });
  }
}

/** Troca o filtro e recarrega do servidor (somente o necessário). */
export function setFeedFilter(patch: Partial<FeedFilter>): void {
  const next = { ...state.filter, ...patch };
  if (JSON.stringify(next) === JSON.stringify(state.filter)) return;
  // período personalizado incompleto: espera as duas datas
  if (next.period === "custom" && (!parseDay(next.customFrom) || !parseDay(next.customTo))) {
    set({ filter: next });
    return;
  }
  // só o status mudou: mantém os cards visíveis enquanto carrega (sem piscar)
  set({ filter: next, counts: patch.status !== undefined && Object.keys(patch).length === 1 ? state.counts : null });
  void reload(true);
}

export function refreshFeed(): Promise<void> {
  return reload(true);
}

// ---------- atualizações incrementais ----------
function applyRow(row: Record<string, any>, old?: ManagedOrder) {
  const base = rowToManagedOrder(row, null, old?.itemCount);
  // preserva o que a linha do Realtime não traz (detalhe já carregado)
  return old
    ? { ...old, ...base, customer: { ...old.customer, ...pick(base.customer, ["name", "phone", "neighborhood"]) }, items: old.items, history: old.history, detailLoaded: old.detailLoaded }
    : base;
}
function pick<T extends object>(o: T, keys: (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  keys.forEach((k) => {
    if (o[k] !== undefined && o[k] !== "") out[k] = o[k];
  });
  return out;
}
function bumpCount(counts: Record<string, number> | null, from?: string, to?: string) {
  if (!counts) return counts;
  const c = { ...counts };
  if (from) c[from] = Math.max(0, (c[from] ?? 0) - 1);
  if (to) c[to] = (c[to] ?? 0) + 1;
  return c;
}

function upsertVisible(o: ManagedOrder) {
  const f = state.filter;
  const idx = state.orders.findIndex((x) => keyOf(x) === keyOf(o));
  const prev = idx >= 0 ? state.orders[idx] : undefined;
  const fits = matchesFilter(o, f, pinsActive(f));
  if (prev) {
    // card já na tela: atualiza só ele (sai se o filtro de status não casar mais)
    const orders = state.orders.slice();
    if (!fits && f.status !== "todos") orders.splice(idx, 1);
    else orders[idx] = o;
    set({ orders, counts: prev.status !== o.status ? bumpCount(state.counts, prev.status, o.status) : state.counts });
    return;
  }
  if (!fits) return;
  // pedido mais antigo que a última página carregada entra pela paginação
  const oldest = state.orders[state.orders.length - 1];
  if (state.hasMore && oldest && o.createdAt < oldest.createdAt) return;
  set({ orders: mergeUnique(state.orders, [o]), counts: bumpCount(state.counts, undefined, o.status) });
}

async function onRealtime(ev: AdminOrderEvent) {
  if (ev.table === "order_status_history") {
    const oid = ev.row?.order_id as string | undefined;
    if (oid) invalidateDetail(oid);
    return;
  }
  if (ev.type === "DELETE") {
    const id = ev.old?.id as string | undefined;
    if (id) removeVisible(id);
    return;
  }
  const row = ev.row;
  if (!row?.id) return;
  invalidateDetail(row.id, false);
  const prev = state.orders.find((x) => x.dbId === row.id);
  if (prev) {
    upsertVisible(applyRow(row, prev));
    return;
  }
  // novo (ou passou a casar com o filtro): busca a linha + nº de itens (1 pedido)
  const probe = rowToManagedOrder(row, null, 0);
  if (!matchesFilter(probe, state.filter, pinsActive(state.filter))) return;
  if (pendingRows.has(row.id)) return; // evento repetido enquanto busca
  pendingRows.add(row.id);
  try {
    const full = (await fetchOrderRow(row.id)) ?? probe;
    upsertVisible(full);
  } finally {
    pendingRows.delete(row.id);
  }
}
const pendingRows = new Set<string>();

function removeVisible(key: string) {
  const idx = state.orders.findIndex((x) => x.dbId === key || x.id === key);
  if (idx < 0) return;
  const orders = state.orders.slice();
  const [gone] = orders.splice(idx, 1);
  set({ orders, counts: bumpCount(state.counts, gone.status, undefined) });
  detailCache.delete(keyOf(gone));
}

function onPatched(key: string, patch: OrderPatch) {
  if (patch.deleted) return removeVisible(key);
  const prev = state.orders.find((x) => x.dbId === key || x.id === key);
  const cached = detailCache.get(key);
  if (cached) detailCache.set(key, { ...cached, ...patch } as ManagedOrder);
  if (prev) upsertVisible({ ...prev, ...patch } as ManagedOrder);
  // o histórico (linha do tempo) chega pelo evento de order_status_history
  emitDetail(key);
}

// ---------- ciclo de vida (1 assinatura, contagem de referência) ----------
let mounted = 0;
let stopRealtime: (() => void) | null = null;
let stopMirror: (() => void) | null = null;
let stopPatch: (() => void) | null = null;

function attach() {
  mounted++;
  if (mounted > 1) return;
  stopPatch = onOrderPatched(onPatched);
  if (isSupabaseConfigured) {
    stopRealtime = subscribeAdminOrderEvents((ev) => void onRealtime(ev));
  } else {
    stopMirror = subscribeMirror(() => set(computeLocal(state.filter)));
  }
  // primeira abertura: carrega; reabertura: atualiza em segundo plano (os
  // eventos enquanto a aba estava fechada não foram recebidos)
  void reload(loadedOnce);
}
function detach() {
  mounted = Math.max(0, mounted - 1);
  if (mounted > 0) return;
  stopRealtime?.();
  stopMirror?.();
  stopPatch?.();
  stopRealtime = stopMirror = stopPatch = null;
}

function subscribeFeed(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Hook da aba Pedidos. */
export function useOrdersFeed(): FeedState {
  useEffect(() => {
    attach();
    return detach;
  }, []);
  return useSyncExternalStore(subscribeFeed, getFeedState, getFeedState);
}

// ─────────────────────────── detalhe sob demanda ───────────────────────────
const detailCache = new Map<string, ManagedOrder>();
const detailInflight = new Map<string, Promise<ManagedOrder | null>>();
const detailListeners = new Map<string, Set<() => void>>();

function emitDetail(key: string) {
  detailListeners.get(key)?.forEach((l) => l());
}
/** Marca o detalhe como desatualizado; se estiver aberto, recarrega. */
function invalidateDetail(key: string, refetch = true) {
  if (!detailCache.has(key)) return;
  if (refetch && detailListeners.get(key)?.size) {
    void loadDetail(key, true);
  } else if (refetch) {
    detailCache.delete(key);
  }
}

async function loadDetail(key: string, force = false, fallback?: ManagedOrder): Promise<ManagedOrder | null> {
  if (!force && detailCache.has(key)) return detailCache.get(key)!;
  if (detailInflight.has(key)) return detailInflight.get(key)!;
  const p = (async () => {
    try {
      const full = isSupabaseConfigured ? await fetchOrderDetail(key) : getOrder(key) ?? fallback ?? null;
      if (full) detailCache.set(key, { ...full, detailLoaded: true });
      return full;
    } finally {
      detailInflight.delete(key);
      emitDetail(key);
    }
  })();
  detailInflight.set(key, p);
  return p;
}

/** Pedido COMPLETO para o painel de detalhes / impressão / motoboy. */
export function useOrderDetail(order: ManagedOrder | null): { order: ManagedOrder | null; loading: boolean; error: string | null } {
  const key = order ? (isSupabaseConfigured ? order.dbId ?? order.id : order.id) : "";
  const [, force] = useState(0);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!key) return;
    const set = detailListeners.get(key) ?? new Set();
    const l = () => force((n) => n + 1);
    set.add(l);
    detailListeners.set(key, set);
    setError(null);
    if (order?.detailLoaded && order.items.length) {
      // já veio completo (ex.: Dashboard/Relatórios usam o histórico completo)
      detailCache.set(key, order);
    } else {
      loadDetail(key, false, order ?? undefined).catch((e) => setError(e instanceof Error ? e.message : "Erro ao carregar o pedido."));
    }
    return () => {
      set.delete(l);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!order) return { order: null, loading: false, error: null };
  // modo local: o mirror já tem tudo e é síncrono
  if (!isSupabaseConfigured) return { order: getOrder(order.id) ?? order, loading: false, error: null };
  const full = detailCache.get(key);
  if (!full) return { order, loading: !error, error };
  // status/cancelamento mais recentes vêm da listagem (atualizada pelo Realtime)
  const merged: ManagedOrder = {
    ...full,
    status: order.status,
    cancelReason: order.cancelReason ?? full.cancelReason,
    customer: order.detailLoaded ? order.customer : full.customer,
  };
  return { order: merged, loading: false, error: null };
}

// ─────────────────────────── sino de notificações ───────────────────────────
type Notif = { id: string; status: OrderStatus; createdAt: string };
/** Pedidos das últimas 24h para o sino — consulta mínima, sem histórico. */
export function useRecentOrderNotifs(): Notif[] {
  const [list, setList] = useState<Notif[]>([]);
  useEffect(() => {
    let alive = true;
    let timer: number | null = null;
    const since = () => new Date(Date.now() - 86400000).toISOString();
    const load = async () => {
      if (!isSupabaseConfigured) {
        const s = since();
        if (alive) setList(listOrders().filter((o) => o.createdAt >= s).slice(0, 12).map((o) => ({ id: o.id, status: o.status, createdAt: o.createdAt })));
        return;
      }
      const r = await fetchRecentOrdersLite(since());
      if (alive) setList(r);
    };
    void load();
    const later = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(load, 1000);
    };
    const stop = isSupabaseConfigured ? subscribeAdminOrderEvents(later) : subscribeMirror(later);
    return () => {
      alive = false;
      if (timer != null) window.clearTimeout(timer);
      stop();
    };
  }, []);
  return list;
}

/** Só para testes: monta/desmonta como se a aba Pedidos abrisse/fechasse. */
export const __attachForTests = attach;
export const __detachForTests = detach;
