import type { Order } from "./orders";
import type { CustomerData } from "./orders";
import {
  type OrderStatus,
  normalizeStatus,
  nextStatus,
} from "./order-status";

/**
 * orders-store — camada de acesso e SINCRONIZAÇÃO dos pedidos.
 *
 * Hoje a "fonte de verdade" é o localStorage ('avilez_orders') e a
 * atualização em tempo real acontece via BroadcastChannel (mesma origem,
 * entre abas) + evento 'storage'. Quando o admin muda o status numa aba,
 * a tela do cliente em outra aba recebe o aviso e re-renderiza sozinha.
 *
 * FUTURO (Supabase): trocar read/write por chamadas ao banco e o
 * subscribe por supabase.channel(...).on('postgres_changes', ...). A API
 * pública deste módulo (listOrders/getOrder/updateStatus/subscribe) fica igual.
 */

const KEY = "avilez_orders";
const CHANNEL = "avilez_orders_rt";
import { isSupabaseConfigured } from "@/lib/supabase";
import { fetchAdminOrders, changeStatusRemote, cancelOrderRemote, deleteOrderRemote } from "@/lib/db";

/** Entrada do histórico de alterações de status. */
export interface StatusEvent {
  status: OrderStatus;
  at: string; // ISO
}

/** Pedido já normalizado para a gestão (status válido + histórico garantido). */
export interface ManagedOrder extends Omit<Order, "status"> {
  status: OrderStatus;
  history: StatusEvent[];
  /** Motivo do cancelamento (quando status = "cancelado"). */
  cancelReason?: string;
  /** UUID do pedido no Supabase (para RPC de status). */
  dbId?: string;
  /** Token público (rastreio). */
  publicToken?: string;
  /** Origem: pedido do site, venda do PDV (balcão) ou lançamento manual. */
  channel?: "site" | "pdv" | "manual";
  /** Operador que registrou (vendas do PDV). */
  operatorName?: string;
  /** Pagamentos da venda do PDV (pode ser dividido). */
  payments?: { method: string; amount: number; received: number | null; change: number }[];
  /** Nº de unidades (listagem leve, sem carregar os itens). */
  itemCount?: number;
  /** false = linha da listagem; itens/histórico/endereço completo vêm sob demanda. */
  detailLoaded?: boolean;
}

// ---------- persistência ----------
// Histórico vindo do Supabase fica EM MEMÓRIA: com milhares de pedidos (com
// itens) o JSON passa do limite do localStorage (~5 MB) e a gravação falhava
// em silêncio — Relatórios/Clientes ficavam vazios ou velhos. O localStorage
// segue sendo usado só no modo local (sem Supabase / pedidos manuais antigos).
let memory: (Order | ManagedOrder)[] | null = null;
function readRaw(): Order[] {
  if (memory) return memory.slice() as Order[];
  try {
    const r = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(r) ? r : [];
  } catch {
    return [];
  }
}
function writeRaw(list: (Order | ManagedOrder)[]): void {
  if (memory) {
    memory = list;
    return;
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function normalize(o: Order & { history?: StatusEvent[]; cancelReason?: string }): ManagedOrder {
  const status = normalizeStatus(o.status);
  const history: StatusEvent[] =
    o.history && o.history.length
      ? o.history
      : [{ status, at: o.createdAt || new Date().toISOString() }];
  return { ...o, status, history, cancelReason: o.cancelReason };
}

// ---------- hidratação (Supabase → mirror local) ----------
// HISTÓRICO COMPLETO (com itens) — usado por Relatórios/Clientes/Dashboard.
// ANTES: rodava no import do módulo (inclusive no site do cliente e em toda
// tela do painel) e de novo a CADA evento Realtime, em cada hook montado.
// AGORA: só quando uma tela que precisa do histórico está aberta
// (useOrders), com uma única requisição em andamento por vez.
let hydrating: Promise<void> | null = null;
let hydratedAt = 0;
export function hydrateAdminOrders(): Promise<void> {
  if (!isSupabaseConfigured) return Promise.resolve();
  if (hydrating) return hydrating;
  hydrating = (async () => {
    try {
      const remote = await fetchAdminOrders();
      if (remote) {
        memory = remote;
        hydratedAt = Date.now();
        broadcast();
      }
    } finally {
      hydrating = null;
    }
  })();
  return hydrating;
}

/** Hidrata se nunca hidratou nesta sessão ou se está velho (padrão 60s). */
export function ensureFullHistory(maxAgeMs = 60000): Promise<void> {
  if (!isSupabaseConfigured) return Promise.resolve();
  if (Date.now() - hydratedAt < maxAgeMs) return Promise.resolve();
  return hydrateAdminOrders();
}

// ---------- patches locais (sem recarregar o histórico) ----------
// Depois de uma ação bem-sucedida no servidor (status, cancelamento, exclusão),
// só o pedido afetado é atualizado aqui e nos ouvintes (feed da aba Pedidos).
export type OrderPatch = Partial<Pick<ManagedOrder, "status" | "cancelReason" | "customer">> & { deleted?: boolean };
type PatchListener = (dbIdOrId: string, patch: OrderPatch) => void;
const patchListeners = new Set<PatchListener>();
export function onOrderPatched(l: PatchListener): () => void {
  patchListeners.add(l);
  return () => patchListeners.delete(l);
}
/** Aplica a mudança no mirror local (se o pedido estiver lá) e avisa o feed. */
export function patchOrderLocal(key: string, patch: OrderPatch): void {
  const raw = readRaw();
  const idx = raw.findIndex((o) => o.id === key || (o as ManagedOrder).dbId === key);
  if (idx >= 0) {
    if (patch.deleted) raw.splice(idx, 1);
    else {
      const cur = normalize(raw[idx]);
      const next: ManagedOrder = { ...cur, ...patch } as ManagedOrder;
      if (patch.status && patch.status !== cur.status) {
        next.history = [...cur.history, { status: patch.status, at: new Date().toISOString() }];
      }
      delete (next as OrderPatch).deleted;
      raw[idx] = next;
    }
    writeRaw(raw);
    broadcast();
  }
  patchListeners.forEach((l) => l(key, patch));
}

// ---------- API pública ----------
export function listOrders(): ManagedOrder[] {
  return readRaw()
    .map(normalize)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function getOrder(id: string): ManagedOrder | null {
  const found = readRaw().find((o) => o.id === id);
  return found ? normalize(found) : null;
}

export function updateStatus(id: string, status: OrderStatus): void {
  const list = readRaw().map((o) => normalize(o));
  const idx = list.findIndex((o) => o.id === id);
  if (idx < 0) return;
  const order = list[idx];
  if (order.status === status) return;
  order.status = status;
  order.history = [...order.history, { status, at: new Date().toISOString() }];
  list[idx] = order;
  writeRaw(list);
  broadcast();
}

/** Avança o pedido para o próximo status do fluxo (botão de 1 clique). */
export function advanceStatus(id: string): void {
  const current = getOrder(id);
  if (!current) return;
  const next = nextStatus(current.status);
  if (!next) return;
  updateStatus(id, next);
}

/**
 * Muda o status pela RPC quando o Supabase está ativo (baixa de estoque
 * idempotente ao confirmar + Realtime). Retorna erro estruturado (ex.: estoque
 * insuficiente) para a UI mostrar — NUNCA finge sucesso local.
 */
/** Aceita o pedido (preferível: traz o dbId) ou o número do pedido. */
type OrderRef = string | Pick<ManagedOrder, "id" | "dbId" | "status" | "channel">;
function resolve(ref: OrderRef): Pick<ManagedOrder, "id" | "dbId" | "status" | "channel"> | null {
  return typeof ref === "string" ? getOrder(ref) : ref;
}

export async function setStatusRemote(ref: OrderRef, status: OrderStatus): Promise<{ ok: boolean; error?: string }> {
  const order = resolve(ref);
  if (!isSupabaseConfigured) {
    if (order) updateStatus(order.id, status);
    return { ok: true };
  }
  if (!order?.dbId) return { ok: false, error: "Pedido não encontrado no servidor." };
  try {
    await changeStatusRemote(order.dbId, status);
    // só este pedido muda na tela; o Realtime confirma em seguida
    patchOrderLocal(order.dbId, { status });
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("ESTOQUE_INSUFICIENTE")) {
      const faltantes = msg.split("ESTOQUE_INSUFICIENTE:")[1]?.trim();
      return { ok: false, error: faltantes ? `Estoque insuficiente para confirmar: ${faltantes}.` : "Estoque insuficiente para confirmar este pedido." };
    }
    return { ok: false, error: "Não foi possível atualizar o pedido. Tente novamente." };
  }
}

export async function advanceStatusRemote(ref: OrderRef): Promise<{ ok: boolean; error?: string }> {
  const current = resolve(ref);
  if (!current) return { ok: false, error: "Pedido não encontrado." };
  const next = nextStatus(current.status, current.channel);
  if (!next) return { ok: true };
  return setStatusRemote(current, next);
}

/** Remove o pedido do mirror local (usado no fallback sem Supabase). */
export function deleteOrder(id: string): void {
  const list = readRaw().filter((o) => o.id !== id);
  writeRaw(list);
  broadcast();
}

/**
 * Exclui um pedido. Com Supabase, chama a RPC segura (admin) e re-hidrata do
 * banco; sem Supabase, remove do mirror local. Retorna {ok,error} p/ a UI.
 */
export async function deleteOrderRemoteAction(ref: OrderRef): Promise<{ ok: boolean; error?: string }> {
  const order = resolve(ref);
  if (!isSupabaseConfigured) {
    if (order) deleteOrder(order.id);
    if (order) patchListeners.forEach((l) => l(order.id, { deleted: true }));
    return { ok: true };
  }
  if (!order?.dbId) return { ok: false, error: "Pedido não encontrado no servidor." };
  try {
    await deleteOrderRemote(order.dbId);
    patchOrderLocal(order.dbId, { deleted: true });
    return { ok: true };
  } catch {
    return { ok: false, error: "Não foi possível excluir o pedido. Tente novamente." };
  }
}

export async function cancelOrderRemoteAction(ref: OrderRef, reason: string): Promise<{ ok: boolean; error?: string }> {
  const order = resolve(ref);
  if (!isSupabaseConfigured) {
    if (order) cancelOrder(order.id, reason);
    return { ok: true };
  }
  if (!order?.dbId) return { ok: false, error: "Pedido não encontrado no servidor." };
  try {
    await cancelOrderRemote(order.dbId, reason);
    patchOrderLocal(order.dbId, { status: "cancelado", cancelReason: reason.trim() || "Sem motivo informado" });
    return { ok: true };
  } catch {
    return { ok: false, error: "Não foi possível cancelar o pedido. Tente novamente." };
  }
}

/**
 * Cria um PEDIDO MANUAL (feito pelo atendente) com status "recebido".
 * Usa a mesma estrutura dos pedidos normais e dispara o tempo real.
 */
export function createManualOrder(order: Order): ManagedOrder {
  const managed = normalize({ ...order, status: "recebido" });
  managed.history = [{ status: "recebido", at: managed.createdAt }];
  const list = readRaw();
  list.unshift(managed);
  writeRaw(list);
  broadcast();
  return managed;
}

/** Cancela o pedido registrando o motivo. Mantém todo o histórico. */
export function cancelOrder(id: string, reason: string): void {
  const list = readRaw().map((o) => normalize(o));
  const idx = list.findIndex((o) => o.id === id);
  if (idx < 0) return;
  const order = list[idx];
  order.status = "cancelado";
  order.cancelReason = reason.trim() || "Sem motivo informado";
  order.history = [...order.history, { status: "cancelado", at: new Date().toISOString() }];
  list[idx] = order;
  writeRaw(list);
  broadcast();
}

/** Edita os dados do cliente/entrega de um pedido (ação "Editar"). */
export function updateOrderCustomer(id: string, customer: CustomerData): void {
  const list = readRaw().map((o) => normalize(o));
  const idx = list.findIndex((o) => o.id === id);
  if (idx < 0) return;
  list[idx] = { ...list[idx], customer };
  writeRaw(list);
  broadcast();
}

/** Edição de cliente/entrega vinda da aba Pedidos (pedido pode não estar no
 *  mirror). Mesmo comportamento de antes: alteração LOCAL, não vai ao banco. */
export function updateOrderCustomerLocal(order: Pick<ManagedOrder, "id" | "dbId">, customer: CustomerData): void {
  updateOrderCustomer(order.id, customer);
  patchListeners.forEach((l) => l(order.dbId ?? order.id, { customer }));
}

// ---------- pub/sub (tempo real) ----------
type Listener = () => void;
const listeners = new Set<Listener>();
let channel: BroadcastChannel | null = null;

function ensureChannel() {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = () => emit();
  }
}
function emit() {
  listeners.forEach((l) => l());
}
function broadcast() {
  ensureChannel();
  channel?.postMessage("changed");
  emit(); // atualiza também a aba que fez a mudança
}

/** Assina mudanças nos pedidos. Retorna a função de cancelamento. */
export function subscribe(cb: Listener): () => void {
  ensureChannel();
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

