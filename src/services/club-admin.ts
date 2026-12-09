/**
 * club-admin.ts — Clube Avilez no ADMIN (migration 020).
 *
 * Tudo passa por funções do banco que conferem is_admin(): o painel nunca
 * escreve direto nas tabelas do Clube. Toda ação devolve {ok, error} e nunca
 * finge sucesso (mesmo padrão de motoboys-db.ts).
 */
import { supabase, isSupabaseConfigured } from "@/lib/supabase";

export type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

/* ─────────────────────────── tipos ─────────────────────────── */

export interface ClubAdminSettings {
  active: boolean;
  startedAt: string | null;
  plannedStart: string | null;
  minOrderValue: number;
  stampsPerCycle: number;
  rewardProductIds: string[];
  referralGoalDiscount: number;
  referralDiscountPct: number;
  referralGoalBurger: number;
  rewardValidityDays: number | null;
  reviewMaxPerDay: number;
}

export interface ClubOverview {
  live: boolean;
  settings: ClubAdminSettings;
  rewardProducts: { id: string; name: string }[];
  members: number;
  membersBlocked: number;
  membersMonth: number;
  membersWithStamps: number;
  stampsTotal: number;
  stampsMonth: number;
  stampsRevoked: number;
  cyclesCompleted: number;
  rewardsAvailable: number;
  rewardsRedeemed: number;
  rewardsExpired: number;
  burgersRedeemed: number;
  discountsRedeemed: number;
  discountTotal: number;
  referralsValid: number;
  referralsPending: number;
  referralsReview: number;
  referralsRefused: number;
  referrers: number;
  alerts: number;
}

export type MemberFilter = "todos" | "premio" | "quase" | "indicadores" | "bloqueados";

export interface ClubMemberRow {
  customerId: string;
  name: string;
  phone: string;
  phoneKey: string;
  code: string;
  status: "ativo" | "bloqueado";
  joinedAt: string;
  stamps: number;
  cycles: number;
  rewardsAvailable: number;
  refValid: number;
  refPending: number;
  lastActivity: string | null;
}

export interface ClubMembersPage {
  total: number;
  stampsPerCycle: number;
  rows: ClubMemberRow[];
}

export interface ClubStampItem {
  id: string;
  orderNumber: string | null;
  channel: "site" | "pdv" | "manual";
  value: number;
  status: "valido" | "estornado";
  createdAt: string;
  revokeReason: string | null;
  note: string | null;
  current: boolean;
  cycleNumber: number | null;
}

export interface ClubRewardItem {
  id: string;
  kind: "hamburguer_gratis" | "desconto_percentual";
  source: "fidelidade" | "indicacao_desconto" | "indicacao_hamburguer";
  discountPct: number | null;
  status: "disponivel" | "resgatada" | "cancelada" | "expirada";
  createdAt: string;
  expiresAt: string | null;
  redeemedAt: string | null;
  redeemedOrderNumber: string | null;
  redeemedChannel: string | null;
  chosenProductName: string | null;
  discountAmount: number | null;
  cancelReason: string | null;
}

export type ReferralStatus = "pendente" | "valida" | "recusada" | "em_analise";

export interface ClubReferralItem {
  id: string;
  name: string;
  phone: string;
  status: ReferralStatus;
  flags: string[];
  reason: string | null;
  createdAt: string;
  validatedAt: string | null;
  firstOrderNumber: string | null;
  validatedOrderNumber: string | null;
}

export interface ClubEventItem {
  kind: string;
  details: Record<string, unknown>;
  actorName: string | null;
  createdAt: string;
}

export interface ClubMemberDetail {
  customerId: string;
  name: string;
  phone: string;
  phoneKey: string;
  code: string;
  status: "ativo" | "bloqueado";
  statusReason: string | null;
  joinedAt: string;
  joinedChannel: string | null;
  ordersCount: number;
  stamps: number;
  stampsPerCycle: number;
  cycleNumber: number;
  cyclesCompleted: number;
  referralsValid: number;
  referralsPending: number;
  goalDiscount: number;
  discountPct: number;
  goalBurger: number;
  stampList: ClubStampItem[];
  cycles: { number: number; completedAt: string; status: string; rewardStatus: string | null; product: string | null; redeemedAt: string | null; redeemedOrderNumber: string | null }[];
  rewards: ClubRewardItem[];
  referrals: ClubReferralItem[];
  referredBy: { id: string; customerId: string; name: string; code: string; status: ReferralStatus } | null;
  events: ClubEventItem[];
}

export interface ClubReferralRow {
  id: string;
  status: ReferralStatus;
  flags: string[];
  reason: string | null;
  createdAt: string;
  validatedAt: string | null;
  reviewedByName: string | null;
  referrerId: string;
  referrerName: string;
  referrerPhone: string;
  referrerCode: string;
  referredId: string;
  referredName: string;
  referredPhone: string;
  firstOrderNumber: string | null;
  validatedOrderNumber: string | null;
}

/* ─────────────────────────── textos ─────────────────────────── */

const ERRORS: Record<string, string> = {
  NAO_AUTORIZADO: "Só o administrador pode fazer isso.",
  MOTIVO_OBRIGATORIO: "Informe o motivo.",
  CLUBE_SELO_INDISPONIVEL: "Esse selo já foi retirado.",
  CLUBE_PARTICIPANTE_NAO_ENCONTRADO: "Essa pessoa não está mais no Clube.",
  CLUBE_PARTICIPANTE_BLOQUEADO: "Pessoa bloqueada: desbloqueie antes de lançar selo.",
  CLUBE_RECOMPENSA_INDISPONIVEL: "Esse prêmio não pode mais ser cancelado.",
  CLUBE_INDICACAO_NAO_ENCONTRADA: "Indicação não encontrada.",
  CLUBE_INDICACAO_NAO_ESTA_EM_ANALISE: "Essa indicação não está em análise.",
  CLUBE_PRODUTO_INVALIDO: "Escolha hambúrgueres que existem no cardápio.",
  CLUBE_INICIO_JA_DEFINIDO: "A data de início já foi definida.",
  club_settings_goals: "A meta do hambúrguer precisa ser maior que a meta do desconto.",
  club_settings_pct: "O desconto precisa ser entre 1% e 100%.",
  club_settings_stamps: "Selos por cartão: entre 1 e 100.",
  club_settings_min: "Valor mínimo inválido.",
  club_settings_valid: "Validade precisa ser maior que zero (ou vazia).",
};

export function clubAdminError(raw: unknown): string {
  const m = raw && typeof raw === "object" && "message" in raw ? String((raw as { message: unknown }).message) : String(raw ?? "");
  for (const k of Object.keys(ERRORS)) if (m.includes(k)) return ERRORS[k];
  if (/failed to fetch|network/i.test(m)) return "Sem conexão com o servidor. Tente novamente.";
  if (/does not exist|schema cache|PGRST20/i.test(m))
    return "Gestão do Clube ainda não instalada no banco. Rode a migration 020_clube_admin.sql no Supabase.";
  return m || "Não foi possível concluir a operação.";
}

export const FLAG_LABEL: Record<string, string> = {
  mesmo_endereco_do_indicador: "Mesmo endereço de quem indicou",
  muitas_indicacoes_em_24h: "Muitas indicações em 24h",
  indicador_bloqueado: "Quem indicou está bloqueado",
};

export const REFERRAL_LABEL: Record<ReferralStatus, string> = {
  pendente: "Aguardando 1º pedido",
  valida: "Válida",
  em_analise: "Em análise",
  recusada: "Recusada",
};

export const EVENT_LABEL: Record<string, string> = {
  participante_criado: "Entrou no Clube",
  cadastro_pelo_site: "Se cadastrou pelo site",
  entrada_pelo_site: "Entrou no Clube pelo site",
  identificacao_site: "Entrou no Clube pelo site",
  selo_concedido: "Ganhou selo",
  selo_restaurado: "Selo devolvido",
  selo_estornado: "Selo estornado",
  selo_retirado_admin: "Selo retirado pelo admin",
  selo_manual: "Selo lançado pelo admin",
  cartao_completo: "Completou o cartão",
  cartao_desfeito: "Cartão desfeito",
  recompensa_resgatada: "Usou prêmio",
  recompensa_cancelada: "Prêmio cancelado",
  resgate_devolvido: "Prêmio devolvido (pedido cancelado)",
  hamburguer_escolhido: "Escolheu o hambúrguer",
  indicacao_registrada: "Indicou alguém",
  indicacao_validada: "Indicação validada",
  indicacao_em_analise: "Indicação em análise",
  indicacao_aprovada: "Indicação aprovada",
  indicacao_recusada: "Indicação recusada",
  indicacao_revertida: "Indicação voltou para pendente",
  indicacao_ignorada: "Indicação ignorada",
  meta_indicacao_atingida: "Bateu meta de indicação",
  meta_indicacao_desfeita: "Meta de indicação desfeita",
  participante_bloqueado: "Bloqueado",
  participante_ativo: "Desbloqueado",
  alerta_estorno_apos_resgate: "Alerta: selo estornado depois de usar o prêmio",
  alerta_meta_desfeita_apos_resgate: "Alerta: meta desfeita depois de usar o prêmio",
};

export function rewardLabel(r: Pick<ClubRewardItem, "kind" | "discountPct" | "chosenProductName">): string {
  if (r.kind === "desconto_percentual") return `${Number(r.discountPct ?? 10)}% de desconto`;
  return r.chosenProductName ? `${r.chosenProductName} grátis` : "Hambúrguer grátis";
}

export const REWARD_SOURCE_LABEL: Record<ClubRewardItem["source"], string> = {
  fidelidade: "Cartão fidelidade",
  indicacao_desconto: "Indique e ganhe",
  indicacao_hamburguer: "Indique e ganhe",
};

export const REWARD_STATUS_LABEL: Record<ClubRewardItem["status"], string> = {
  disponivel: "Disponível",
  resgatada: "Usado",
  cancelada: "Cancelado",
  expirada: "Expirado",
};

export const CHANNEL_LABEL: Record<string, string> = { site: "Site", pdv: "Balcão", manual: "Lançado à mão" };

/* ─────────────────────────── mapeamentos ─────────────────────────── */

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v: unknown): string => (v == null ? "" : String(v));
const strOrNull = (v: unknown): string | null => (v == null || v === "" ? null : String(v));
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

function toSettings(s: any): ClubAdminSettings {
  return {
    active: s?.active === true,
    startedAt: strOrNull(s?.started_at),
    plannedStart: strOrNull(s?.planned_start),
    minOrderValue: num(s?.min_order_value),
    stampsPerCycle: num(s?.stamps_per_cycle) || 10,
    rewardProductIds: arr(s?.reward_product_ids).map(String),
    referralGoalDiscount: num(s?.referral_goal_discount) || 5,
    referralDiscountPct: num(s?.referral_discount_pct) || 10,
    referralGoalBurger: num(s?.referral_goal_burger) || 10,
    rewardValidityDays: s?.reward_validity_days == null ? null : num(s.reward_validity_days),
    reviewMaxPerDay: num(s?.review_max_per_day) || 3,
  };
}

function toOverview(d: any): ClubOverview {
  return {
    live: d?.live === true,
    settings: toSettings(d?.settings),
    rewardProducts: arr(d?.reward_products).map((p) => ({ id: str(p.id), name: str(p.name) })),
    members: num(d?.members),
    membersBlocked: num(d?.members_blocked),
    membersMonth: num(d?.members_month),
    membersWithStamps: num(d?.members_with_stamps),
    stampsTotal: num(d?.stamps_total),
    stampsMonth: num(d?.stamps_month),
    stampsRevoked: num(d?.stamps_revoked),
    cyclesCompleted: num(d?.cycles_completed),
    rewardsAvailable: num(d?.rewards_available),
    rewardsRedeemed: num(d?.rewards_redeemed),
    rewardsExpired: num(d?.rewards_expired),
    burgersRedeemed: num(d?.burgers_redeemed),
    discountsRedeemed: num(d?.discounts_redeemed),
    discountTotal: num(d?.discount_total),
    referralsValid: num(d?.referrals_valid),
    referralsPending: num(d?.referrals_pending),
    referralsReview: num(d?.referrals_review),
    referralsRefused: num(d?.referrals_refused),
    referrers: num(d?.referrers),
    alerts: num(d?.alerts),
  };
}

function toRow(r: any): ClubMemberRow {
  return {
    customerId: str(r.customer_id),
    name: str(r.name) || "Sem nome",
    phone: str(r.phone),
    phoneKey: str(r.phone_key),
    code: str(r.referral_code),
    status: r.status === "bloqueado" ? "bloqueado" : "ativo",
    joinedAt: str(r.joined_at),
    stamps: num(r.stamps),
    cycles: num(r.cycles),
    rewardsAvailable: num(r.rewards_available),
    refValid: num(r.ref_valid),
    refPending: num(r.ref_pending),
    lastActivity: strOrNull(r.last_activity),
  };
}

const flagsOf = (v: unknown): string[] => arr(v).map(String);

function toDetail(d: any): ClubMemberDetail {
  return {
    customerId: str(d.customer_id),
    name: str(d.name) || "Sem nome",
    phone: str(d.phone),
    phoneKey: str(d.phone_key),
    code: str(d.referral_code),
    status: d.status === "bloqueado" ? "bloqueado" : "ativo",
    statusReason: strOrNull(d.status_reason),
    joinedAt: str(d.joined_at),
    joinedChannel: strOrNull(d.joined_channel),
    ordersCount: num(d.orders_count),
    stamps: num(d.stamps),
    stampsPerCycle: num(d.stamps_per_cycle) || 10,
    cycleNumber: num(d.cycle_number) || 1,
    cyclesCompleted: num(d.cycles_completed),
    referralsValid: num(d.referrals_valid),
    referralsPending: num(d.referrals_pending),
    goalDiscount: num(d.goal_discount) || 5,
    discountPct: num(d.discount_pct) || 10,
    goalBurger: num(d.goal_burger) || 10,
    stampList: arr(d.stamp_list).map((s) => ({
      id: str(s.id), orderNumber: strOrNull(s.order_number), channel: s.channel, value: num(s.value),
      status: s.status === "estornado" ? "estornado" : "valido", createdAt: str(s.created_at),
      revokeReason: strOrNull(s.revoke_reason), note: strOrNull(s.note), current: s.current === true,
      cycleNumber: s.cycle_number == null ? null : num(s.cycle_number),
    })),
    cycles: arr(d.cycles).map((c) => ({
      number: num(c.number), completedAt: str(c.completed_at), status: str(c.status),
      rewardStatus: strOrNull(c.reward_status), product: strOrNull(c.product),
      redeemedAt: strOrNull(c.redeemed_at), redeemedOrderNumber: strOrNull(c.redeemed_order_number),
    })),
    rewards: arr(d.rewards).map((r) => ({
      id: str(r.id), kind: r.kind, source: r.source, discountPct: r.discount_pct == null ? null : num(r.discount_pct),
      status: r.status, createdAt: str(r.created_at), expiresAt: strOrNull(r.expires_at), redeemedAt: strOrNull(r.redeemed_at),
      redeemedOrderNumber: strOrNull(r.redeemed_order_number), redeemedChannel: strOrNull(r.redeemed_channel),
      chosenProductName: strOrNull(r.chosen_product_name), discountAmount: r.discount_amount == null ? null : num(r.discount_amount),
      cancelReason: strOrNull(r.cancel_reason),
    })),
    referrals: arr(d.referrals).map((r) => ({
      id: str(r.id), name: str(r.name) || "Sem nome", phone: str(r.phone), status: r.status, flags: flagsOf(r.flags),
      reason: strOrNull(r.reason), createdAt: str(r.created_at), validatedAt: strOrNull(r.validated_at),
      firstOrderNumber: strOrNull(r.first_order_number), validatedOrderNumber: strOrNull(r.validated_order_number),
    })),
    referredBy: d.referred_by
      ? { id: str(d.referred_by.id), customerId: str(d.referred_by.customer_id), name: str(d.referred_by.name),
          code: str(d.referred_by.code), status: d.referred_by.status }
      : null,
    events: arr(d.events).map((e) => ({
      kind: str(e.kind), details: e.details && typeof e.details === "object" ? e.details : {},
      actorName: strOrNull(e.actor_name), createdAt: str(e.created_at),
    })),
  };
}

function toReferralRow(r: any): ClubReferralRow {
  return {
    id: str(r.id), status: r.status, flags: flagsOf(r.flags), reason: strOrNull(r.reason),
    createdAt: str(r.created_at), validatedAt: strOrNull(r.validated_at), reviewedByName: strOrNull(r.reviewed_by_name),
    referrerId: str(r.referrer_id), referrerName: str(r.referrer_name) || "Sem nome", referrerPhone: str(r.referrer_phone),
    referrerCode: str(r.referrer_code), referredId: str(r.referred_id), referredName: str(r.referred_name) || "Sem nome",
    referredPhone: str(r.referred_phone), firstOrderNumber: strOrNull(r.first_order_number),
    validatedOrderNumber: strOrNull(r.validated_order_number),
  };
}

/* ─────────────────────────── chamadas ─────────────────────────── */

async function call<T>(fn: string, args: Record<string, unknown>, map: (d: any) => T): Promise<Result<T>> {
  if (!isSupabaseConfigured || !supabase) return { ok: false, error: "O Clube precisa do banco (Supabase) conectado." };
  try {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) return { ok: false, error: clubAdminError(error) };
    return { ok: true, data: map(data) };
  } catch (e) {
    return { ok: false, error: clubAdminError(e) };
  }
}

const none = () => undefined;

export const fetchClubOverview = () => call("club_admin_overview", {}, toOverview);

export const fetchClubMembers = (search: string, filter: MemberFilter, limit = 50, offset = 0) =>
  call("club_admin_members", { p_search: search.trim() || null, p_filter: filter, p_limit: limit, p_offset: offset }, (d): ClubMembersPage => ({
    total: num(d?.total),
    stampsPerCycle: num(d?.stamps_per_cycle) || 10,
    rows: arr(d?.rows).map(toRow),
  }));

export const fetchClubMember = (customerId: string) => call("club_admin_member", { p_customer: customerId }, toDetail);

export const fetchClubReferrals = (status: ReferralStatus | "todas", limit = 100, offset = 0) =>
  call("club_admin_referrals", { p_status: status, p_limit: limit, p_offset: offset }, (d) => ({
    total: num(d?.total),
    rows: arr(d?.rows).map(toReferralRow),
  }));

export const removeClubStamp = (stampId: string, reason: string) =>
  call("club_admin_remove_stamp", { p_stamp_id: stampId, p_reason: reason }, none);

export const addClubStamp = (customerId: string, reason: string) =>
  call("club_admin_add_stamp", { p_customer: customerId, p_reason: reason }, none);

export const deleteClubMember = (customerId: string, reason: string) =>
  call("club_admin_delete_member", { p_customer: customerId, p_reason: reason }, none);

export const setClubMemberStatus = (customerId: string, status: "ativo" | "bloqueado", reason: string | null) =>
  call("club_set_member_status", { p_customer: customerId, p_status: status, p_reason: reason }, none);

export const cancelClubReward = (rewardId: string, reason: string) =>
  call("club_cancel_reward", { p_id: rewardId, p_reason: reason }, none);

export const reviewClubReferral = (referralId: string, approve: boolean, reason: string | null) =>
  call("club_review_referral", { p_id: referralId, p_approve: approve, p_reason: reason }, none);

export const activateClub = () => call("club_activate", {}, none);
export const pauseClub = () => call("club_deactivate", {}, none);

export const updateClubSettings = (patch: Record<string, unknown>) => call("club_update_settings", { p: patch }, toSettings);
