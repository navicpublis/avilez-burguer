/**
 * order-items.ts — ESTRUTURA ÚNICA de item de pedido (fonte da verdade do
 * detalhamento) usada por: carrinho, resumo do checkout, mensagem do WhatsApp,
 * payload do banco (RPC create_order), Admin, comanda impressa e rastreio.
 *
 * Regras de preço (iguais em todos os lugares):
 *   subtotal do adicional = quantidade × preço unitário
 *   adicionais da unidade = soma dos subtotais dos adicionais
 *   preço unitário        = preço base + adicionais da unidade
 *   total da linha        = preço unitário × quantidade da linha
 *
 * Este módulo é PURO (sem catálogo/React): só tipos, normalização e texto.
 * Compatível com pedidos antigos: `addonsDetailed` (nome+preço, sem quantidade)
 * e `addons` (só nomes) continuam sendo lidos e normalizados.
 */
import { formatCurrency } from "@/utils/format";

/** Quantidade máxima de um mesmo adicional por unidade (sanidade). */
export const MAX_ADDON_QTY = 10;

/** Um adicional escolhido numa unidade, já com quantidade e preço. */
export interface ItemAddon {
  /** id do adicional no catálogo (null p/ dinâmicos como o combo ou legados). */
  addonId?: string | null;
  name: string;
  qty: number;
  /** preço unitário do adicional (null = desconhecido, pedido muito antigo). */
  unitPrice: number | null;
  /** qty × unitPrice (null quando o preço é desconhecido). */
  total: number | null;
}

/** Snapshot de um item no momento do pedido. */
export interface OrderItem {
  name: string;
  qty: number;
  /** LEGADO/compat: rótulos dos adicionais ("2x Bacon"). */
  addons: string[];
  obs: string;
  /** preço de UMA unidade (base + adicionais). */
  unitPrice: number;
  /** unitPrice × qty. */
  lineTotal: number;
  /** LEGADO: adicionais com preço sem quantidade (pedidos antigos do Admin). */
  addonsDetailed?: { name: string; price: number }[];
  /** id do produto no catálogo. */
  productId?: string | null;
  /** preço base do produto (sem adicionais). */
  basePrice?: number;
  /** adicionais desta unidade, com quantidade e preço. */
  addonItems?: ItemAddon[];
  /** soma dos adicionais de UMA unidade. */
  addonsTotal?: number;
  /** identificação da unidade personalizada ("Hambúrguer 1"). */
  unitLabel?: string;
}

/** Visão normalizada de um item (o que todas as telas exibem). */
export interface ItemView {
  name: string;
  qty: number;
  unitLabel?: string;
  /** null quando não é possível separar base/adicionais (pedido legado). */
  basePrice: number | null;
  addons: ItemAddon[];
  /** soma dos adicionais por unidade (null se algum preço é desconhecido). */
  addonsTotal: number | null;
  unitPrice: number;
  lineTotal: number;
  obs: string;
}

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Agrupa adicionais iguais (mesmo id/nome/preço) somando as quantidades. */
export function groupAddons(list: ItemAddon[]): ItemAddon[] {
  const out: ItemAddon[] = [];
  for (const a of list) {
    const qty = Math.max(1, Math.floor(Number(a.qty) || 1));
    const found = out.find(
      (x) => x.name === a.name && x.unitPrice === a.unitPrice && (x.addonId ?? null) === (a.addonId ?? null)
    );
    if (found) {
      found.qty += qty;
      found.total = found.unitPrice == null ? null : round2(found.unitPrice * found.qty);
    } else {
      out.push({
        addonId: a.addonId ?? null,
        name: a.name,
        qty,
        unitPrice: a.unitPrice,
        total: a.unitPrice == null ? null : round2(a.unitPrice * qty),
      });
    }
  }
  return out;
}

/** Rótulo curto de um adicional ("Bacon" / "2x Bacon"). */
export function addonLabel(a: Pick<ItemAddon, "name" | "qty">): string {
  return a.qty > 1 ? `${a.qty}x ${a.name}` : a.name;
}

/**
 * Normaliza QUALQUER item (novo ou antigo) para a mesma visão.
 * - novo: usa addonItems/basePrice;
 * - antigo do banco: agrupa addonsDetailed por nome+preço (repetição = quantidade);
 * - antigo local: só nomes (preço desconhecido, base não separável).
 */
export function normalizeItem(it: OrderItem): ItemView {
  const unitPrice = round2(it.unitPrice);
  const qty = Math.max(1, Number(it.qty) || 1);
  const lineTotal = round2(it.lineTotal ?? unitPrice * qty);

  let addons: ItemAddon[];
  if (it.addonItems && it.addonItems.length) {
    addons = groupAddons(it.addonItems);
  } else if (it.addonsDetailed && it.addonsDetailed.length) {
    addons = groupAddons(it.addonsDetailed.map((a) => ({ name: a.name, qty: 1, unitPrice: round2(a.price), total: null })));
  } else if (it.addons && it.addons.length) {
    addons = groupAddons(
      it.addons.map((label) => {
        const m = /^(\d+)x\s+(.+)$/.exec(label);
        return { name: m ? m[2] : label, qty: m ? Number(m[1]) : 1, unitPrice: null, total: null };
      })
    );
  } else {
    addons = [];
  }

  const known = addons.every((a) => a.total != null);
  const addonsTotal = known ? round2(addons.reduce((s, a) => s + (a.total ?? 0), 0)) : null;

  let basePrice: number | null = it.basePrice != null ? round2(it.basePrice) : null;
  if (basePrice == null && addonsTotal != null) {
    const b = round2(unitPrice - addonsTotal);
    basePrice = b >= 0 ? b : null;
  }

  return { name: it.name, qty, unitLabel: it.unitLabel, basePrice, addons, addonsTotal, unitPrice, lineTotal, obs: (it.obs ?? "").trim() };
}

/** Linha de texto de um adicional: "+ 2x Bacon extra — R$ 5,00 (R$ 2,50 cada)". */
export function addonTextLine(a: ItemAddon): string {
  if (a.unitPrice == null || a.total == null) return `+ ${a.qty}x ${a.name}`;
  if (a.unitPrice === 0) return `+ ${a.qty}x ${a.name}`;
  const each = a.qty > 1 ? ` (${formatCurrency(a.unitPrice)} cada)` : "";
  return `+ ${a.qty}x ${a.name} — ${formatCurrency(a.total)}${each}`;
}

/** Título do item: "1x Duplo Cheddar Bacon — Hambúrguer 1". */
export function itemTitle(v: ItemView): string {
  return `${v.qty}x ${v.name}${v.unitLabel ? ` — ${v.unitLabel}` : ""}`;
}

/**
 * Bloco de texto de um item (WhatsApp). Mantém o padrão atual — título,
 * adicionais com "+", bloco "Observação:" e o valor no fim — acrescentando
 * quantidade, preço unitário, base e subtotal dos adicionais.
 */
export function itemTextBlock(it: OrderItem): string {
  const v = normalizeItem(it);
  const lines: string[] = [itemTitle(v)];
  if (v.addons.length) {
    if (v.basePrice != null) lines.push(`Base: ${formatCurrency(v.basePrice)}`);
    v.addons.forEach((a) => lines.push(addonTextLine(a)));
    if (v.addonsTotal != null && v.addonsTotal > 0) lines.push(`Adicionais: ${formatCurrency(v.addonsTotal)}`);
  } else if (v.unitLabel) {
    lines.push("Sem adicionais");
  }
  if (v.obs) {
    lines.push("", "Observação:", v.obs);
  }
  lines.push("");
  lines.push(
    v.qty > 1 ? `${formatCurrency(v.lineTotal)} (${formatCurrency(v.unitPrice)} cada)` : formatCurrency(v.lineTotal)
  );
  return lines.join("\n");
}

/* ─────────────── Payload / resposta do banco (RPC create_order) ─────────────── */

/** Adicional como vai para a RPC. Uma entrada POR UNIDADE do adicional (2x
 *  Bacon = 2 entradas): a RPC nova agrupa e grava a quantidade; uma RPC antiga
 *  (antes da migration 016) soma entrada por entrada — o total sai certo nas
 *  duas, então a ordem de publicação (site × migration) não quebra preço. */
export interface RemoteAddon {
  addon_ref: string | null;
  name: string;
  price: number;
  quantity: 1;
}

export interface RemoteOrderItem {
  product_id: string | null;
  name: string;
  /** preço BASE do produto (a RPC soma os adicionais e revalida no catálogo). */
  unit_price: number;
  quantity: number;
  notes: string;
  unit_label: string | null;
  addons: RemoteAddon[];
}

export function toRemoteItems(items: OrderItem[]): RemoteOrderItem[] {
  return items.map((it) => {
    const v = normalizeItem(it);
    const addons: RemoteAddon[] = [];
    v.addons.forEach((a) => {
      for (let i = 0; i < a.qty; i++) {
        addons.push({ addon_ref: a.addonId ?? null, name: a.name, price: a.unitPrice ?? 0, quantity: 1 });
      }
    });
    return {
      product_id: it.productId ?? null,
      name: it.name,
      unit_price: v.basePrice ?? v.unitPrice,
      quantity: v.qty,
      notes: v.obs,
      unit_label: it.unitLabel ?? null,
      addons,
    };
  });
}

type Row = Record<string, unknown>;
const num = (x: unknown): number | null => (x == null || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));

/** Converte um item vindo do banco (RPC ou tabela) para OrderItem. Aceita as
 *  chaves da RPC (quantity, unit_price, subtotal, base_price...) e legado. */
export function fromRemoteItem(it: Row, addonRows: Row[] = []): OrderItem {
  const qty = Math.max(1, num(it.quantity) ?? 1);
  const unitPrice = num(it.unit_price) ?? 0;
  const addonItems = groupAddons(
    addonRows.map((a) => {
      const q = Math.max(1, num(a.quantity) ?? 1);
      const u = num(a.unit_price) ?? num(a.price_snapshot) ?? num(a.price) ?? 0;
      return {
        addonId: (a.addon_ref as string) ?? null,
        name: String(a.name ?? a.addon_name_snapshot ?? ""),
        qty: q,
        unitPrice: round2(u),
        total: round2(num(a.total) ?? num(a.total_price) ?? u * q),
      };
    })
  );
  const addonsTotal = round2(addonItems.reduce((s, a) => s + (a.total ?? 0), 0));
  const base = num(it.base_price);
  return {
    name: String(it.name ?? it.product_name_snapshot ?? ""),
    productId: (it.product_id as string) ?? null,
    qty,
    obs: String(it.notes ?? ""),
    unitPrice: round2(unitPrice),
    lineTotal: round2(num(it.subtotal) ?? num(it.line_total) ?? unitPrice * qty),
    basePrice: base != null ? round2(base) : round2(unitPrice - addonsTotal),
    addonItems,
    addonsTotal,
    addons: addonItems.map(addonLabel),
    addonsDetailed: addonItems.map((a) => ({ name: a.name, price: a.unitPrice ?? 0 })),
    unitLabel: (it.unit_label as string) || undefined,
  };
}
