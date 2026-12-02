/**
 * db.ts — camada de acesso a dados (Supabase).
 *
 * Cada store do app continua com a MESMA API síncrona de sempre (a UI não
 * muda). Este módulo só fornece, por baixo:
 *   • fetchX()  → hidrata o cache do store a partir do Supabase (leitura);
 *   • pushX()   → espelha o estado do store no Supabase (escrita).
 *
 * Tudo é protegido por `isSupabaseConfigured`: sem URL/chave, todas as funções
 * viram no-op e o projeto segue 100% no fallback local (localStorage).
 *
 * OBS de segurança: as ESCRITAS exigem admin autenticado (RLS). Enquanto o
 * Auth não é integrado (Bloco 5), o push é tentado e, se o RLS recusar, é
 * capturado sem quebrar nada — a edição permanece no cache local. As LEITURAS
 * públicas (catálogo, bairros ativos, config) já funcionam para todos.
 *
 * Import de tipos é `import type` de propósito: evita ciclo de importação em
 * runtime (os stores importam funções daqui; aqui só usamos os tipos deles).
 */
import { supabase, isSupabaseConfigured, requireSupabase } from "./supabase";
import type {
  Catalog, Category, CatalogProduct, ProductStatus, ProductBadge,
} from "@/services/catalog-store";
import type { Neighborhood } from "@/services/neighborhoods-store";
import type { Settings } from "@/services/settings-store";
import type { Coupon } from "@/services/coupons-store";
import type { Stock, Ingredient, Movement, RecipeLine, MovementType } from "@/services/stock-store";
import type { ManagedOrder } from "@/services/orders-store";
import type { OrderStatus } from "@/services/order-status";
import type { Review, ReviewStatus } from "@/services/reviews-store";
import type { Note } from "@/services/notes-store";
import { fromRemoteItem } from "@/services/order-items";

const ok = () => isSupabaseConfigured && supabase !== null;

/* ───────────────────────── CATÁLOGO ───────────────────────── */

const BADGE_COLS: Record<ProductBadge, "featured" | "best_seller" | "new_product" | "promo" | "limited"> = {
  destaque: "featured", mais_vendido: "best_seller", novidade: "new_product", promocao: "promo", limitado: "limited",
};

function rowToCategory(r: any): Category {
  return { id: r.id, name: r.name, order: r.sort_order ?? 0, hidden: !r.visible, description: r.description ?? undefined, icon: r.icon ?? undefined };
}
function rowToProduct(r: any, groupIds: string[]): CatalogProduct {
  const badges: ProductBadge[] = [];
  if (r.featured) badges.push("destaque");
  if (r.best_seller) badges.push("mais_vendido");
  if (r.new_product) badges.push("novidade");
  if (r.promo) badges.push("promocao");
  if (r.limited) badges.push("limitado");
  return {
    id: r.id, name: r.name, shortDesc: r.short_description ?? "", fullDesc: r.description ?? "",
    categoryId: r.category_id ?? "", price: Number(r.price) || 0,
    promoPrice: r.promotional_price != null ? Number(r.promotional_price) : null,
    image: r.image_url ?? null, prepTime: r.preparation_time ?? 0, weight: r.weight ?? "",
    status: (r.status as ProductStatus) ?? "disponivel", badges, ingredients: r.ingredients ?? [],
    addonGroupIds: groupIds, order: r.sort_order ?? 0,
  };
}

export async function fetchCatalog(): Promise<Catalog | null> {
  if (!ok()) return null;
  try {
    const [cats, prods, groups, adds, links] = await Promise.all([
      supabase!.from("categories").select("*").order("sort_order"),
      supabase!.from("products").select("*").order("sort_order"),
      supabase!.from("addon_groups").select("*").order("sort_order"),
      supabase!.from("addons").select("*").order("sort_order"),
      supabase!.from("product_addon_groups").select("*"),
    ]);
    if (cats.error || prods.error || groups.error || adds.error || links.error) {
      // eslint-disable-next-line no-console
      console.warn("[AVILEZ][catálogo] erro ao ler do Supabase (usando cache local):",
        cats.error || prods.error || groups.error || adds.error || links.error);
      return null;
    }
    // [DIAGNÓSTICO TEMPORÁRIO] — remover depois de conferir no console do site.
    // Mostra de onde o catálogo vem e se image_url está chegando do banco novo.
    try {
      const list = (prods.data ?? []) as any[];
      const comImg = list.filter((p) => p.image_url && String(p.image_url).trim()).length;
      // eslint-disable-next-line no-console
      console.log(
        `[AVILEZ][catálogo do Supabase] produtos: ${list.length} | com image_url: ${comImg}` +
        (list[0] ? ` | exemplo image_url: ${list[0].image_url}` : "")
      );
    } catch { /* ignore */ }
    // Supabase é a fonte oficial: se as queries funcionaram, use o que veio do
    // banco MESMO que vazio (não repovoa o cardápio antigo). Só mantém o
    // fallback local em caso de ERRO (tratado no return null acima).

    const byProduct = new Map<string, string[]>();
    (links.data ?? []).forEach((l: any) => byProduct.set(l.product_id, [...(byProduct.get(l.product_id) ?? []), l.group_id]));

    return {
      categories: (cats.data ?? []).map(rowToCategory),
      products: (prods.data ?? []).map((r: any) => rowToProduct(r, byProduct.get(r.id) ?? [])),
      groups: (groups.data ?? []).map((g: any) => ({ id: g.id, name: g.name, order: g.sort_order ?? 0, max: g.max_choices ?? 1, required: !!g.required })),
      addons: (adds.data ?? []).map((a: any) => ({ id: a.id, groupId: a.group_id, name: a.name, price: Number(a.price) || 0, available: !!a.available, order: a.sort_order ?? 0 })),
    };
  } catch {
    return null;
  }
}

/** Espelha o catálogo inteiro no Supabase (upsert de tudo + remove o que saiu). */
export async function pushCatalog(cat: Catalog): Promise<void> {
  if (!ok()) return;
  try {
    const s = supabase!;
    await s.from("categories").upsert(cat.categories.map((c) => ({
      id: c.id, name: c.name, slug: c.id, description: c.description ?? "", icon: c.icon ?? null,
      active: true, visible: !c.hidden, sort_order: c.order,
    })));
    await s.from("addon_groups").upsert(cat.groups.map((g) => ({ id: g.id, name: g.name, max_choices: g.max, required: g.required, sort_order: g.order })));
    await s.from("addons").upsert(cat.addons.map((a) => ({ id: a.id, group_id: a.groupId, name: a.name, price: a.price, available: a.available, sort_order: a.order })));
    await s.from("products").upsert(cat.products.map((p) => {
      const flags = { featured: false, best_seller: false, new_product: false, promo: false, limited: false };
      p.badges.forEach((b) => { flags[BADGE_COLS[b]] = true; });
      return {
        id: p.id, category_id: p.categoryId || null, name: p.name, slug: p.id,
        short_description: p.shortDesc, description: p.fullDesc, price: p.price,
        promotional_price: p.promoPrice, image_url: p.image, status: p.status,
        active: true, available: p.status === "disponivel", ...flags,
        preparation_time: p.prepTime, weight: p.weight, ingredients: p.ingredients, sort_order: p.order,
      };
    }));
    // vínculos produto↔grupo: recria (tabela pequena)
    const productIds = cat.products.map((p) => p.id);
    if (productIds.length) await s.from("product_addon_groups").delete().in("product_id", productIds);
    const rows = cat.products.flatMap((p) => p.addonGroupIds.map((g) => ({ product_id: p.id, group_id: g })));
    if (rows.length) await s.from("product_addon_groups").insert(rows);
    // remove itens que não existem mais localmente
    await pruneNotIn(s, "products", cat.products.map((p) => p.id));
    await pruneNotIn(s, "categories", cat.categories.map((c) => c.id));
    await pruneNotIn(s, "addons", cat.addons.map((a) => a.id));
    await pruneNotIn(s, "addon_groups", cat.groups.map((g) => g.id));
  } catch {
    /* RLS/erro: mantém local (Bloco 5 liga a persistência com Auth) */
  }
}

async function pruneNotIn(s: any, table: string, ids: string[]) {
  try {
    if (ids.length === 0) return;
    await s.from(table).delete().not("id", "in", `(${ids.map((i) => `"${i}"`).join(",")})`);
  } catch { /* ignore */ }
}

/* ───────────────────────── BAIRROS ───────────────────────── */

export async function fetchZones(): Promise<Neighborhood[] | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("delivery_zones").select("*").order("sort_order");
    if (error) return null; // só mantém local em ERRO; banco é a fonte (mesmo vazio)
    return (data ?? []).map((z: any) => ({ id: z.id, name: z.name, fee: Number(z.delivery_fee) || 0, avgTime: z.estimated_time ?? "", active: !!z.active }));
  } catch {
    return null;
  }
}

export async function pushZones(list: Neighborhood[]): Promise<void> {
  if (!ok()) return;
  try {
    const s = supabase!;
    // ids do store = slugs estáveis = PK (text) no banco. Upsert por id + prune
    // do que saiu (bairro apagado no Admin some do banco e do site).
    await s.from("delivery_zones").upsert(
      list.map((n, i) => ({
        id: n.id, name: n.name, delivery_fee: n.fee,
        estimated_time: n.avgTime, active: n.active, sort_order: i,
      }))
    );
    await pruneNotIn(s, "delivery_zones", list.map((n) => n.id));
  } catch {
    /* mantém local */
  }
}

/* ─────────────────────── CONFIGURAÇÕES ─────────────────────── */

export async function fetchSettings(): Promise<Partial<Settings> | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("app_settings").select("*");
    if (error || !data?.length) return null;
    const m = new Map<string, any>(data.map((r: any) => [r.key, r.value]));
    const out: Partial<Settings> = {};
    if (m.get("business")) out.business = m.get("business");
    if (m.get("hours")) out.hours = m.get("hours");
    if (m.get("landing")) out.landing = m.get("landing");
    if (m.get("admin")) out.admin = m.get("admin");
    const store = m.get("store");
    if (store && typeof store.open === "boolean") out.storeOpen = store.open;
    return out;
  } catch {
    return null;
  }
}

/** Escreve SOMENTE o status da loja (chave "store") — escrita dedicada e
 *  confiável, sem depender do upsert das demais configurações. */
export async function pushStoreOpen(open: boolean): Promise<boolean> {
  if (!ok()) return false;
  try {
    const { error } = await supabase!.from("app_settings").upsert({ key: "store", value: { open } });
    return !error;
  } catch {
    return false;
  }
}

/** Lê SOMENTE o status atual da loja no Supabase (ou null). */
export async function fetchStoreOpen(): Promise<boolean | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("app_settings").select("value").eq("key", "store").maybeSingle();
    if (error || !data) return null;
    const v = (data as any).value;
    return v && typeof v.open === "boolean" ? v.open : null;
  } catch {
    return null;
  }
}

export async function pushSettings(s: Settings): Promise<void> {
  if (!ok()) return;
  try {
    await supabase!.from("app_settings").upsert([
      { key: "business", value: s.business },
      { key: "hours", value: s.hours },
      { key: "landing", value: s.landing },
      { key: "admin", value: s.admin },
      { key: "store", value: { open: s.storeOpen } },
    ]);
  } catch {
    /* mantém local */
  }
}

/* ───────────────────────── CUPONS ───────────────────────── */

export async function fetchCoupons(): Promise<Coupon[] | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("coupons").select("*").order("created_at");
    if (error || !data) return null;
    return data.map((c: any): Coupon => ({
      id: c.id, code: c.code, description: c.description ?? "",
      type: c.discount_type === "fixed" ? "fixed" : "pct",
      value: Number(c.discount_type === "fixed" ? c.fixed_amount : c.percentage) || 0,
      minOrder: Number(c.minimum_order) || 0,
      validFrom: c.starts_at ?? null, expiresAt: c.expires_at ?? null,
      usageLimit: c.usage_limit ?? null, perCustomerLimit: c.usage_limit_per_customer ?? null,
      active: !!c.active,
    }));
  } catch { return null; }
}

export async function pushCoupons(list: Coupon[]): Promise<void> {
  if (!ok()) return;
  try {
    const s = supabase!;
    // upsert sem usage_count (preserva o contador do banco)
    await s.from("coupons").upsert(list.map((c) => ({
      id: c.id, code: c.code, description: c.description,
      discount_type: c.type, percentage: c.type === "pct" ? c.value : null,
      fixed_amount: c.type === "fixed" ? c.value : null, minimum_order: c.minOrder,
      starts_at: c.validFrom, expires_at: c.expiresAt,
      usage_limit: c.usageLimit, usage_limit_per_customer: c.perCustomerLimit, active: c.active,
    })));
    await pruneNotIn(s, "coupons", list.map((c) => c.id));
  } catch { /* mantém local */ }
}

export async function fetchCouponUsage(): Promise<Record<string, number> | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("coupons").select("id, usage_count");
    if (error || !data) return null;
    const map: Record<string, number> = {};
    data.forEach((c: any) => { map[c.id] = c.usage_count ?? 0; });
    return map;
  } catch { return null; }
}

/* ───────────────────────── ESTOQUE ───────────────────────── */

const MOV_TO_DB: Record<MovementType, string> = {
  entrada: "entrada", saida: "saida_manual", perda: "perda", ajuste: "ajuste",
};
const MOV_FROM_DB: Record<string, MovementType> = {
  entrada: "entrada", saida_manual: "saida", saida_automatica: "saida", perda: "perda", ajuste: "ajuste",
};

export async function fetchStock(): Promise<Stock | null> {
  if (!ok()) return null;
  try {
    const [ing, rec, mov] = await Promise.all([
      supabase!.from("ingredients").select("*").order("name"),
      supabase!.from("recipes").select("*"),
      supabase!.from("stock_movements").select("*").order("created_at", { ascending: false }).limit(500),
    ]);
    if (ing.error) return null;
    if (!ing.data?.length) return null; // banco ainda sem estoque → mantém local
    const ingredients: Ingredient[] = ing.data.map((r: any) => ({
      id: r.id, name: r.name, category: r.category, supplier: r.supplier ?? "",
      qty: Number(r.current_stock) || 0, minQty: Number(r.minimum_stock) || 0,
      unit: r.unit, buyPrice: Number(r.purchase_price) || 0, note: r.note ?? "",
    }));
    const recipes: Record<string, RecipeLine[]> = {};
    (rec.data ?? []).forEach((r: any) => {
      (recipes[r.product_id] ||= []).push({ ingredientId: r.ingredient_id, qty: Number(r.quantity) || 0 });
    });
    const movements: Movement[] = (mov.data ?? []).map((m: any) => ({
      id: m.id, ingredientId: m.ingredient_id, type: MOV_FROM_DB[m.type] ?? "ajuste",
      qty: Number(m.quantity) || 0, reason: m.reason ?? "", user: "Administrador",
      at: m.created_at, orderId: m.order_id ?? undefined,
    }));
    return { ingredients, movements, recipes };
  } catch { return null; }
}

export async function pushIngredientsAndRecipes(stock: Stock): Promise<void> {
  if (!ok()) return;
  try {
    const s = supabase!;
    await s.from("ingredients").upsert(stock.ingredients.map((i) => ({
      id: i.id, name: i.name, category: i.category, unit: i.unit,
      current_stock: i.qty, minimum_stock: i.minQty, purchase_price: i.buyPrice,
      supplier: i.supplier, note: i.note, active: true,
    })));
    await pruneNotIn(s, "ingredients", stock.ingredients.map((i) => i.id));
    // receitas: recria por produto (tabela pequena)
    const productIds = Object.keys(stock.recipes);
    if (productIds.length) await s.from("recipes").delete().in("product_id", productIds);
    const rows = productIds.flatMap((pid) =>
      stock.recipes[pid].map((l) => ({ product_id: pid, ingredient_id: l.ingredientId, quantity: l.qty }))
    );
    if (rows.length) await s.from("recipes").insert(rows);
  } catch { /* mantém local */ }
}

/** Insere uma movimentação MANUAL no Supabase (entrada/saída/perda/ajuste). */
export async function pushMovement(m: Movement, newQty: number): Promise<void> {
  if (!ok()) return;
  try {
    await supabase!.from("stock_movements").insert({
      ingredient_id: m.ingredientId, type: MOV_TO_DB[m.type] ?? "ajuste",
      quantity: m.qty, new_stock: newQty, reason: m.reason,
    });
  } catch { /* mantém local */ }
}

/* ─────────────────── PEDIDOS (admin) + status via RPC ─────────────────── */

/**
 * Lê `select * from <table> where <col> in (ids)` em LOTES.
 *
 * Antes era UMA requisição com TODOS os ids na URL: com o histórico crescendo,
 * a URL de order_item_addons (1 uuid por item de pedido) estourava o limite do
 * gateway e/ou o teto de 1000 linhas do PostgREST — o erro era engolido e os
 * adicionais sumiam do Admin e da comanda. Lotes pequenos + erro propagado.
 */
async function selectIn(s: any, table: string, col: string, ids: string[], chunk = 80): Promise<any[]> {
  const parts: string[][] = [];
  for (let i = 0; i < ids.length; i += chunk) parts.push(ids.slice(i, i + chunk));
  const results = await Promise.all(parts.map((part) => s.from(table).select("*").in(col, part)));
  const out: any[] = [];
  for (const { data, error } of results) {
    if (error) throw new Error(`[AVILEZ][pedidos] falha ao ler ${table}: ${error.message}`);
    out.push(...(data ?? []));
  }
  return out;
}

/** Igual ao selectIn, mas uma falha não derruba a lista de pedidos: registra
 *  o erro no console (antes era engolido em silêncio) e segue sem aquele dado. */
async function selectInSoft(s: any, table: string, col: string, ids: string[]): Promise<any[]> {
  try {
    return await selectIn(s, table, col, ids);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(e instanceof Error ? e.message : e);
    return [];
  }
}

const byPosition = (a: any, b: any) =>
  (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
  String(a.id).localeCompare(String(b.id));

/* ═════════════════════════ PEDIDOS (Admin) ═════════════════════════
 * Duas formas de ler pedidos:
 *  1) LISTAGEM LEVE paginada no servidor (aba Pedidos): só colunas da tabela
 *     `orders` + contagem de itens, 20 por página, cursor (created_at,id).
 *  2) DETALHE sob demanda (ao abrir um pedido): itens, adicionais com
 *     quantidade, histórico de status e endereço completo — de UM pedido.
 * O histórico completo (relatórios/clientes) continua em fetchAdminOrders,
 * mas agora só roda quando uma tela que precisa dele é aberta.
 */

/** Colunas que a listagem usa (nada de itens/adicionais/histórico). */
const BASE_LIST_COLUMNS =
  "id,order_number,created_at,status,payment_method,change_for,subtotal,delivery_fee,discount,total," +
  "coupon_code,customer_name,customer_phone,delivery_zone_name,address_snapshot,customer_notes," +
  "cancellation_reason,public_token,address_id";
/** Colunas da migration 018 (origem/operador). Se o banco ainda não tiver a
 *  018, a listagem segue funcionando sem elas (ver withChannelFallback). */
const PDV_LIST_COLUMNS = ",channel,operator_name";
export let ORDER_LIST_COLUMNS = BASE_LIST_COLUMNS + PDV_LIST_COLUMNS;
let channelSupported = true;
/** Executa a consulta; se o banco não tiver a coluna `channel` (antes da
 *  018), repete sem ela e passa a tratar todos os pedidos como "site". */
async function withChannelFallback<T extends { error: { message: string } | null }>(run: () => PromiseLike<T>): Promise<T> {
  const r = await run();
  if (r.error && channelSupported && /channel|operator_name/.test(r.error.message)) {
    channelSupported = false;
    ORDER_LIST_COLUMNS = BASE_LIST_COLUMNS;
    return run();
  }
  return r;
}

export const ACTIVE_STATUSES: OrderStatus[] = ["recebido", "confirmado", "producao", "entrega"];

export interface OrderDetailData {
  items: ReturnType<typeof fromRemoteItem>[];
  history: { status: OrderStatus; at: string }[];
  address: { street?: string; number?: string; complement?: string; reference?: string; cep?: string } | null;
  /** pagamentos (vendas do PDV: integral ou dividido, com troco) */
  payments?: { method: string; amount: number; received: number | null; change: number }[];
}

/** Linha de `orders` → ManagedOrder (detalhe opcional). Sem detalhe, `items`
 *  fica vazio e `detailLoaded` = false (a listagem usa `itemCount`). */
export function rowToManagedOrder(o: any, detail?: OrderDetailData | null, itemCount?: number): ManagedOrder {
  const a = detail?.address ?? null;
  // fallback: address_snapshot é "Rua, Número" (gravado pelo create_order)
  const snap = String(o.address_snapshot ?? "");
  const snapNumIdx = snap.lastIndexOf(",");
  const snapStreet = snapNumIdx >= 0 ? snap.slice(0, snapNumIdx).trim() : snap.trim();
  const snapNumber = snapNumIdx >= 0 ? snap.slice(snapNumIdx + 1).trim() : "";
  return {
    id: o.order_number ?? o.id,
    createdAt: o.created_at,
    status: o.status as OrderStatus,
    customer: {
      name: o.customer_name ?? "", phone: o.customer_phone ?? "",
      street: a?.street || snapStreet, number: a?.number || snapNumber,
      complement: a?.complement ?? "", neighborhood: o.delivery_zone_name ?? "",
      reference: a?.reference ?? "", cep: a?.cep ?? "",
    },
    payment: o.payment_method, changeFor: o.change_for != null ? String(o.change_for) : null,
    // estrutura única (order-items): base, adicionais c/ quantidade, unidade
    items: detail?.items ?? [],
    subtotal: Number(o.subtotal) || 0, fee: Number(o.delivery_fee) || 0,
    discount: Number(o.discount) || 0, coupon: o.coupon_code ?? null, total: Number(o.total) || 0,
    notes: o.customer_notes || undefined,
    trackingUrl: "",
    history: detail?.history ?? [],
    cancelReason: o.cancellation_reason ?? undefined,
    publicToken: o.public_token,
    dbId: o.id,
    channel: (o.channel as "site" | "pdv" | "manual" | undefined) ?? "site",
    operatorName: o.operator_name ?? undefined,
    payments: detail?.payments?.length ? detail.payments : undefined,
    itemCount: detail ? detail.items.reduce((s, i) => s + i.qty, 0) : itemCount,
    detailLoaded: !!detail,
  } as ManagedOrder;
}

/** Agrupa linhas por uma coluna. */
function groupBy(rows: any[], col: string): Map<string, any[]> {
  const m = new Map<string, any[]>();
  rows.forEach((r) => m.set(r[col], [...(m.get(r[col]) ?? []), r]));
  return m;
}

/** Monta o detalhe (itens+adicionais+histórico+endereço) de VÁRIOS pedidos. */
async function loadDetails(s: any, orders: any[]): Promise<Map<string, OrderDetailData>> {
  const ids = orders.map((o: any) => o.id);
  const addrIds = orders.map((o: any) => o.address_id).filter((x: any): x is string => !!x);
  const [items, hist, addrs] = await Promise.all([
    selectInSoft(s, "order_items", "order_id", ids),
    selectInSoft(s, "order_status_history", "order_id", ids),
    selectInSoft(s, "customer_addresses", "id", addrIds),
  ]);
  // adicionais de cada item (inclui o "Combo (...)"), do snapshot do pedido
  const pdvIds = orders.filter((o: any) => o.channel === "pdv").map((o: any) => o.id);
  const [itemAddons, pays] = await Promise.all([
    selectInSoft(s, "order_item_addons", "order_item_id", items.map((it: any) => it.id)),
    pdvIds.length ? selectInSoft(s, "order_payments", "order_id", pdvIds) : Promise.resolve([]),
  ]);
  const paysByOrder = groupBy(pays.sort(byPosition), "order_id");
  const addonsByItem = groupBy(itemAddons.sort(byPosition), "order_item_id");
  const itemsByOrder = groupBy(items.sort(byPosition), "order_id");
  const histByOrder = groupBy(hist, "order_id");
  const addrById = new Map<string, any>(addrs.map((a: any) => [a.id, a]));
  const out = new Map<string, OrderDetailData>();
  for (const o of orders) {
    out.set(o.id, {
      items: (itemsByOrder.get(o.id) ?? []).map((it: any) => fromRemoteItem(it, addonsByItem.get(it.id) ?? [])),
      history: (histByOrder.get(o.id) ?? [])
        .sort((a2: any, b2: any) => String(a2.created_at).localeCompare(String(b2.created_at)))
        .map((h: any) => ({ status: h.new_status as OrderStatus, at: h.created_at })),
      address: o.address_id ? addrById.get(o.address_id) ?? null : null,
      payments: (paysByOrder.get(o.id) ?? []).map((p: any) => ({
        method: String(p.method), amount: Number(p.amount) || 0,
        received: p.received == null ? null : Number(p.received), change: Number(p.change) || 0,
      })),
    });
  }
  return out;
}

/** Soma de unidades por pedido (para "N itens" no card), só dos ids pedidos. */
async function itemCounts(s: any, ids: string[]): Promise<Map<string, number>> {
  const m = new Map<string, number>();
  if (!ids.length) return m;
  const { data, error } = await s.from("order_items").select("order_id,quantity").in("order_id", ids);
  if (error) {
    // eslint-disable-next-line no-console
    console.warn("[AVILEZ][pedidos] contagem de itens:", error.message);
    return m;
  }
  (data ?? []).forEach((r: any) => m.set(r.order_id, (m.get(r.order_id) ?? 0) + (Number(r.quantity) || 0)));
  return m;
}

export interface OrdersPageQuery {
  /** ISO inclusivo. Omitido = sem limite inferior (histórico completo). */
  from?: string;
  /** ISO exclusivo. Omitido = até agora. */
  to?: string;
  statuses?: OrderStatus[];
  /** Busca por nº do pedido, nome, telefone ou bairro. */
  search?: string;
  /** Origem: site, PDV (balcão) ou todos. */
  channel?: "site" | "pdv" | null;
  /** Cursor da página anterior (último pedido recebido). */
  cursor?: { createdAt: string; id: string } | null;
  limit?: number;
}

export interface OrdersPageResult {
  orders: ManagedOrder[];
  /** Cursor para a próxima página (null = acabou). */
  nextCursor: { createdAt: string; id: string } | null;
}

/** Texto seguro para os filtros `or()` do PostgREST (sem , ( ) " % *). */
function cleanSearch(q: string): string {
  return q.replace(/[,()"%*\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

/**
 * Uma página de pedidos, do mais recente ao mais antigo, filtrada NO SERVIDOR.
 * Paginação por cursor (keyset) em (created_at desc, id desc): um pedido novo
 * chegando entre duas páginas não desloca a lista — sem duplicar nem pular.
 */
export async function fetchOrdersPage(q: OrdersPageQuery): Promise<OrdersPageResult> {
  if (!ok()) throw new Error("Supabase não configurado.");
  const s = supabase!;
  const limit = Math.min(Math.max(q.limit ?? 20, 1), 100);
  const build = () => {
  let req = s
    .from("orders")
    .select(ORDER_LIST_COLUMNS)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (q.from) req = req.gte("created_at", q.from);
  if (q.to) req = req.lt("created_at", q.to);
  if (q.statuses && q.statuses.length) req = req.in("status", q.statuses);
  const term = cleanSearch(q.search ?? "");
  if (term) {
    const digits = term.replace(/\D/g, "");
    // telefone só quando a busca é um número (senão "Cliente 123" casaria
    // com qualquer telefone que tenha 1, 2 e 3)
    const isPhone = /^[\d\s()+-]+$/.test(term) && digits.length >= 3;
    const parts = [
      `order_number.ilike.*${term}*`,
      `customer_name.ilike.*${term}*`,
      `delivery_zone_name.ilike.*${term}*`,
    ];
    // telefone é salvo formatado "(21) 99999-0000": casa os dígitos em ordem
    if (isPhone) parts.push(`customer_phone.ilike.*${digits.split("").join("*")}*`);
    req = req.or(parts.join(","));
  }
  if (q.cursor) {
    const c = q.cursor;
    // `lte` redundante: deixa o índice (created_at desc, id desc) cortar
    // direto na posição do cursor em vez de varrer as linhas mais novas.
    req = req.lte("created_at", c.createdAt);
    req = req.or(`created_at.lt."${c.createdAt}",and(created_at.eq."${c.createdAt}",id.lt.${c.id})`);
  }
  if (q.channel && channelSupported) req = req.eq("channel", q.channel);
  return req;
  };
  // sem a 018 não existe venda do PDV: filtro "PDV" volta vazio
  if (q.channel === "pdv" && !channelSupported) return { orders: [], nextCursor: null };
  const { data, error } = await withChannelFallback(build);
  if (error) throw new Error(error.message);
  if (q.channel === "pdv" && !channelSupported) return { orders: [], nextCursor: null };
  const rows = (data ?? []) as any[];
  const page = rows.slice(0, limit);
  const counts = await itemCounts(s, page.map((r) => r.id));
  const last = page[page.length - 1];
  return {
    orders: page.map((r) => rowToManagedOrder(r, null, counts.get(r.id) ?? 0)),
    nextCursor: rows.length > limit && last ? { createdAt: last.created_at, id: last.id } : null,
  };
}

/** Pedidos EM ANDAMENTO (qualquer data) — sempre visíveis em "Hoje". */
export async function fetchActiveOrders(max = 100): Promise<ManagedOrder[]> {
  const r = await fetchOrdersPage({ statuses: ACTIVE_STATUSES, limit: max });
  return r.orders;
}

/** Uma linha (para pedido novo vindo do Realtime sem colunas completas). */
export async function fetchOrderRow(dbId: string): Promise<ManagedOrder | null> {
  if (!ok()) return null;
  const s = supabase!;
  const { data, error } = await withChannelFallback(() => s.from("orders").select(ORDER_LIST_COLUMNS).eq("id", dbId).maybeSingle());
  if (error || !data) return null;
  const counts = await itemCounts(s, [dbId]);
  return rowToManagedOrder(data, null, counts.get(dbId) ?? 0);
}

/** Detalhe completo de UM pedido (aberto no Admin / impressão). */
export async function fetchOrderDetail(dbId: string): Promise<ManagedOrder | null> {
  if (!ok()) return null;
  const s = supabase!;
  const { data, error } = await withChannelFallback(() => s.from("orders").select(ORDER_LIST_COLUMNS).eq("id", dbId).maybeSingle());
  if (error) throw new Error(error.message);
  if (!data) return null;
  const det = await loadDetails(s, [data]);
  return rowToManagedOrder(data, det.get(dbId) ?? null);
}

/** Contagem por status no período (RPC da migration 017). null = indisponível. */
export async function fetchOrderCounts(from?: string, to?: string): Promise<Record<string, number> | null> {
  if (!ok()) return null;
  const { data, error } = await supabase!.rpc("admin_order_counts", { p_from: from ?? null, p_to: to ?? null });
  if (error || !data) return null;
  return data as Record<string, number>;
}

/** Pedidos recentes p/ o sino de notificações (consulta mínima). */
export async function fetchRecentOrdersLite(sinceIso: string, limit = 12): Promise<{ id: string; status: OrderStatus; createdAt: string }[]> {
  if (!ok()) return [];
  const { data, error } = await supabase!
    .from("orders")
    .select("order_number,status,created_at")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data ?? []).map((r: any) => ({ id: r.order_number, status: r.status, createdAt: r.created_at }));
}

/**
 * HISTÓRICO COMPLETO com detalhes (Relatórios, Clientes, Dashboard).
 * Só é chamado quando uma dessas telas está aberta. Lê `orders` em blocos de
 * 1000 (o PostgREST corta em 1000 linhas por consulta — antes, pedidos além
 * disso sumiam em silêncio).
 */
export async function fetchAdminOrders(): Promise<ManagedOrder[] | null> {
  if (!ok()) return null;
  try {
    const s = supabase!;
    const orders: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await s
        .from("orders")
        .select("*")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + 999);
      if (error) return null;
      orders.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    const det = await loadDetails(s, orders);
    return orders.map((o: any) => rowToManagedOrder(o, det.get(o.id) ?? null));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[AVILEZ][pedidos] erro ao ler pedidos do Supabase (mantendo a lista atual):", e);
    return null;
  }
}

/** Exclui um pedido (admin) via RPC segura. Lança em falha. */
export async function deleteOrderRemote(dbId: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc("delete_order_admin", { p_order_id: dbId });
  if (error) throw new Error(error.message || "Falha ao excluir o pedido.");
}

/** Muda status via RPC (baixa estoque idempotente ao confirmar). Lança em falha. */
export async function changeStatusRemote(dbId: string, status: OrderStatus): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc("change_order_status", { p_order_id: dbId, p_new_status: status });
  if (error) throw new Error(error.message || "Falha ao mudar status.");
}

export async function cancelOrderRemote(dbId: string, reason: string): Promise<void> {
  const sb = requireSupabase();
  // 018: registra quem cancelou e protege vendas de caixa já fechado.
  // Sem a 018 no banco, usa o cancelamento antigo (mesmo comportamento de antes).
  const v2 = await sb.rpc("cancel_order_v2", { p_order_id: dbId, p_reason: reason.trim() || "Sem motivo informado", p_restock: false, p_pin: null });
  if (!v2.error) return;
  if (!/cancel_order_v2|function|schema cache/i.test(v2.error.message)) {
    throw new Error(v2.error.message.includes("CAIXA_DA_VENDA_FECHADO") ? "O caixa desta venda já foi fechado. Reabra o caixa no PDV para cancelar." : v2.error.message);
  }
  const { error } = await sb.rpc("cancel_order", { p_order_id: dbId, p_reason: reason });
  if (error) throw new Error(error.message || "Falha ao cancelar.");
}

/* ───────────────────────── AVALIAÇÕES ───────────────────────── */

export async function fetchReviews(): Promise<Review[] | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("reviews").select("*").order("created_at", { ascending: false });
    if (error || !data) return null;
    return data.map((r: any): Review => ({
      id: r.id, name: r.customer_name ?? "", orderId: r.order_id ?? null,
      rating: r.rating ?? 5, comment: r.comment ?? "", createdAt: r.created_at,
      status: r.status as ReviewStatus,
    }));
  } catch { return null; }
}

export async function setReviewStatusRemote(id: string, status: ReviewStatus): Promise<void> {
  if (!ok()) return;
  try { await supabase!.from("reviews").update({ status, moderated_at: new Date().toISOString() }).eq("id", id); }
  catch { /* mantém local */ }
}

export async function deleteReviewRemote(id: string): Promise<void> {
  if (!ok()) return;
  try { await supabase!.from("reviews").delete().eq("id", id); } catch { /* ignore */ }
}

/** Cliente envia avaliação pela RPC segura (por public_token). Lança em falha. */
/** Cliente confirma o recebimento (saiu para entrega → entregue) pela RPC
 *  segura, por public_token. Idempotente; lança em status inválido. */
export async function confirmOrderReceived(token: string): Promise<{ ok: boolean; status?: string }> {
  const sb = requireSupabase();
  const { data, error } = await sb.rpc("confirm_order_received", { p_token: token });
  if (error) throw new Error(error.message || "Falha ao confirmar recebimento.");
  const d = (data ?? {}) as any;
  return { ok: !!d.ok, status: d.status };
}

/** Estado da avaliação de um pedido pelo public_token (para o acompanhamento):
 *  revela só se está entregue e se já foi avaliado. Sem dados sensíveis. */
export async function fetchOrderReviewStatus(token: string): Promise<{ found: boolean; delivered: boolean; reviewed: boolean } | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.rpc("order_review_status", { p_token: token });
    if (error || !data) return null;
    const d = data as any;
    return { found: !!d.found, delivered: !!d.delivered, reviewed: !!d.reviewed };
  } catch {
    return null;
  }
}

export async function submitReviewRemote(token: string, rating: number, comment: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.rpc("submit_review", { p_token: token, p_rating: rating, p_comment: comment });
  if (error) throw new Error(error.message || "Falha ao enviar avaliação.");
}

/* ───────────────────────── ANOTAÇÕES ───────────────────────── */

export async function fetchNotes(): Promise<Note[] | null> {
  if (!ok()) return null;
  try {
    const { data, error } = await supabase!.from("notes").select("*").order("created_at", { ascending: false });
    if (error || !data) return null;
    return data.map((n: any): Note => ({
      id: n.id, title: n.title, content: n.content ?? "", priority: n.priority,
      date: n.due_date ?? null, status: n.status, createdAt: n.created_at,
    }));
  } catch { return null; }
}

export async function pushNotes(list: Note[]): Promise<void> {
  if (!ok()) return;
  try {
    const s = supabase!;
    await s.from("notes").upsert(list.map((n) => ({
      id: n.id, title: n.title, content: n.content, priority: n.priority,
      status: n.status, due_date: n.date,
    })));
    await pruneNotIn(s, "notes", list.map((n) => n.id));
  } catch { /* mantém local */ }
}

/* ─────────── CRUD manual de grupos/adicionais (Admin) — dedicado ───────────
 * Mutações focadas (uma de cada vez), com erro propagado para a UI mostrar.
 * A RLS de admin já permite escrever em addons/addon_groups; as FKs cuidam da
 * integridade (addons.group_id e product_addon_groups.group_id = ON DELETE
 * CASCADE; order_item_addons.addon_id = ON DELETE SET NULL → histórico intacto). */
export async function createGroupRemote(g: { id: string; name: string; max: number; required: boolean; order: number }): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.from("addon_groups").insert({ id: g.id, name: g.name, max_choices: g.max, required: g.required, sort_order: g.order });
  if (error) throw new Error(error.message);
}
export async function updateGroupRemote(id: string, patch: { name?: string; max?: number; required?: boolean }): Promise<void> {
  const sb = requireSupabase();
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.max !== undefined) row.max_choices = patch.max;
  if (patch.required !== undefined) row.required = patch.required;
  const { error } = await sb.from("addon_groups").update(row).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function deleteGroupRemote(id: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.from("addon_groups").delete().eq("id", id); // cascata: addons + vínculos
  if (error) throw new Error(error.message);
}
export async function createAddonRemote(a: { id: string; groupId: string; name: string; price: number; available: boolean; order: number }): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.from("addons").insert({ id: a.id, group_id: a.groupId, name: a.name, price: a.price, available: a.available, sort_order: a.order });
  if (error) throw new Error(error.message);
}
export async function updateAddonRemote(id: string, patch: { name?: string; price?: number; available?: boolean }): Promise<void> {
  const sb = requireSupabase();
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.name = patch.name;
  if (patch.price !== undefined) row.price = patch.price;
  if (patch.available !== undefined) row.available = patch.available;
  const { error } = await sb.from("addons").update(row).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function deleteAddonRemote(id: string): Promise<void> {
  const sb = requireSupabase();
  const { error } = await sb.from("addons").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

/* ─────────── Produto (Admin): mutação DEDICADA de UM produto ───────────
 * Atualiza/insere SÓ a linha daquele produto + os vínculos DELE — NUNCA o
 * catálogo inteiro e NUNCA prune. Assim salvar um produto não pode, em
 * hipótese alguma, apagar ou sobrescrever os outros produtos do Supabase.
 * Lança em erro (nada de falha silenciosa). */
function productRow(id: string, p: CatalogProduct, order: number): Record<string, unknown> {
  const flags = { featured: false, best_seller: false, new_product: false, promo: false, limited: false };
  p.badges.forEach((b) => { flags[BADGE_COLS[b]] = true; });
  return {
    id, category_id: p.categoryId || null, name: p.name, slug: id,
    short_description: p.shortDesc, description: p.fullDesc, price: p.price,
    promotional_price: p.promoPrice, image_url: p.image, status: p.status,
    active: true, available: p.status === "disponivel", ...flags,
    preparation_time: p.prepTime, weight: p.weight, ingredients: p.ingredients, sort_order: order,
  };
}
async function syncProductGroups(id: string, groupIds: string[]): Promise<void> {
  const s = requireSupabase();
  // recria SÓ os vínculos deste produto (escopo product_id = id)
  const del = await s.from("product_addon_groups").delete().eq("product_id", id);
  if (del.error) throw new Error(del.error.message);
  if (groupIds.length) {
    const ins = await s.from("product_addon_groups").insert(groupIds.map((g) => ({ product_id: id, group_id: g })));
    if (ins.error) throw new Error(ins.error.message);
  }
}
export async function updateProductRemote(id: string, p: CatalogProduct, order: number): Promise<void> {
  const s = requireSupabase();
  const { error } = await s.from("products").update(productRow(id, p, order)).eq("id", id);
  if (error) throw new Error(error.message);
  await syncProductGroups(id, p.addonGroupIds);
}
export async function createProductRemote(id: string, p: CatalogProduct, order: number): Promise<void> {
  const s = requireSupabase();
  const { error } = await s.from("products").insert(productRow(id, p, order));
  if (error) throw new Error(error.message);
  await syncProductGroups(id, p.addonGroupIds);
}
