/**
 * motoboys-db.ts — acesso a dados do módulo de motoboys (ADMIN-ONLY).
 *
 * Todas as tabelas motoboy* têm RLS restrita a is_admin(). Cadastro é escrito
 * direto na tabela `motoboys`; plantão, entregas e fechamento só mudam pelas
 * funções do banco (RPC), que validam as regras e exigem admin.
 *
 * Padrão do projeto (igual pricing-db.ts): toda escrita devolve {ok, error} e
 * NUNCA finge sucesso. Leituras devolvem {data, error}.
 */
import { supabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  friendlyError,
  type Motoboy,
  type MotoboyInput,
  type MotoboyShift,
  type DaySummary,
  type DayLine,
  type DayDelivery,
  type DayOverview,
} from "@/services/motoboys";

export type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const NOT_CONFIGURED = "Banco de dados não configurado — o módulo de motoboys precisa do Supabase.";

function client() {
  return isSupabaseConfigured && supabase ? supabase : null;
}

function fail<T>(e: unknown): Result<T> {
  const msg = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e ?? "");
  return { ok: false, error: friendlyError(msg) };
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/* ─────────────────────────── mapeamentos ─────────────────────────── */

function rowToMotoboy(r: any): Motoboy {
  return {
    id: r.id,
    name: r.name ?? "",
    whatsapp: r.whatsapp ?? "",
    dailyRate: num(r.daily_rate),
    active: r.active !== false,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToShift(r: any): MotoboyShift {
  return {
    id: r.id,
    motoboyId: r.motoboy_id,
    businessDate: r.business_date,
    motoboyName: r.motoboy_name_snapshot ?? "",
    dailyRate: num(r.daily_rate_snapshot),
    startedAt: r.started_at,
    endedAt: r.ended_at ?? null,
  };
}

function toDelivery(d: any): DayDelivery {
  return {
    id: d.id,
    orderId: d.order_id,
    orderNumber: d.order_number ?? "",
    assignedAt: d.assigned_at,
    fee: num(d.fee),
    counted: d.counted !== false,
    orderStatus: d.order_status ?? "",
    effective: d.effective === true,
    uncountedReason: d.uncounted_reason ?? null,
    customerName: d.customer_name ?? "",
    customerPhone: d.customer_phone ?? "",
    street: d.street ?? "",
    number: d.number ?? "",
    complement: d.complement ?? "",
    reference: d.reference ?? "",
    addressSnapshot: d.address_snapshot ?? "",
    zone: d.zone ?? "",
    orderTotal: num(d.order_total),
    paymentMethod: d.payment_method ?? "",
    changeFor: d.change_for != null ? num(d.change_for) : null,
  };
}

function toLine(l: any): DayLine {
  return {
    motoboyId: l.motoboy_id ?? null,
    name: l.name ?? "",
    whatsapp: l.whatsapp ?? "",
    shifts: (Array.isArray(l.shifts) ? l.shifts : []).map((s: any) => ({
      id: s.id, startedAt: s.started_at, endedAt: s.ended_at ?? null,
    })),
    dailyRate: num(l.daily_rate),
    deliveries: (Array.isArray(l.deliveries) ? l.deliveries : []).map(toDelivery),
    deliveriesCount: num(l.deliveries_count),
    feesTotal: num(l.fees_total),
    total: num(l.total),
  };
}

function toSummary(s: any): DaySummary {
  return {
    date: s.date,
    closed: s.closed === true,
    lines: (Array.isArray(s.lines) ? s.lines : []).map(toLine),
    deliveriesCount: num(s.deliveries_count),
    feesTotal: num(s.fees_total),
    dailyTotal: num(s.daily_total),
    total: num(s.total),
    closedAt: s.closed_at ?? null,
    hasOpenShift: s.has_open_shift === true,
    reopenCount: num(s.reopen_count),
  };
}

/* ─────────────────────────── cadastro ─────────────────────────── */

export async function fetchMotoboys(): Promise<Result<Motoboy[]>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  try {
    const { data, error } = await sb.from("motoboys").select("*").order("active", { ascending: false }).order("name");
    if (error) return fail(error);
    return { ok: true, data: (data ?? []).map(rowToMotoboy) };
  } catch (e) { return fail(e); }
}

export async function createMotoboy(v: MotoboyInput): Promise<Result<Motoboy>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  try {
    const { data, error } = await sb.from("motoboys")
      .insert({ name: v.name, whatsapp: v.whatsapp, daily_rate: v.dailyRate, active: v.active })
      .select("*").single();
    if (error) return fail(error);
    return { ok: true, data: rowToMotoboy(data) };
  } catch (e) { return fail(e); }
}

export async function updateMotoboy(id: string, v: Partial<MotoboyInput>): Promise<Result<Motoboy>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  const patch: Record<string, unknown> = {};
  if (v.name !== undefined) patch.name = v.name;
  if (v.whatsapp !== undefined) patch.whatsapp = v.whatsapp;
  if (v.dailyRate !== undefined) patch.daily_rate = v.dailyRate;
  if (v.active !== undefined) patch.active = v.active;
  try {
    const { data, error } = await sb.from("motoboys").update(patch).eq("id", id).select("*").single();
    if (error) return fail(error);
    return { ok: true, data: rowToMotoboy(data) };
  } catch (e) { return fail(e); }
}

/* ─────────────────────────── plantão ─────────────────────────── */

/** Plantão aberto agora (ou null). */
export async function fetchOpenShift(): Promise<Result<MotoboyShift | null>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  try {
    const { data, error } = await sb.from("motoboy_shifts").select("*").is("ended_at", null).maybeSingle();
    if (error) return fail(error);
    return { ok: true, data: data ? rowToShift(data) : null };
  } catch (e) { return fail(e); }
}

/** Últimos plantões (histórico), mais recentes primeiro. */
export async function fetchRecentShifts(limit = 30): Promise<Result<MotoboyShift[]>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  try {
    const { data, error } = await sb.from("motoboy_shifts").select("*")
      .order("started_at", { ascending: false }).limit(limit);
    if (error) return fail(error);
    return { ok: true, data: (data ?? []).map(rowToShift) };
  } catch (e) { return fail(e); }
}

async function rpc<T>(fn: string, args: Record<string, unknown>, map: (d: any) => T): Promise<Result<T>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  try {
    const { data, error } = await sb.rpc(fn, args);
    if (error) return fail(error);
    return { ok: true, data: map(data) };
  } catch (e) { return fail(e); }
}

export const startShift = (motoboyId: string) =>
  rpc("motoboy_start_shift", { p_motoboy_id: motoboyId }, rowToShift);

export const endShift = (shiftId: string) =>
  rpc("motoboy_end_shift", { p_shift_id: shiftId }, rowToShift);

export const switchShift = (currentShiftId: string, motoboyId: string) =>
  rpc("motoboy_switch_shift", { p_current_shift_id: currentShiftId, p_motoboy_id: motoboyId }, rowToShift);

/* ─────────────────────── entregas / fechamento ─────────────────────── */

export const fetchDaySummary = (date: string) =>
  rpc("motoboy_day_summary", { p_date: date }, toSummary);

export const setDeliveryCounted = (deliveryId: string, counted: boolean, reason?: string) =>
  rpc("motoboy_set_delivery_counted", { p_delivery_id: deliveryId, p_counted: counted, p_reason: reason ?? null }, () => undefined);

export const closeDay = (date: string) =>
  rpc("motoboy_close_day", { p_date: date }, toSummary);

export const reopenDay = (date: string, reason: string) =>
  rpc("motoboy_reopen_day", { p_date: date, p_reason: reason }, toSummary);

export const fetchDaysOverview = (from: string, to: string) =>
  rpc("motoboy_days_overview", { p_from: from, p_to: to }, (rows: any): DayOverview[] =>
    (Array.isArray(rows) ? rows : []).map((r: any) => ({
      date: r.date,
      closed: r.closed === true,
      total: num(r.total),
      feesTotal: num(r.fees_total),
      deliveriesCount: num(r.deliveries_count),
      reopenCount: num(r.reopen_count),
      hasOpenShift: r.has_open_shift === true,
      motoboys: Array.isArray(r.motoboys) ? r.motoboys.map(String) : [],
    })));

/* ─────────────────── motoboy de um pedido (detalhe do pedido) ─────────────────── */

export interface OrderMotoboyInfo {
  /** Entrega vinculada a este pedido (se houver). */
  delivery: { motoboyName: string; whatsapp: string; fee: number; counted: boolean } | null;
  /** Motoboy de plantão agora (se houver). */
  onDuty: { name: string; whatsapp: string } | null;
}

export async function fetchOrderMotoboy(orderDbId: string): Promise<Result<OrderMotoboyInfo>> {
  const sb = client();
  if (!sb) return { ok: false, error: NOT_CONFIGURED };
  try {
    const [del, shift] = await Promise.all([
      sb.from("motoboy_deliveries").select("fee, counted, motoboys(name, whatsapp)").eq("order_id", orderDbId).maybeSingle(),
      sb.from("motoboy_shifts").select("motoboy_id, motoboys(name, whatsapp)").is("ended_at", null).maybeSingle(),
    ]);
    if (del.error) return fail(del.error);
    if (shift.error) return fail(shift.error);
    const dm: any = del.data ? (del.data as any).motoboys : null;
    const sm: any = shift.data ? (shift.data as any).motoboys : null;
    return {
      ok: true,
      data: {
        delivery: del.data && dm
          ? { motoboyName: dm.name ?? "", whatsapp: dm.whatsapp ?? "", fee: num((del.data as any).fee), counted: (del.data as any).counted !== false }
          : null,
        onDuty: sm ? { name: sm.name ?? "", whatsapp: sm.whatsapp ?? "" } : null,
      },
    };
  } catch (e) { return fail(e); }
}
