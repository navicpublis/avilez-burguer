/**
 * club-db.ts — chamadas do SITE ao banco para o Clube Avilez.
 * Só funções públicas e seguras (migration 019): nenhuma tabela é lida direto.
 */
import { supabase, clientUsesBackend } from "@/lib/supabase";
import type { ClubPortal, ClubProgramInfo, ClubReward, ClubCycle } from "./club";

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

async function rpc<T = any>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!clientUsesBackend || !supabase) throw new Error("CLUBE_SEM_BANCO");
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message || "erro");
  return data as T;
}

export async function fetchClubInfo(): Promise<ClubProgramInfo | null> {
  if (!clientUsesBackend || !supabase) return null;
  try {
    const d = await rpc("club_public_info");
    if (!d) return null;
    return {
      active: d.active === true,
      minOrderValue: num(d.min_order_value),
      stampsPerCycle: num(d.stamps_per_cycle) || 10,
      goalDiscount: num(d.goal_discount) || 5,
      discountPct: num(d.discount_pct) || 10,
      goalBurger: num(d.goal_burger) || 10,
      rewardProducts: Array.isArray(d.reward_products) ? d.reward_products.map((p: any) => ({ id: String(p.id), name: String(p.name) })) : [],
    };
  } catch {
    return null; // migration ainda não aplicada / sem rede: o Clube simplesmente não aparece
  }
}

function toReward(r: any): ClubReward {
  return {
    id: String(r.id),
    kind: r.kind,
    source: r.source,
    discountPct: r.discount_pct != null ? num(r.discount_pct) : null,
    status: r.status,
    createdAt: r.created_at,
    expiresAt: r.expires_at ?? null,
    redeemedAt: r.redeemed_at ?? null,
    redeemedOrderNumber: r.redeemed_order_number ?? null,
    redeemedChannel: r.redeemed_channel ?? null,
    chosenProductId: r.chosen_product_id ?? null,
    chosenProductName: r.chosen_product_name ?? null,
  };
}

export async function fetchClubPortal(token: string): Promise<ClubPortal> {
  const d = await rpc("club_portal", { p_token: token });
  return {
    firstName: String(d.first_name ?? ""),
    status: d.status === "bloqueado" ? "bloqueado" : "ativo",
    referralCode: String(d.referral_code ?? ""),
    stamps: num(d.stamps),
    stampsPerCycle: num(d.stamps_per_cycle) || 10,
    cycleNumber: num(d.cycle_number) || 1,
    cyclesCompleted: num(d.cycles_completed),
    referralsValid: num(d.referrals_valid),
    referralsPending: num(d.referrals_pending),
    goalDiscount: num(d.goal_discount) || 5,
    discountPct: num(d.discount_pct) || 10,
    goalBurger: num(d.goal_burger) || 10,
    rewards: Array.isArray(d.rewards) ? d.rewards.map(toReward) : [],
    rewardProducts: Array.isArray(d.reward_products) ? d.reward_products.map((p: any) => ({ id: String(p.id), name: String(p.name) })) : [],
    cycles: Array.isArray(d.cycles) ? d.cycles.map((c: any): ClubCycle => ({
      number: num(c.number), completedAt: c.completed_at, stamps: num(c.stamps),
      rewardStatus: c.reward_status ?? null, product: c.product ?? null, redeemedAt: c.redeemed_at ?? null,
    })) : [],
    referrals: Array.isArray(d.referrals) ? d.referrals.map((r: any) => ({ name: String(r.name ?? ""), status: r.status, createdAt: r.created_at })) : [],
  };
}

export type ClubEnterResult =
  | { ok: true; token: string; code: string; firstName: string }
  | { ok: false; error: string };

/** Entrar no Clube com NOME + WHATSAPP (os mesmos dos pedidos). O banco confere o nome. */
export async function enterClub(name: string, phone: string): Promise<ClubEnterResult> {
  const d = await rpc("club_enter", { p_name: name, p_phone: phone });
  if (d?.ok && d.portal_token) {
    return { ok: true, token: String(d.portal_token), code: String(d.referral_code ?? ""), firstName: String(d.first_name ?? "") };
  }
  return { ok: false, error: String(d?.error ?? "CLUBE_NOME_NAO_CONFERE") };
}

export async function chooseClubReward(token: string, rewardId: string, productId: string): Promise<void> {
  await rpc("club_choose_reward", { p_token: token, p_reward_id: rewardId, p_product_id: productId });
}

export interface ClubOrderInfo {
  found: boolean;
  concluded: boolean;
  eligibleTime: boolean;
  orderValue: number;
  minOrderValue: number;
  stamp: "valido" | "estornado" | null;
  portalToken: string | null;
  stamps: number;
  stampsPerCycle: number;
  rewardsAvailable: number;
}

/** Situação do Clube a partir do link de acompanhamento do pedido. */
export async function fetchClubOrderInfo(publicToken: string): Promise<ClubOrderInfo | null> {
  if (!clientUsesBackend || !supabase) return null;
  try {
    const d = await rpc("club_order_info", { p_public_token: publicToken });
    if (!d?.found) return null;
    return {
      found: true,
      concluded: d.concluded === true,
      eligibleTime: d.eligible_time === true,
      orderValue: num(d.order_value),
      minOrderValue: num(d.min_order_value),
      stamp: d.stamp ?? null,
      portalToken: d.portal_token ? String(d.portal_token) : null,
      stamps: num(d.stamps),
      stampsPerCycle: num(d.stamps_per_cycle) || 10,
      rewardsAvailable: num(d.rewards_available),
    };
  } catch {
    return null;
  }
}
