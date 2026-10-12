/**
 * motoboys.ts — tipos e funções PURAS do módulo de motoboys (sem rede).
 *
 * Os cálculos financeiros do fechamento NÃO ficam aqui: eles são feitos num
 * único lugar, no banco (motoboy_compute_lines), e servem tanto para a prévia
 * quanto para o fechamento salvo — assim a tela nunca diverge do que foi gravado.
 */
import { formatCurrency } from "@/utils/format";
import { siteConfig } from "@/services/site-config";

/* ───────────────────────────── tipos ───────────────────────────── */

export interface Motoboy {
  id: string;
  name: string;
  /** Só dígitos, DDD + número (10 ou 11 dígitos). */
  whatsapp: string;
  dailyRate: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MotoboyShift {
  id: string;
  motoboyId: string;
  businessDate: string; // YYYY-MM-DD
  motoboyName: string;
  dailyRate: number;
  startedAt: string;
  endedAt: string | null;
}

export interface DayDelivery {
  id: string;
  orderId: string;
  orderNumber: string;
  assignedAt: string;
  fee: number;
  /** Marcada pelo admin como contabilizada (true) ou "Não contabilizada" (false). */
  counted: boolean;
  /** Status atual do pedido (cancelado não entra no total). */
  orderStatus: string;
  /** Entra no total? (contabilizada E pedido não cancelado). Vem do banco. */
  effective: boolean;
  uncountedReason: string | null;
  customerName: string;
  customerPhone: string;
  street: string;
  number: string;
  complement: string;
  reference: string;
  addressSnapshot: string;
  zone: string;
  orderTotal: number;
  paymentMethod: string;
  changeFor: number | null;
}

export interface DayLine {
  motoboyId: string | null;
  name: string;
  whatsapp: string;
  shifts: { id: string; startedAt: string; endedAt: string | null }[];
  dailyRate: number;
  deliveries: DayDelivery[];
  deliveriesCount: number;
  feesTotal: number;
  total: number;
}

export interface DaySummary {
  date: string;
  closed: boolean;
  lines: DayLine[];
  deliveriesCount: number;
  feesTotal: number;
  dailyTotal: number;
  total: number;
  closedAt: string | null;
  hasOpenShift: boolean;
  reopenCount: number;
}

export interface DayOverview {
  date: string;
  closed: boolean;
  total: number;
  feesTotal: number;
  deliveriesCount: number;
  reopenCount: number;
  hasOpenShift: boolean;
  motoboys: string[];
}

/* ─────────────────────────── WhatsApp ─────────────────────────── */

/** Normaliza para só dígitos (DDD + número). Remove +55/55 do começo. */
export function normalizeWhatsapp(raw: string): string {
  let d = String(raw ?? "").replace(/\D/g, "");
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.startsWith("0")) d = d.replace(/^0+/, ""); // ex.: 021...
  return d;
}

/** Mesma regra do banco: DDD (2) + 8 dígitos, ou DDD + 9 + 8 dígitos. */
export function isValidWhatsapp(digits: string): boolean {
  return /^[1-9][0-9]9?[0-9]{8}$/.test(digits);
}

/** (21) 99999-1111 / (21) 9999-1111 */
export function formatWhatsapp(digits: string): string {
  const d = String(digits ?? "").replace(/\D/g, "");
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}

/** Link oficial wa.me com a mensagem codificada só na URL. */
export function whatsappLink(digits: string, text: string): string {
  return `https://wa.me/55${normalizeWhatsapp(digits)}?text=${encodeURIComponent(text)}`;
}

/* ─────────────────────────── validação ─────────────────────────── */

export interface MotoboyForm {
  name: string;
  whatsapp: string;
  /** Texto do campo (BR, ex.: "40,00"). */
  dailyRate: string;
  active: boolean;
}

export interface MotoboyInput {
  name: string;
  whatsapp: string;
  dailyRate: number;
  active: boolean;
}

/**
 * Valida o formulário. Devolve o objeto pronto para salvar ou a lista de erros.
 * `others` = motoboys já cadastrados (exceto o que está sendo editado), para
 * barrar duplicidade acidental de nome ou WhatsApp.
 */
export function validateMotoboy(
  f: MotoboyForm,
  others: Pick<Motoboy, "name" | "whatsapp">[],
): { ok: true; value: MotoboyInput } | { ok: false; errors: Partial<Record<keyof MotoboyForm, string>> } {
  const errors: Partial<Record<keyof MotoboyForm, string>> = {};
  const name = f.name.replace(/\s+/g, " ").trim();
  const wa = normalizeWhatsapp(f.whatsapp);
  const rateText = String(f.dailyRate ?? "").trim();

  if (!name) errors.name = "Informe o nome.";
  else if (name.length > 60) errors.name = "Nome muito longo.";
  else if (others.some((o) => o.name.trim().toLowerCase() === name.toLowerCase()))
    errors.name = "Já existe um motoboy com esse nome. Use também o sobrenome.";

  if (!wa) errors.whatsapp = "Informe o WhatsApp.";
  else if (!isValidWhatsapp(wa)) errors.whatsapp = "WhatsApp inválido. Use DDD + número, ex.: (21) 99999-1111.";
  else if (others.some((o) => o.whatsapp === wa)) errors.whatsapp = "Esse WhatsApp já está cadastrado em outro motoboy.";

  let rate = NaN;
  if (!rateText) errors.dailyRate = "Informe o valor da diária.";
  else if (/-/.test(rateText)) errors.dailyRate = "A diária não pode ser negativa.";
  else {
    rate = parseMoneyBR(rateText);
    if (!Number.isFinite(rate)) errors.dailyRate = "Valor inválido.";
    else if (rate < 0) errors.dailyRate = "A diária não pode ser negativa.";
    else if (rate > 99999) errors.dailyRate = "Valor muito alto.";
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name, whatsapp: wa, dailyRate: round2(rate), active: f.active } };
}

/** "1.234,50" | "40" | "40,5" | "40.50" → número (NaN se inválido). */
export function parseMoneyBR(text: string): number {
  const s = String(text ?? "").trim().replace(/^R\$\s*/i, "");
  if (!s) return NaN;
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(s)) return NaN;
  const normalized = s.includes(",")
    ? s.replace(/\./g, "").replace(",", ".")          // 1.234,50 → 1234.50
    : /^\d{1,3}(\.\d{3})+$/.test(s)
      ? s.replace(/\./g, "")                          // 1.234 → 1234
      : s;                                            // 40.50 → 40.50
  const n = Number(normalized);
  return Number.isFinite(n) ? n : NaN;
}

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/* ─────────────────────── datas (dia operacional) ─────────────────────── */

const TZ = "America/Sao_Paulo";
/** Mesma virada do banco (motoboy_business_date): 05:00 de Brasília. */
const CUTOFF_HOURS = 5;

function ymdInTz(d: Date): string {
  // en-CA formata como YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Dia operacional de um instante (padrão: agora). */
export function businessDate(at: Date = new Date()): string {
  return ymdInTz(new Date(at.getTime() - CUTOFF_HOURS * 3600_000));
}

/** Soma dias a uma data YYYY-MM-DD (aritmética em UTC, sem fuso). */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** Segunda-feira da semana da data. */
export function weekStart(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=dom
  return addDays(ymd, -((dow + 6) % 7));
}

export function monthStart(ymd: string): string {
  return ymd.slice(0, 8) + "01";
}

/** "2026-10-06" → "06/10/2026" */
export function formatDateBR(ymd: string): string {
  const [y, m, d] = String(ymd ?? "").split("-");
  return y && m && d ? `${d}/${m}/${y}` : String(ymd ?? "");
}

/** "2026-10-06" → "ter, 06/10" */
export function formatDateShort(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("pt-BR", { weekday: "short", timeZone: "UTC" });
  return `${wd.replace(".", "")}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}

/** Hora HH:MM em Brasília. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: TZ });
}

/** "18:00 às 21:00" ou "18:00 às (em andamento)" */
export function formatShiftRange(s: { startedAt: string; endedAt: string | null }): string {
  return `${formatTime(s.startedAt)} às ${s.endedAt ? formatTime(s.endedAt) : "(em andamento)"}`;
}

/* ─────────────────────── mensagem p/ o motoboy ─────────────────────── */

/** Emojis por code point (fonte ASCII), mesmo padrão de services/orders.ts. */
const EMOJI = {
  moto: "\u{1F6F5}", // 🛵
  pin: "\u{1F4CD}",  // 📍
};

export interface MotoboyOrderData {
  orderNumber: string;
  customerName: string;
  customerPhone?: string;
  street: string;
  number: string;
  complement?: string;
  reference?: string;
  neighborhood: string;
  fee: number;
  total: number;
  paymentMethod?: string;
  changeFor?: number | null;
}

/** Mensagem do pedido para o WhatsApp do motoboy (dados reais do pedido). */
export function buildMotoboyMessage(o: MotoboyOrderData): string {
  const num = String(o.orderNumber || "").replace(/^#/, "");
  const rua = [o.street, o.number].map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
  const comp = o.complement?.trim() ? ` — ${o.complement.trim()}` : "";
  const city = siteConfig.location.city;
  const full = [rua + comp, o.neighborhood, city].filter((x) => x && x.trim()).join(", ");
  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    [rua, o.neighborhood, city].filter(Boolean).join(", "),
  )}`;
  const pay =
    o.paymentMethod === "Dinheiro" && o.changeFor
      ? `Dinheiro (troco para ${formatCurrency(Number(o.changeFor))})`
      : o.paymentMethod || "";

  const lines = [
    `${EMOJI.moto} *NOVO PEDIDO — AVILEZ BURGUER*`,
    "",
    `Pedido #${num}`,
    "",
    `Cliente: ${o.customerName || "—"}`,
    ...(o.customerPhone ? [`Telefone: ${o.customerPhone}`] : []),
    `Endereço: ${rua || "—"}${comp}`,
    `Bairro: ${o.neighborhood || "—"}`,
    ...(o.reference?.trim() ? [`Referência: ${o.reference.trim()}`] : []),
    "",
    `Taxa de entrega: ${formatCurrency(o.fee)}`,
    `Total do pedido: ${formatCurrency(o.total)}`,
    ...(pay ? [`Pagamento: ${pay}`] : []),
    "",
    `${EMOJI.pin} Endereço completo:`,
    full,
    mapsUrl,
  ];
  return lines.join("\n");
}

/** Converte uma entrega do resumo do dia em dados para a mensagem. */
export function deliveryToMessageData(d: DayDelivery): MotoboyOrderData {
  // fallback para pedidos sem endereço estruturado: address_snapshot = "Rua, Nº"
  const snap = d.addressSnapshot || "";
  const idx = snap.lastIndexOf(",");
  return {
    orderNumber: d.orderNumber,
    customerName: d.customerName,
    customerPhone: d.customerPhone,
    street: d.street || (idx >= 0 ? snap.slice(0, idx).trim() : snap.trim()),
    number: d.number || (idx >= 0 ? snap.slice(idx + 1).trim() : ""),
    complement: d.complement,
    reference: d.reference,
    neighborhood: d.zone,
    fee: d.fee,
    total: d.orderTotal,
    paymentMethod: d.paymentMethod,
    changeFor: d.changeFor,
  };
}

/* ─────────────────────── destino das entregas ─────────────────────── */

/** "Rua X, 123 — casa 2" (cai no address_snapshot se faltar o estruturado). */
export function deliveryAddress(d: DayDelivery): string {
  const m = deliveryToMessageData(d);
  const rua = [m.street, m.number].map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
  return rua + (d.complement?.trim() ? ` — ${d.complement.trim()}` : "");
}

export interface ZoneCount {
  zone: string;
  count: number;
  fees: number;
}

/**
 * Para onde foram as entregas: agrupa por bairro, só as que ENTRAM no
 * fechamento (contabilizadas e não canceladas). Mais entregas primeiro.
 */
export function groupByZone(deliveries: DayDelivery[]): ZoneCount[] {
  const map = new Map<string, ZoneCount>();
  for (const d of deliveries) {
    if (!d.effective) continue;
    const zone = d.zone?.trim() || "Sem bairro";
    const cur = map.get(zone) ?? { zone, count: 0, fees: 0 };
    cur.count += 1;
    cur.fees = round2(cur.fees + d.fee);
    map.set(zone, cur);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.fees - a.fees || a.zone.localeCompare(b.zone, "pt-BR"));
}

/* ─────────────────────────── erros ─────────────────────────── */

const ERRORS: Record<string, string> = {
  NAO_AUTORIZADO: "Sem permissão. Entre novamente como administrador.",
  MOTOBOY_NAO_ENCONTRADO: "Motoboy não encontrado.",
  MOTOBOY_INATIVO: "Esse motoboy está desativado. Reative-o no cadastro para colocar de plantão.",
  MOTOBOY_EM_PLANTAO: "Esse motoboy está de plantão agora. Encerre o plantão antes de desativar.",
  PLANTAO_JA_ABERTO: "Já existe um motoboy de plantão. Encerre ou troque o plantão atual.",
  PLANTAO_NAO_ABERTO: "Esse plantão já foi encerrado. Atualize a tela.",
  MESMO_MOTOBOY: "Esse motoboy já está de plantão.",
  DIA_FECHADO: "O dia já foi fechado. Reabra o fechamento para fazer alterações.",
  DIA_JA_FECHADO: "Esse dia já está fechado.",
  DIA_NAO_FECHADO: "Esse dia não está fechado.",
  PLANTAO_EM_ABERTO: "Ainda há um plantão em andamento nesse dia. Encerre o plantão antes de fechar o dia.",
  SEM_PLANTOES: "Não houve plantão nesse dia — nada para fechar.",
  MOTIVO_OBRIGATORIO: "Informe o motivo da reabertura.",
  ENTREGA_NAO_ENCONTRADA: "Entrega não encontrada. Atualize a tela.",
  PERIODO_INVALIDO: "Período inválido.",
  PERIODO_MUITO_LONGO: "Período muito longo (máx. ~1 ano).",
  uq_motoboys_whatsapp: "Esse WhatsApp já está cadastrado em outro motoboy.",
  uq_motoboys_name: "Já existe um motoboy com esse nome.",
  motoboys_whatsapp_chk: "WhatsApp inválido.",
  motoboys_daily_chk: "A diária não pode ser negativa.",
  motoboys_name_chk: "Informe o nome.",
};

/** Traduz a mensagem de erro do banco para algo legível. */
export function friendlyError(msg: string | undefined | null): string {
  const m = String(msg ?? "");
  for (const key of Object.keys(ERRORS)) if (m.includes(key)) return ERRORS[key];
  if (/failed to fetch|network/i.test(m)) return "Sem conexão com o servidor. Tente novamente.";
  if (/does not exist|schema cache|PGRST20/i.test(m))
    return "Módulo de motoboys ainda não instalado no banco. Rode a migration 015_motoboys.sql no Supabase.";
  return m || "Não foi possível concluir a operação.";
}
