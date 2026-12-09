/**
 * club.ts — Clube Avilez no SITE (tipos, armazenamento local e textos).
 *
 * Nada de regra de negócio aqui: selos, indicações e recompensas são
 * calculados SÓ no banco (migration 019). O navegador guarda apenas:
 *   • o token secreto do "Meu Clube" (identifica o cliente neste aparelho);
 *   • o código de quem indicou (?ref=AVZ1234), até o primeiro pedido;
 *   • a recompensa escolhida para o próximo pedido;
 *   • quantos selos o cliente já viu (para animar só os novos).
 */
import { formatCurrency } from "@/utils/format";

/* ───────────────────────────── tipos ───────────────────────────── */

export interface ClubProgramInfo {
  active: boolean;
  minOrderValue: number;
  stampsPerCycle: number;
  goalDiscount: number;
  discountPct: number;
  goalBurger: number;
  rewardProducts: { id: string; name: string }[];
}

export type RewardStatus = "disponivel" | "resgatada" | "cancelada" | "expirada";

export interface ClubReward {
  id: string;
  kind: "hamburguer_gratis" | "desconto_percentual";
  source: "fidelidade" | "indicacao_desconto" | "indicacao_hamburguer";
  discountPct: number | null;
  status: RewardStatus;
  createdAt: string;
  expiresAt: string | null;
  redeemedAt: string | null;
  redeemedOrderNumber: string | null;
  redeemedChannel: string | null;
  chosenProductId: string | null;
  chosenProductName: string | null;
}

export interface ClubCycle {
  number: number;
  completedAt: string;
  stamps: number;
  rewardStatus: RewardStatus | null;
  product: string | null;
  redeemedAt: string | null;
}

export interface ClubPortal {
  firstName: string;
  status: "ativo" | "bloqueado";
  referralCode: string;
  stamps: number;
  stampsPerCycle: number;
  cycleNumber: number;
  cyclesCompleted: number;
  referralsValid: number;
  referralsPending: number;
  goalDiscount: number;
  discountPct: number;
  goalBurger: number;
  rewards: ClubReward[];
  rewardProducts: { id: string; name: string }[];
  cycles: ClubCycle[];
  referrals: { name: string; status: "pendente" | "valida" | "recusada" | "em_analise"; createdAt: string }[];
}

/** Recompensa escolhida para usar no próximo pedido do site. */
export interface PendingReward {
  rewardId: string;
  kind: ClubReward["kind"];
  productId: string | null;
  label: string;
}

/* ─────────────────────── armazenamento local ─────────────────────── */

const K_TOKEN = "avilez_club_token";
const K_REF = "avilez_club_ref";
const K_PENDING = "avilez_club_reward";
const K_SEEN = "avilez_club_seen_stamps";
const REF_TTL_DAYS = 30;

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* navegador sem storage: segue sem lembrar */ }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Listener = () => void;
const listeners = new Set<Listener>();
function emit() { listeners.forEach((l) => l()); }
export function subscribeClubLocal(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function getClubToken(): string | null {
  const t = read(K_TOKEN);
  return t && UUID.test(t) ? t : null;
}
export function setClubToken(token: string | null): void {
  write(K_TOKEN, token && UUID.test(token) ? token : null);
  if (!token) write(K_PENDING, null);
  emit();
}

/** Código de indicação válido no formato AVZ + números. */
export function normalizeRefCode(code: string | null | undefined): string | null {
  const c = String(code ?? "").trim().toUpperCase().replace(/\s/g, "");
  return /^AVZ\d{4,6}$/.test(c) ? c : null;
}

/** Guarda o ?ref= da URL (por 30 dias) e limpa o parâmetro do endereço. */
export function captureRefFromUrl(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    const code = normalizeRefCode(url.searchParams.get("ref"));
    if (!url.searchParams.has("ref")) return;
    if (code) write(K_REF, JSON.stringify({ code, at: Date.now() }));
    url.searchParams.delete("ref");
    window.history.replaceState(null, "", url.pathname + (url.search ? url.search : "") + url.hash);
  } catch { /* ignore */ }
}

export function getStoredRef(): string | null {
  try {
    const raw = read(K_REF);
    if (!raw) return null;
    const v = JSON.parse(raw) as { code?: string; at?: number };
    if (!v.code || !v.at || Date.now() - v.at > REF_TTL_DAYS * 86400000) { write(K_REF, null); return null; }
    return normalizeRefCode(v.code);
  } catch { return null; }
}
export function clearStoredRef(): void { write(K_REF, null); }

export function getPendingReward(): PendingReward | null {
  try {
    const raw = read(K_PENDING);
    if (!raw) return null;
    const v = JSON.parse(raw) as PendingReward;
    return v && typeof v.rewardId === "string" && UUID.test(v.rewardId) ? v : null;
  } catch { return null; }
}
export function setPendingReward(p: PendingReward | null): void {
  write(K_PENDING, p ? JSON.stringify(p) : null);
  emit();
}

export function getSeenStamps(): number {
  const n = Number(read(K_SEEN));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
export function setSeenStamps(n: number): void { write(K_SEEN, String(Math.max(0, Math.floor(n)))); }

/* ─────────────────────────── links e textos ─────────────────────────── */

const SITE_URL = "https://avilezburguer.com.br";

export function siteOrigin(): string {
  try {
    const o = window.location.origin;
    return /localhost|127\.0\.0\.1/.test(o) ? SITE_URL : o;
  } catch { return SITE_URL; }
}

/** Link exclusivo de indicação: avilezburguer.com.br/?ref=AVZ4821 */
export function referralLink(code: string): string {
  return `${siteOrigin()}/?ref=${encodeURIComponent(code)}`;
}

export function referralShareText(code: string): string {
  return `Bora de Avilez Burguer? \u{1F354} Faz seu primeiro pedido pelo meu link: ${referralLink(code)}`;
}

export function whatsappShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function rewardTitle(r: Pick<ClubReward, "kind" | "discountPct" | "chosenProductName">): string {
  if (r.kind === "desconto_percentual") return `${Number(r.discountPct ?? 0).toLocaleString("pt-BR")}% de desconto`;
  return r.chosenProductName ? `${r.chosenProductName} grátis` : "Hambúrguer grátis";
}

export function rewardOrigin(r: Pick<ClubReward, "source">): string {
  if (r.source === "fidelidade") return "Cartão fidelidade";
  if (r.source === "indicacao_desconto") return "Indique e Ganhe";
  return "Indique e Ganhe";
}

/** "A", "A ou B", "A, B ou C" */
export function orList(names: string[]): string {
  const n = names.filter(Boolean);
  if (n.length <= 1) return n[0] ?? "";
  return `${n.slice(0, -1).join(", ")} ou ${n[n.length - 1]}`;
}

export function money(n: number): string {
  return formatCurrency(Number(n) || 0);
}

/** Copia texto (com fallback para navegadores antigos). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* tenta o fallback */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

/* ─────────────────────────── erros ─────────────────────────── */

const ERRORS: Record<string, string> = {
  CLUBE_TELEFONE_INVALIDO: "WhatsApp inválido. Use DDD + número.",
  CLUBE_DADOS_NAO_CONFEREM: "Não encontramos um pedido concluído com esses dados. Confira o número do pedido e o valor total.",
  CLUBE_NOME_NAO_CONFERE: "Esse WhatsApp já está cadastrado com outro nome. Use o mesmo nome que você coloca nos pedidos.",
  CLUBE_NOME_INVALIDO: "Informe seu nome.",
  CLUBE_INATIVO: "O Clube Avilez está pausado no momento.",
  CLUBE_MUITAS_TENTATIVAS: "Muitas tentativas. Aguarde um pouco e tente de novo.",
  CLUBE_TOKEN_INVALIDO: "Seu acesso ao Clube expirou neste aparelho. Entre novamente.",
  CLUBE_RECOMPENSA_INDISPONIVEL: "Essa recompensa não está mais disponível.",
  CLUBE_RECOMPENSA_EXPIRADA: "Essa recompensa expirou.",
  CLUBE_RECOMPENSA_NAO_ENCONTRADA: "Essa recompensa é de outro número de WhatsApp. Use o mesmo número do seu Clube.",
  CLUBE_PRODUTO_INVALIDO: "Escolha uma das opções do prêmio.",
  CLUBE_PRODUTO_FORA_DO_PEDIDO: "Adicione o hambúrguer da recompensa ao pedido para usá-la.",
  CLUBE_NAO_ACUMULA_DESCONTO: "A recompensa do Clube não acumula com cupom.",
  CLUBE_CLIENTE_NAO_PARTICIPA: "Esse WhatsApp ainda não participa do Clube.",
  CLUBE_PARTICIPANTE_BLOQUEADO: "Seu Clube está em revisão. Fale com a Avilez pelo WhatsApp.",
};

export function clubErrorMessage(raw: unknown): string {
  const m = String((raw as { message?: string })?.message ?? raw ?? "");
  for (const k of Object.keys(ERRORS)) if (m.includes(k)) return ERRORS[k];
  if (/failed to fetch|network/i.test(m)) return "Sem conexão. Tente de novo.";
  return "Não foi possível carregar o Clube agora. Tente de novo.";
}

export function isClubError(raw: unknown): boolean {
  return /CLUBE_/.test(String((raw as { message?: string })?.message ?? raw ?? ""));
}
