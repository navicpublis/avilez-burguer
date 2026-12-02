/**
 * pdv-sale.ts — venda EM ANDAMENTO no balcão.
 *
 *  • Salva no aparelho a cada alteração: recarregar a página, trocar de tela
 *    ou a internet cair NÃO perde o carrinho.
 *  • Cada venda tem um identificador único (requestId) que vai junto para o
 *    servidor. Clicar duas vezes / reenviar depois de uma queda devolve a
 *    MESMA venda — nunca duas. O id só muda depois da confirmação do servidor
 *    ou quando o carrinho é esvaziado.
 *  • Se a conexão cair durante o envio, a venda fica "pendente": não dá para
 *    editar até conferir no servidor se ela chegou a ser gravada.
 *  • Preço: a MESMA conta do site (cart-items / order-items).
 */
import { useSyncExternalStore } from "react";

import { buildOrderItems, isPerUnitProduct, newUid, sanitizeAddons, type CartAddonSel, type CartItem } from "@/services/cart-items";
import { round2, toRemoteItems, type OrderItem } from "@/services/order-items";

const KEY = "avilez_pdv_sale_v1";

export interface PdvDiscount {
  type: "fixed" | "pct";
  value: number;
  reason: string;
}

export interface PdvSaleState {
  items: CartItem[];
  requestId: string;
  discount: PdvDiscount | null;
  customerName: string;
  notes: string;
  /** envio sem resposta (queda): bloqueia edição até conferir no servidor */
  pending: boolean;
  /** horário do último item adicionado (feedback visual) */
  lastAddedAt: number;
  lastAddedUid: string | null;
}

const fresh = (): PdvSaleState => ({
  items: [],
  requestId: crypto.randomUUID(),
  discount: null,
  customerName: "",
  notes: "",
  pending: false,
  lastAddedAt: 0,
  lastAddedUid: null,
});

function load(): PdvSaleState {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!raw || typeof raw !== "object") return fresh();
    return {
      ...fresh(),
      ...raw,
      items: Array.isArray(raw.items)
        ? raw.items
            .filter((i: CartItem) => i && typeof i.id === "string")
            .map((i: CartItem) => ({ uid: i.uid || newUid(), id: i.id, qty: Math.max(1, Math.floor(i.qty) || 1), addons: sanitizeAddons(i.addons), obs: String(i.obs ?? ""), combo: !!i.combo }))
        : [],
      requestId: typeof raw.requestId === "string" && raw.requestId ? raw.requestId : crypto.randomUUID(),
    };
  } catch {
    return fresh();
  }
}

let state: PdvSaleState = typeof localStorage !== "undefined" ? load() : fresh();
const listeners = new Set<() => void>();
function set(next: PdvSaleState) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* sem espaço: mantém em memória */
  }
  listeners.forEach((l) => l());
}
export function getSale(): PdvSaleState {
  return state;
}
export function useSale(): PdvSaleState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSale,
    getSale
  );
}

function assertEditable() {
  if (state.pending) throw new Error("Confira a venda pendente antes de alterar o carrinho.");
}

const sig = (i: Pick<CartItem, "id" | "addons" | "obs" | "combo">) =>
  `${i.id}|${[...i.addons].sort((a, b) => a.id.localeCompare(b.id)).map((a) => `${a.id}*${a.qty}`).join(",")}|${i.obs.trim()}|${i.combo ? 1 : 0}`;

/** Adiciona linhas. Hambúrguer/combo: uma linha por unidade (nunca junta). */
export function addLines(productId: string, lines: { addons: CartAddonSel[]; obs: string; combo: boolean; qty: number }[]) {
  assertEditable();
  let items = state.items.slice();
  let lastUid: string | null = null;
  for (const l of lines) {
    const item: CartItem = { uid: newUid(), id: productId, qty: Math.max(1, Math.floor(l.qty) || 1), addons: sanitizeAddons(l.addons), obs: l.obs.trim(), combo: l.combo };
    if (!isPerUnitProduct(productId)) {
      const idx = items.findIndex((x) => sig(x) === sig(item));
      if (idx >= 0) {
        items[idx] = { ...items[idx], qty: items[idx].qty + item.qty };
        lastUid = items[idx].uid;
        continue;
      }
    }
    items = [...items, item];
    lastUid = item.uid;
  }
  set({ ...state, items, lastAddedAt: Date.now(), lastAddedUid: lastUid });
}

export function updateLine(uid: string, patch: Partial<Pick<CartItem, "addons" | "obs" | "combo" | "qty">>) {
  assertEditable();
  set({
    ...state,
    items: state.items
      .map((i) => (i.uid === uid ? { ...i, ...patch, addons: patch.addons ? sanitizeAddons(patch.addons) : i.addons, obs: (patch.obs ?? i.obs).trim() } : i))
      .filter((i) => i.qty > 0),
  });
}

export function setLineQty(uid: string, qty: number) {
  assertEditable();
  set({ ...state, items: state.items.map((i) => (i.uid === uid ? { ...i, qty: Math.floor(qty) } : i)).filter((i) => i.qty > 0) });
}

export function removeLine(uid: string) {
  assertEditable();
  set({ ...state, items: state.items.filter((i) => i.uid !== uid) });
}

export function setDiscount(d: PdvDiscount | null) {
  assertEditable();
  set({ ...state, discount: d && d.value > 0 ? d : null });
}
export function setCustomerName(v: string) {
  set({ ...state, customerName: v.slice(0, 60) });
}
export function setNotes(v: string) {
  set({ ...state, notes: v.slice(0, 300) });
}

/** Esvazia o carrinho (nova venda, novo id). */
export function clearSale() {
  assertEditable();
  set(fresh());
}
/** Após a confirmação do servidor: começa uma venda nova. */
export function finishSale() {
  set(fresh());
}
export function markPending(p: boolean) {
  set({ ...state, pending: p });
}

// ───────────────────────── totais (mesma regra do servidor) ─────────────────────────
export interface SaleTotals {
  items: OrderItem[];
  subtotal: number;
  discount: number;
  total: number;
  units: number;
}

/** Desconto em centavos, igual ao round(…, 2) do banco. */
export function discountValue(subtotal: number, d: PdvDiscount | null): number {
  if (!d || d.value <= 0) return 0;
  const cents = Math.round(subtotal * 100);
  const v = d.type === "pct" ? Math.round((cents * Math.min(d.value, 100)) / 100) : Math.round(d.value * 100);
  return Math.min(v, cents) / 100;
}

export function computeTotals(s: Pick<PdvSaleState, "items" | "discount">): SaleTotals {
  const items = buildOrderItems(s.items);
  const subtotal = round2(items.reduce((a, i) => a + i.lineTotal, 0));
  const discount = discountValue(subtotal, s.discount);
  return { items, subtotal, discount, total: round2(subtotal - discount), units: s.items.reduce((a, i) => a + i.qty, 0) };
}

/** Itens no formato do servidor (o mesmo do pedido do site). */
export function remoteItems(s: Pick<PdvSaleState, "items">) {
  return toRemoteItems(buildOrderItems(s.items));
}

/** Só para testes. */
export function __resetSaleForTests() {
  set(fresh());
}
