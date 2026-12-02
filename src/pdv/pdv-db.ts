/**
 * pdv-db.ts — chamadas do PDV ao Supabase (funções da migration 018).
 * Toda regra de dinheiro (preço, desconto, pagamentos, troco, estoque, caixa)
 * é validada NO BANCO, numa transação. Aqui só montamos o pedido e
 * traduzimos os erros para mensagens claras ao operador.
 */
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import { fromRemoteItem, type OrderItem } from "@/services/order-items";

export const BASE_METHODS = ["Dinheiro", "PIX", "Cartão de Débito", "Cartão de Crédito"] as const;

export interface CashSummary {
  session_id: string;
  status: "aberto" | "fechado";
  opened_at: string;
  opened_by_name: string;
  opening_amount: number;
  sales_count: number;
  sales_total: number;
  discount_total: number;
  cancelled_count: number;
  cancelled_total: number;
  by_method: Record<string, number>;
  cash_sales: number;
  pix_sales: number;
  card_sales: number;
  other_sales: number;
  sangrias: number;
  sangrias_count: number;
  suprimentos: number;
  suprimentos_count: number;
  expected_cash: number;
}

export interface CashClosure {
  id: string;
  session_id: string;
  summary: CashSummary;
  expected_cash: number;
  counted_cash: number;
  difference: number;
  notes: string;
  closed_by_name: string;
  closed_at: string;
}

export interface CashMovement {
  id: string;
  type: "sangria" | "suprimento";
  amount: number;
  reason: string;
  created_by_name: string;
  created_at: string;
  cancelled_at: string | null;
  cancelled_by_name: string | null;
  cancel_reason: string | null;
}

export interface PaymentInput {
  method: string;
  amount: number;
  /** só em dinheiro: valor entregue pelo cliente (gera troco) */
  received?: number | null;
}

export interface SalePayload {
  client_request_id: string;
  items: unknown[];
  payments: PaymentInput[];
  discount?: { type: "fixed" | "pct"; value: number; reason: string } | null;
  customer_name?: string;
  notes?: string;
  allow_negative_stock?: boolean;
  authorization_pin?: string;
}

export interface SaleResult {
  order_id: string;
  order_number: string;
  created_at: string;
  status: string;
  subtotal: number;
  discount: number;
  total: number;
  change: number;
  operator_name: string;
  customer_name: string;
  notes: string;
  items: OrderItem[];
  payments: { method: string; amount: number; received: number | null; change: number }[];
  /** true = a venda já existia (reenvio do mesmo id, ex.: duplo clique) */
  duplicate?: boolean;
}

export interface PdvSaleRow {
  id: string;
  order_number: string;
  created_at: string;
  status: string;
  total: number;
  discount: number;
  payment_method: string;
  operator_name: string;
  customer_name: string;
  change_given: number | null;
  cancellation_reason: string | null;
  cancelled_by_name: string | null;
  item_count: number;
  payments: { method: string; amount: number }[];
}

export interface PdvFilters {
  from?: string;
  to?: string;
  operator?: string | null;
  method?: string | null;
  product?: string | null;
}

/** Erro do PDV com código estável e indicação de falha de conexão. */
export class PdvError extends Error {
  code: string;
  network: boolean;
  constructor(code: string, message: string, network = false) {
    super(message);
    this.code = code;
    this.network = network;
  }
}

const MESSAGES: Record<string, string> = {
  NAO_AUTORIZADO: "Seu usuário não tem permissão para esta ação.",
  CAIXA_FECHADO: "O caixa está fechado. Abra o caixa para vender.",
  CAIXA_JA_ABERTO: "Já existe um caixa aberto.",
  CAIXA_DA_VENDA_FECHADO: "O caixa desta venda já foi fechado. Reabra o caixa (admin) para cancelar.",
  ESTOQUE_INSUFICIENTE: "Estoque insuficiente",
  AUTORIZACAO_NECESSARIA: "Esta ação precisa da autorização de um administrador (PIN).",
  PIN_INCORRETO: "PIN incorreto.",
  PIN_INVALIDO: "O PIN precisa ter de 4 a 8 números.",
  PAGAMENTO_NAO_CONFERE: "A soma dos pagamentos não confere com o total.",
  PAGAMENTO_OBRIGATORIO: "Informe a forma de pagamento.",
  FORMA_DE_PAGAMENTO_INVALIDA: "Forma de pagamento não habilitada.",
  VALOR_DE_PAGAMENTO_INVALIDO: "Valor de pagamento inválido.",
  VALOR_RECEBIDO_MENOR: "O valor recebido em dinheiro é menor que o valor a pagar.",
  TROCO_SO_EM_DINHEIRO: "Troco só existe em pagamento em dinheiro.",
  SALDO_INSUFICIENTE: "Não há dinheiro suficiente no caixa para essa sangria.",
  MOTIVO_OBRIGATORIO: "Informe o motivo.",
  MOTIVO_DO_DESCONTO_OBRIGATORIO: "Informe o motivo do desconto.",
  DESCONTO_INVALIDO: "Desconto inválido.",
  VALOR_INVALIDO: "Valor inválido.",
  PEDIDO_VAZIO: "A venda está vazia.",
  QUANTIDADE_INVALIDA: "Quantidade inválida.",
  SO_ULTIMO_CAIXA: "Só é possível reabrir o último caixa.",
  PEDIDO_NAO_ENCONTRADO: "Venda não encontrada.",
  ID_DA_VENDA_OBRIGATORIO: "Falha interna: venda sem identificador.",
};

function isNetworkMessage(m: string): boolean {
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|timeout|timed out|ERR_INTERNET|ECONNREFUSED|503|504/i.test(m);
}

export function toPdvError(e: unknown): PdvError {
  if (e instanceof PdvError) return e;
  const raw = String((e as { message?: string })?.message ?? e ?? "");
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return new PdvError("SEM_CONEXAO", "Sem conexão com a internet.", true);
  }
  if (isNetworkMessage(raw)) return new PdvError("SEM_CONEXAO", "Sem conexão com o servidor.", true);
  const code = Object.keys(MESSAGES).find((k) => raw.includes(k));
  if (code === "ESTOQUE_INSUFICIENTE") {
    const which = raw.split("ESTOQUE_INSUFICIENTE:")[1]?.trim();
    return new PdvError(code, `Estoque insuficiente${which ? `: ${which}` : ""}.`);
  }
  if (code === "PAGAMENTO_NAO_CONFERE") {
    const detail = raw.split("PAGAMENTO_NAO_CONFERE:")[1]?.trim();
    return new PdvError(code, `${MESSAGES[code]}${detail ? ` (${detail})` : ""}`);
  }
  return new PdvError(code ?? "ERRO", code ? MESSAGES[code] : raw || "Erro inesperado.");
}

function client() {
  if (!isSupabaseConfigured || !supabase) throw new PdvError("SEM_BACKEND", "O PDV precisa do Supabase configurado.");
  return supabase;
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  let res: { data: unknown; error: { message: string } | null };
  try {
    res = await client().rpc(fn, args);
  } catch (e) {
    throw toPdvError(e);
  }
  if (res.error) throw toPdvError(res.error);
  return res.data as T;
}

const num = (v: unknown) => Number(v) || 0;
function normSummary(s: Record<string, unknown> | null): CashSummary | null {
  if (!s) return null;
  const n = (k: string) => num(s[k]);
  const byMethod: Record<string, number> = {};
  Object.entries((s.by_method as Record<string, unknown>) ?? {}).forEach(([k, v]) => (byMethod[k] = num(v)));
  return {
    ...(s as unknown as CashSummary),
    opening_amount: n("opening_amount"), sales_count: n("sales_count"), sales_total: n("sales_total"),
    discount_total: n("discount_total"), cancelled_count: n("cancelled_count"), cancelled_total: n("cancelled_total"),
    by_method: byMethod, cash_sales: n("cash_sales"), pix_sales: n("pix_sales"), card_sales: n("card_sales"),
    other_sales: n("other_sales"), sangrias: n("sangrias"), sangrias_count: n("sangrias_count"),
    suprimentos: n("suprimentos"), suprimentos_count: n("suprimentos_count"), expected_cash: n("expected_cash"),
  };
}

// ───────────────────────── caixa ─────────────────────────
export async function getOpenSession(): Promise<CashSummary | null> {
  return normSummary(await rpc<Record<string, unknown> | null>("pdv_current_session"));
}
export async function openCash(amount: number, notes = ""): Promise<CashSummary> {
  return normSummary(await rpc("open_cash_session", { p_opening_amount: amount, p_notes: notes }))!;
}
export async function addCashMovement(type: "sangria" | "suprimento", amount: number, reason: string): Promise<CashSummary> {
  return normSummary(await rpc("add_cash_movement", { p_type: type, p_amount: amount, p_reason: reason }))!;
}
export async function cancelCashMovement(id: string, reason: string, pin?: string): Promise<CashSummary> {
  return normSummary(await rpc("cancel_cash_movement", { p_movement_id: id, p_reason: reason, p_pin: pin || null }))!;
}
export async function closeCash(counted: number, notes = ""): Promise<CashClosure> {
  const c = await rpc<Record<string, unknown>>("close_cash_session", { p_counted_cash: counted, p_notes: notes });
  return { ...(c as unknown as CashClosure), summary: normSummary(c.summary as Record<string, unknown>)!, expected_cash: num(c.expected_cash), counted_cash: num(c.counted_cash), difference: num(c.difference) };
}
export async function reopenCash(sessionId: string, reason: string, pin?: string): Promise<CashSummary> {
  return normSummary(await rpc("reopen_cash_session", { p_session_id: sessionId, p_reason: reason, p_pin: pin || null }))!;
}
export async function listCashMovements(sessionId: string): Promise<CashMovement[]> {
  const { data, error } = await client()
    .from("cash_movements")
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw toPdvError(error);
  return ((data ?? []) as CashMovement[]).map((m) => ({ ...m, amount: num(m.amount) }));
}
export async function cashHistory(limit = 30): Promise<{ id: string; status: string; opened_at: string; opened_by_name: string; opening_amount: number; closed_at: string | null; closed_by_name: string | null; last_closure: CashClosure | null; closures: number }[]> {
  return (await rpc("pdv_cash_history", { p_limit: limit })) ?? [];
}

// ───────────────────────── vendas ─────────────────────────
function normSale(r: Record<string, unknown>): SaleResult {
  return {
    ...(r as unknown as SaleResult),
    subtotal: num(r.subtotal), discount: num(r.discount), total: num(r.total), change: num(r.change),
    items: ((r.items as Record<string, unknown>[]) ?? []).map((it) => fromRemoteItem(it, (it.addons as Record<string, unknown>[]) ?? [])),
    payments: ((r.payments as Record<string, unknown>[]) ?? []).map((p) => ({
      method: String(p.method), amount: num(p.amount), received: p.received == null ? null : num(p.received), change: num(p.change),
    })),
  };
}

/** Registra a venda (transação única no banco). Reenviar o mesmo
 *  client_request_id devolve a MESMA venda — nunca duplica. */
export async function createSale(payload: SalePayload): Promise<SaleResult> {
  return normSale(await rpc("create_pdv_sale", { payload }));
}

/** A venda com este id chegou a ser gravada? (após queda de conexão) */
export async function findSaleByRequest(requestId: string): Promise<{ id: string; order_number: string } | null> {
  let res: { data: unknown; error: { message: string } | null };
  try {
    res = await client().from("orders").select("id,order_number").eq("client_request_id", requestId).maybeSingle();
  } catch (e) {
    throw toPdvError(e);
  }
  if (res.error) throw toPdvError(res.error);
  return (res.data as { id: string; order_number: string } | null) ?? null;
}

export async function cancelSale(orderId: string, reason: string, restock: boolean, pin?: string): Promise<{ restocked: number }> {
  const r = await rpc<{ restocked: number }>("cancel_order_v2", { p_order_id: orderId, p_reason: reason, p_restock: restock, p_pin: pin || null });
  return { restocked: num(r?.restocked) };
}

export async function setSaleStatus(orderId: string, status: "producao" | "entregue"): Promise<void> {
  await rpc("pdv_set_status", { p_order_id: orderId, p_status: status });
}

export async function salesPage(f: PdvFilters, cursor: { createdAt: string; id: string } | null, limit = 20): Promise<{ rows: PdvSaleRow[]; next: { createdAt: string; id: string } | null }> {
  const rows = (await rpc<PdvSaleRow[]>("pdv_sales_page", {
    p_from: f.from ?? null, p_to: f.to ?? null, p_operator: f.operator ?? null, p_method: f.method ?? null,
    p_product: f.product ?? null, p_cursor_created: cursor?.createdAt ?? null, p_cursor_id: cursor?.id ?? null, p_limit: limit,
  })) ?? [];
  const page = rows.slice(0, limit).map((r) => ({ ...r, total: num(r.total), discount: num(r.discount), item_count: num(r.item_count) }));
  const last = page[page.length - 1];
  return { rows: page, next: rows.length > limit && last ? { createdAt: last.created_at, id: last.id } : null };
}

export interface PdvReport {
  revenue: number;
  sales_count: number;
  avg_ticket: number;
  discount_total: number;
  cancelled_count: number;
  cancelled_total: number;
  by_method: { method: string; total: number; count: number }[];
  top_products: { product_id: string; name: string; qty: number; revenue: number }[];
  by_operator: { operator_id: string; name: string; total: number; count: number }[];
  cash_movements: { type: string; amount: number; reason: string; by: string; at: string; cancelled: boolean }[];
}
export async function pdvReport(f: PdvFilters): Promise<PdvReport> {
  const r = await rpc<PdvReport>("pdv_report", {
    p_from: f.from ?? null, p_to: f.to ?? null, p_operator: f.operator ?? null, p_method: f.method ?? null, p_product: f.product ?? null,
  });
  return {
    ...r,
    revenue: num(r.revenue), sales_count: num(r.sales_count), avg_ticket: num(r.avg_ticket), discount_total: num(r.discount_total),
    cancelled_count: num(r.cancelled_count), cancelled_total: num(r.cancelled_total),
    by_method: (r.by_method ?? []).map((x) => ({ ...x, total: num(x.total), count: num(x.count) })),
    top_products: (r.top_products ?? []).map((x) => ({ ...x, qty: num(x.qty), revenue: num(x.revenue) })),
    by_operator: (r.by_operator ?? []).map((x) => ({ ...x, total: num(x.total), count: num(x.count) })),
    cash_movements: (r.cash_movements ?? []).map((x) => ({ ...x, amount: num(x.amount) })),
  };
}

export async function topProducts(limit = 8): Promise<string[]> {
  try {
    return (await rpc<string[]>("pdv_top_products", { p_limit: limit })) ?? [];
  } catch {
    return [];
  }
}

// ───────────────────────── configurações ─────────────────────────
export interface PdvSettings {
  extra_payment_methods: string[];
  operator_max_discount_pct: number;
}
export async function getPdvSettings(): Promise<PdvSettings> {
  const { data, error } = await client().from("pdv_settings").select("extra_payment_methods,operator_max_discount_pct").eq("id", 1).maybeSingle();
  if (error) throw toPdvError(error);
  const d = (data ?? {}) as Partial<PdvSettings>;
  return { extra_payment_methods: d.extra_payment_methods ?? [], operator_max_discount_pct: num(d.operator_max_discount_pct) };
}
export async function savePdvSettings(s: PdvSettings): Promise<void> {
  const { error } = await client()
    .from("pdv_settings")
    .update({ extra_payment_methods: s.extra_payment_methods, operator_max_discount_pct: s.operator_max_discount_pct, updated_at: new Date().toISOString() })
    .eq("id", 1);
  if (error) throw toPdvError(error);
}
export async function setMyPin(pin: string): Promise<void> {
  await rpc("set_my_pin", { p_pin: pin });
}

/** Venda completa para reimpressão (itens, adicionais, pagamentos). */
export async function loadSale(orderId: string): Promise<SaleResult> {
  const sb = client();
  const q = async <T,>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> => {
    let r: { data: T | null; error: { message: string } | null };
    try {
      r = await p;
    } catch (e) {
      throw toPdvError(e);
    }
    if (r.error) throw toPdvError(r.error);
    return r.data as T;
  };
  const o = await q<Record<string, unknown>>(
    sb.from("orders").select("id,order_number,created_at,status,subtotal,discount,total,change_given,operator_name,customer_name,customer_notes").eq("id", orderId).maybeSingle()
  );
  if (!o) throw new PdvError("PEDIDO_NAO_ENCONTRADO", MESSAGES.PEDIDO_NAO_ENCONTRADO);
  const [items, pays] = await Promise.all([
    q<Record<string, unknown>[]>(sb.from("order_items").select("*").eq("order_id", orderId)),
    q<Record<string, unknown>[]>(sb.from("order_payments").select("*").eq("order_id", orderId)),
  ]);
  const ids = (items ?? []).map((i) => String(i.id));
  const addons = ids.length ? await q<Record<string, unknown>[]>(sb.from("order_item_addons").select("*").in("order_item_id", ids)) : [];
  const pos = (a: Record<string, unknown>, b: Record<string, unknown>) => (Number(a.position) || 0) - (Number(b.position) || 0);
  return {
    order_id: String(o.id), order_number: String(o.order_number), created_at: String(o.created_at), status: String(o.status),
    subtotal: num(o.subtotal), discount: num(o.discount), total: num(o.total), change: num(o.change_given),
    operator_name: String(o.operator_name ?? ""), customer_name: String(o.customer_name ?? ""), notes: String(o.customer_notes ?? ""),
    items: (items ?? []).sort(pos).map((it) => fromRemoteItem(it, (addons ?? []).filter((a) => a.order_item_id === it.id).sort(pos))),
    payments: (pays ?? []).sort(pos).map((p) => ({ method: String(p.method), amount: num(p.amount), received: p.received == null ? null : num(p.received), change: num(p.change) })),
  };
}
