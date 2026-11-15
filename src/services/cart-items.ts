/**
 * cart-items.ts — converte o carrinho (ids + quantidades) no OrderItem único
 * (order-items.ts), usando os preços do catálogo. É a ÚNICA conta de preço do
 * front: carrinho, resumo, WhatsApp e payload do banco passam por aqui.
 */
import { findProduct, findAddon, categoryNameOf, COMBO_PRICE, COMBO_LABEL } from "./catalog-menu";
import { MAX_ADDON_QTY, addonLabel, round2, type ItemAddon, type OrderItem } from "./order-items";

/** Adicional escolhido: id do catálogo + quantidade (≥ 1). */
export interface CartAddonSel {
  id: string;
  qty: number;
}

/** Uma linha do carrinho. Hambúrgueres/combos: 1 linha = 1 unidade personalizada. */
export interface CartItem {
  /** id local estável da linha (editar/remover uma unidade específica). */
  uid: string;
  /** id do produto. */
  id: string;
  qty: number;
  addons: CartAddonSel[];
  obs: string;
  /** Upsell "Virar combo?": soma COMBO_PRICE e acompanha batata + refri. */
  combo?: boolean;
}

export const COMBO_ADDON_NAME = `Combo (${COMBO_LABEL})`;

export function newUid(): string {
  return `u_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** Quantidade válida de adicional: inteiro entre 0 e MAX_ADDON_QTY. */
export function clampAddonQty(n: unknown): number {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(v, MAX_ADDON_QTY);
}

/** Normaliza a seleção: remove zeros/inválidos e junta ids repetidos. */
export function sanitizeAddons(list: unknown): CartAddonSel[] {
  if (!Array.isArray(list)) return [];
  const out: CartAddonSel[] = [];
  for (const raw of list) {
    // formato antigo do carrinho: string[] de ids (cada id = 1 unidade)
    const id = typeof raw === "string" ? raw : raw && typeof raw === "object" ? String((raw as CartAddonSel).id ?? "") : "";
    const qty = typeof raw === "string" ? 1 : clampAddonQty((raw as CartAddonSel).qty);
    if (!id || qty <= 0) continue;
    const f = out.find((x) => x.id === id);
    if (f) f.qty = clampAddonQty(f.qty + qty);
    else out.push({ id, qty });
  }
  return out;
}

/**
 * Produto personalizado POR UNIDADE? (hambúrgueres e combos — o que vai pra
 * chapa). Bebidas/porções seguem como linha única com quantidade.
 */
export function isPerUnitProduct(productId: string): boolean {
  const name = categoryNameOf(productId).toLowerCase();
  if (!name) return false;
  if (/(bebida|refri|drink|sobremesa|doce|sorvete|acompanh|porç|porc|batata|molho)/.test(name)) return false;
  return /(combo|tradicion|artesan|h[aâ]mb[uú]rg|burg|lanche|smash|kids)/.test(name);
}

/** Nome da unidade exibido ("Hambúrguer 1", "Combo 2", "Unidade 3"). */
export function unitNoun(productId: string): string {
  const name = categoryNameOf(productId).toLowerCase();
  if (/combo/.test(name)) return "Combo";
  if (/(tradicion|artesan|h[aâ]mb[uú]rg|burg|lanche|smash|kids)/.test(name)) return "Hambúrguer";
  return "Unidade";
}

/** Detalhe (OrderItem) de UMA linha do carrinho, com preços do catálogo. */
export function cartItemDetail(item: CartItem): OrderItem {
  const p = findProduct(item.id);
  const basePrice = round2(p?.price ?? 0);
  const addonItems: ItemAddon[] = [];
  if (item.combo) {
    addonItems.push({ addonId: null, name: COMBO_ADDON_NAME, qty: 1, unitPrice: COMBO_PRICE, total: COMBO_PRICE });
  }
  for (const sel of item.addons) {
    const a = findAddon(sel.id);
    if (!a) continue; // adicional removido do catálogo: não cobra nem exibe
    const qty = clampAddonQty(sel.qty);
    if (qty <= 0) continue;
    addonItems.push({ addonId: a.id, name: a.name, qty, unitPrice: round2(a.price), total: round2(a.price * qty) });
  }
  const addonsTotal = round2(addonItems.reduce((s, a) => s + (a.total ?? 0), 0));
  const unitPrice = round2(basePrice + addonsTotal);
  const qty = Math.max(1, Math.floor(item.qty) || 1);
  return {
    name: p?.name ?? item.id,
    productId: item.id,
    qty,
    obs: item.obs.trim(),
    basePrice,
    addonItems,
    addonsTotal,
    unitPrice,
    lineTotal: round2(unitPrice * qty),
    addons: addonItems.map(addonLabel),
    addonsDetailed: addonItems.map((a) => ({ name: a.name, price: a.unitPrice ?? 0 })),
  };
}

/** Rótulo de cada linha ("Hambúrguer 2") — só quando o produto tem >1 unidade. */
export function unitLabels(cart: CartItem[]): Map<string, string> {
  const counts = new Map<string, number>();
  cart.forEach((it) => {
    if (isPerUnitProduct(it.id)) counts.set(it.id, (counts.get(it.id) ?? 0) + it.qty);
  });
  const seen = new Map<string, number>();
  const labels = new Map<string, string>();
  cart.forEach((it) => {
    if (!isPerUnitProduct(it.id) || (counts.get(it.id) ?? 0) <= 1) return;
    const n = (seen.get(it.id) ?? 0) + 1;
    seen.set(it.id, n + it.qty - 1);
    const noun = unitNoun(it.id);
    labels.set(it.uid, it.qty > 1 ? `${noun}s ${n}–${n + it.qty - 1}` : `${noun} ${n}`);
  });
  return labels;
}

/** Itens do pedido na ordem do carrinho, com a identificação de cada unidade. */
export function buildOrderItems(cart: CartItem[]): OrderItem[] {
  const labels = unitLabels(cart);
  return cart.map((it) => {
    const d = cartItemDetail(it);
    const label = labels.get(it.uid);
    return label ? { ...d, unitLabel: label } : d;
  });
}
