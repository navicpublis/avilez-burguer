import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Plus, Pencil, Power, RefreshCw, Printer, ChevronLeft, ChevronRight, ChevronDown,
  MessageCircle, Lock, RotateCcw, X, MapPin,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import { isSupabaseConfigured } from "@/lib/supabase";
import { MotoboyDrawer } from "../components/MotoboyDrawer";
import { printMotoboyReport } from "../components/printMotoboyReport";
import {
  businessDate, addDays, weekStart, monthStart, formatDateBR, formatDateShort, formatTime,
  formatShiftRange, formatWhatsapp, whatsappLink, buildMotoboyMessage, deliveryToMessageData,
  deliveryAddress, groupByZone,
  type Motoboy, type MotoboyShift, type DaySummary, type DayLine, type DayDelivery, type DayOverview,
} from "@/services/motoboys";
import {
  fetchMotoboys, updateMotoboy, fetchOpenShift, fetchRecentShifts, startShift, endShift, switchShift,
  fetchDaySummary, setDeliveryCounted, closeDay, reopenDay, fetchDaysOverview,
} from "@/services/motoboys-db";

type Tab = "plantao" | "fechamento" | "historico" | "cadastro";
const TABS: { key: Tab; label: string }[] = [
  { key: "plantao", label: "Plantão" },
  { key: "fechamento", label: "Fechamento" },
  { key: "historico", label: "Histórico" },
  { key: "cadastro", label: "Cadastro" },
];
const TAB_KEY = "avilez_motoboys_tab";

/* ───────────────────────── peças reutilizáveis ───────────────────────── */

const btnPrimary = "inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft active:scale-[0.98] disabled:opacity-50";
const btnOutline = "inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-border px-4 text-sm font-bold text-foreground transition-colors hover:border-primary active:scale-[0.98] disabled:opacity-50";
const selectCls = "h-11 w-full min-w-0 rounded-lg border border-border bg-secondary px-3 text-sm text-foreground focus-visible:border-primary focus-visible:outline-none";
const sectionLbl = "text-[0.72rem] font-bold uppercase tracking-wider text-muted-foreground";

function ErrorMsg({ children }: { children: ReactNode }) {
  return <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">{children}</p>;
}

/** Modal de confirmação simples (opcionalmente pede um motivo). */
function Confirm({
  title, body, confirmLabel, danger, reason, reasonRequired, busy, error, onCancel, onConfirm,
}: {
  title: string; body: ReactNode; confirmLabel: string; danger?: boolean;
  reason?: { label: string; placeholder?: string }; reasonRequired?: boolean;
  busy?: boolean; error?: string | null; onCancel: () => void; onConfirm: (reason: string) => void;
}) {
  const [text, setText] = useState("");
  const blocked = busy || (reasonRequired && !text.trim());
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/70 p-4 sm:items-center" onClick={() => !busy && onCancel()}>
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-condensed text-2xl uppercase">{title}</h2>
        <div className="mt-2 text-sm text-muted-foreground">{body}</div>
        {reason && (
          <div className="mt-3">
            <label className="mb-1.5 block text-[0.8rem] font-semibold">{reason.label}</label>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={reason.placeholder} maxLength={200}
              className="h-11 w-full rounded-md border border-border bg-secondary px-3 text-sm focus-visible:border-primary focus-visible:outline-none" />
          </div>
        )}
        {error && <div className="mt-3"><ErrorMsg>{error}</ErrorMsg></div>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onCancel} disabled={busy} className="h-11 flex-1 rounded-lg border border-border font-bold text-muted-foreground hover:text-foreground disabled:opacity-60">Cancelar</button>
          <button type="button" disabled={blocked} onClick={() => onConfirm(text.trim())}
            className={cn("h-11 flex-1 rounded-lg font-extrabold transition-colors active:scale-[0.99] disabled:opacity-50",
              danger ? "bg-red-500 text-white hover:bg-red-600" : "bg-primary text-primary-foreground hover:bg-brand-yellow-soft")}>
            {busy ? "Aguarde…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─────────────────────────────── página ─────────────────────────────── */

/** Módulo Motoboys — cadastro, plantão, entregas, fechamento e histórico (admin-only). */
export function MotoboysPage() {
  const [tab, setTab] = useState<Tab>(() => {
    try { const t = localStorage.getItem(TAB_KEY) as Tab | null; return t && TABS.some((x) => x.key === t) ? t : "plantao"; } catch { return "plantao"; }
  });
  useEffect(() => { try { localStorage.setItem(TAB_KEY, tab); } catch { /* ignore */ } }, [tab]);

  const [motoboys, setMotoboys] = useState<Motoboy[]>([]);
  const [openShift, setOpenShift] = useState<MotoboyShift | null>(null);
  const [recent, setRecent] = useState<MotoboyShift[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dayDate, setDayDate] = useState<string>(() => businessDate());

  const reload = useCallback(async () => {
    const [m, s, r] = await Promise.all([fetchMotoboys(), fetchOpenShift(), fetchRecentShifts(40)]);
    if (!m.ok) setLoadError(m.error);
    else if (!s.ok) setLoadError(s.error);
    else if (!r.ok) setLoadError(r.error);
    else setLoadError(null);
    if (m.ok) setMotoboys(m.data);
    if (s.ok) setOpenShift(s.data);
    if (r.ok) setRecent(r.data);
    setLoading(false);
  }, []);

  useEffect(() => { if (isSupabaseConfigured) void reload(); else setLoading(false); }, [reload]);

  return (
    <main className="w-full max-w-[1100px] px-4 py-7 pb-16 sm:px-6">
      <div className="mb-5">
        <h1 className="font-condensed text-[2.2rem] uppercase leading-none tracking-tight">Motoboys</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Plantão, entregas, diária e fechamento. Informações visíveis só para o admin.</p>
      </div>

      {!isSupabaseConfigured ? (
        <div className="rounded-2xl border border-dashed border-border py-14 text-center text-sm text-muted-foreground">
          O módulo de motoboys precisa do banco (Supabase) conectado.
        </div>
      ) : (
        <>
          {/* abas — no celular viram uma grade 2×2 (todas visíveis, sem rolar nem cortar) */}
          <div className="mb-5 grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
            {TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)}
                className={cn("min-w-0 truncate rounded-full border px-3 py-2 text-[0.85rem] font-bold transition-colors sm:px-4 sm:text-sm",
                  tab === t.key ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
                {t.label}
              </button>
            ))}
          </div>

          {loadError && <div className="mb-4"><ErrorMsg>{loadError}</ErrorMsg></div>}

          {loading ? (
            <div className="py-14 text-center text-sm text-muted-foreground">Carregando…</div>
          ) : (
            <>
              {tab === "plantao" && (
                <ShiftPanel motoboys={motoboys} openShift={openShift} recent={recent} reload={reload}
                  goRegistry={() => setTab("cadastro")}
                  goDay={(d) => { setDayDate(d); setTab("fechamento"); }} />
              )}
              {tab === "fechamento" && <DayPanel date={dayDate} setDate={setDayDate} onChanged={reload} />}
              {tab === "historico" && <HistoryPanel onOpenDay={(d) => { setDayDate(d); setTab("fechamento"); }} />}
              {tab === "cadastro" && <RegistryPanel motoboys={motoboys} openShift={openShift} reload={reload} />}
            </>
          )}
        </>
      )}
    </main>
  );
}

/* ─────────────────────────────── PLANTÃO ─────────────────────────────── */

function ShiftPanel({
  motoboys, openShift, recent, reload, goRegistry, goDay,
}: {
  motoboys: Motoboy[]; openShift: MotoboyShift | null; recent: MotoboyShift[];
  reload: () => Promise<void>; goRegistry: () => void; goDay: (d: string) => void;
}) {
  const active = motoboys.filter((m) => m.active);
  const choices = active.filter((m) => m.id !== openShift?.motoboyId);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askEnd, setAskEnd] = useState(false);

  // mantém a seleção válida (ex.: motoboy desativado / virou o de plantão)
  useEffect(() => { if (pick && !choices.some((c) => c.id === pick)) setPick(""); }, [choices, pick]);

  async function run(fn: () => Promise<{ ok: boolean; error?: string }>) {
    if (busy) return false;
    setBusy(true); setError(null);
    const r = await fn();
    await reload();
    setBusy(false);
    if (!r.ok) { setError(r.error ?? "Não foi possível concluir."); return false; }
    setPick("");
    return true;
  }

  const today = businessDate();
  const stale = openShift && openShift.businessDate !== today;
  const current = openShift ? motoboys.find((m) => m.id === openShift.motoboyId) : null;

  // histórico de plantões agrupado por dia
  const groups = useMemo(() => {
    const map = new Map<string, MotoboyShift[]>();
    recent.forEach((s) => map.set(s.businessDate, [...(map.get(s.businessDate) ?? []), s]));
    return [...map.entries()].map(([date, list]) => ({ date, list: [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt)) }));
  }, [recent]);

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-2xl border border-border bg-card p-5">
        <div className={sectionLbl}>Motoboy de plantão</div>

        {openShift ? (
          <>
            <div className="mt-3 flex items-start gap-3">
              <span className="mt-1.5 size-3 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_0_4px_rgba(16,185,129,0.15)]" />
              <div className="min-w-0">
                <div className="font-display text-xl font-extrabold leading-tight">{openShift.motoboyName} está de plantão</div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  <span>Início: <span className="text-foreground">{formatTime(openShift.startedAt)}</span></span>
                  <span>Dia: <span className="text-foreground">{formatDateBR(openShift.businessDate)}</span></span>
                  <span>Diária registrada: <span className="text-foreground">{formatCurrency(openShift.dailyRate)}</span></span>
                </div>
                {current && <div className="mt-0.5 text-sm text-muted-foreground">WhatsApp: {formatWhatsapp(current.whatsapp)}</div>}
              </div>
            </div>
            {stale && (
              <p className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                Este plantão está aberto desde {formatDateBR(openShift.businessDate)}. Se esqueceu de encerrar, encerre agora — novos pedidos ainda vão para ele.
              </p>
            )}

            <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto_auto]">
              <select value={pick} onChange={(e) => setPick(e.target.value)} className={selectCls} aria-label="Trocar para">
                <option value="">Trocar para…</option>
                {choices.map((m) => <option key={m.id} value={m.id}>{m.name} — diária {formatCurrency(m.dailyRate)}</option>)}
              </select>
              <button type="button" disabled={!pick || busy} className={btnPrimary}
                onClick={() => run(() => switchShift(openShift.id, pick))}>
                {busy ? "Aguarde…" : "Trocar motoboy"}
              </button>
              <button type="button" disabled={busy} onClick={() => { setError(null); setAskEnd(true); }}
                className="inline-flex h-11 items-center justify-center rounded-lg border border-red-500/50 px-4 text-sm font-bold text-red-400 transition-colors hover:bg-red-500/10 disabled:opacity-50">
                Encerrar plantão
              </button>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Trocar encerra o plantão atual e inicia o novo no mesmo instante. Entregas antigas continuam com quem fez.
            </p>
          </>
        ) : (
          <>
            <p className="mt-3 font-display text-lg font-bold text-muted-foreground">Nenhum motoboy está de plantão.</p>
            <p className="text-sm text-muted-foreground">Enquanto ninguém estiver de plantão, os pedidos aceitos não são vinculados a motoboy.</p>
            {active.length === 0 ? (
              <button type="button" onClick={goRegistry} className={cn(btnOutline, "mt-4")}>
                <Plus className="size-4" /> Cadastrar motoboy
              </button>
            ) : (
              <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto]">
                <select value={pick} onChange={(e) => setPick(e.target.value)} className={selectCls} aria-label="Motoboy">
                  <option value="">Selecione o motoboy…</option>
                  {active.map((m) => <option key={m.id} value={m.id}>{m.name} — diária {formatCurrency(m.dailyRate)}</option>)}
                </select>
                <button type="button" disabled={!pick || busy} className={btnPrimary} onClick={() => run(() => startShift(pick))}>
                  {busy ? "Aguarde…" : "Iniciar plantão"}
                </button>
              </div>
            )}
            {motoboys.some((m) => !m.active) && (
              <p className="mt-2 text-xs text-muted-foreground">Motoboys desativados não aparecem na lista.</p>
            )}
          </>
        )}
        {error && <div className="mt-3"><ErrorMsg>{error}</ErrorMsg></div>}
      </div>

      <div className="rounded-2xl border border-border bg-card p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className={sectionLbl}>Histórico de plantões</div>
          <button type="button" onClick={() => goDay(today)} className="text-xs font-bold text-primary hover:underline">Ver entregas de hoje</button>
        </div>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum plantão registrado ainda.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((g) => (
              <div key={g.date}>
                <button type="button" onClick={() => goDay(g.date)} className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground hover:text-primary">
                  {formatDateShort(g.date)}
                </button>
                <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
                  {g.list.map((s) => (
                    <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                      <span className="font-semibold">{s.motoboyName}</span>
                      <span className="flex items-center gap-2 text-muted-foreground">
                        {formatTime(s.startedAt)} → {s.endedAt ? formatTime(s.endedAt) : <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[0.68rem] font-bold uppercase text-emerald-400">agora</span>}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {askEnd && openShift && (
        <Confirm title="Encerrar plantão?" confirmLabel="Encerrar" danger busy={busy} error={error}
          body={<>{openShift.motoboyName} sai do plantão agora ({formatTime(new Date().toISOString())}). Novos pedidos deixam de ser vinculados a ele.</>}
          onCancel={() => setAskEnd(false)}
          onConfirm={async () => { if (await run(() => endShift(openShift.id))) setAskEnd(false); }} />
      )}
    </div>
  );
}

/* ─────────────────────── ENTREGAS E FECHAMENTO DO DIA ─────────────────────── */

function DayPanel({ date, setDate, onChanged }: { date: string; setDate: (d: string) => void; onChanged: () => Promise<void> }) {
  const [summary, setSummary] = useState<DaySummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<null | "close" | "reopen">(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const today = businessDate();

  const load = useCallback(async (d: string) => {
    setLoading(true);
    const r = await fetchDaySummary(d);
    if (r.ok) { setSummary(r.data); setError(null); } else { setError(r.error); }
    setLoading(false);
  }, []);

  useEffect(() => { void load(date); }, [date, load]);

  // ao voltar para a aba do navegador, atualiza (novos pedidos aceitos)
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "visible") void load(date); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [date, load]);

  async function toggle(d: DayDelivery, counted: boolean, reason?: string) {
    const r = await setDeliveryCounted(d.id, counted, reason);
    if (!r.ok) return r.error;
    await load(date);
    return null;
  }

  async function doClose() {
    setBusy(true); setActionError(null);
    const r = await closeDay(date);
    setBusy(false);
    if (!r.ok) { setActionError(r.error); return; }
    setSummary(r.data); setAsk(null); void onChanged();
  }
  async function doReopen(reason: string) {
    setBusy(true); setActionError(null);
    const r = await reopenDay(date, reason);
    setBusy(false);
    if (!r.ok) { setActionError(r.error); return; }
    setSummary(r.data); setAsk(null); void onChanged();
  }

  const s = summary && summary.date === date ? summary : null;

  return (
    <div className="flex flex-col gap-4">
      {/* seletor de data */}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setDate(addDays(date, -1))} aria-label="Dia anterior" className="flex size-11 items-center justify-center rounded-lg border border-border hover:border-primary"><ChevronLeft className="size-4" /></button>
        <input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)}
          className="h-11 min-w-0 flex-1 rounded-lg border border-border bg-secondary px-3 text-sm text-foreground focus-visible:border-primary focus-visible:outline-none sm:flex-none" />
        <button type="button" onClick={() => setDate(addDays(date, 1))} disabled={date >= today} aria-label="Próximo dia" className="flex size-11 items-center justify-center rounded-lg border border-border hover:border-primary disabled:opacity-40"><ChevronRight className="size-4" /></button>
        {date !== today && <button type="button" onClick={() => setDate(today)} className={btnOutline}>Hoje</button>}
        <button type="button" onClick={() => load(date)} aria-label="Atualizar" className="ml-auto flex size-11 items-center justify-center rounded-lg border border-border hover:border-primary">
          <RefreshCw className={cn("size-4", loading && "animate-spin")} />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-lg font-bold">Fechamento dos motoboys — {formatDateBR(date)}</h2>
        {s && (s.closed
          ? <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-wider text-emerald-400"><Lock className="size-3" /> Fechado</span>
          : <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[0.7rem] font-bold uppercase tracking-wider text-amber-300">Aberto</span>)}
        {s && s.reopenCount > 0 && <span className="text-xs text-muted-foreground">Reaberto {s.reopenCount}×</span>}
      </div>
      {s?.closed && s.closedAt && (
        <p className="-mt-2 text-xs text-muted-foreground">
          Fechado em {new Date(s.closedAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}. Os valores abaixo são os gravados no fechamento e não mudam se a diária ou as taxas forem alteradas depois.
        </p>
      )}

      {error && <ErrorMsg>{error}</ErrorMsg>}

      {!s ? (
        loading ? <div className="py-10 text-center text-sm text-muted-foreground">Carregando…</div> : null
      ) : s.lines.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          Nenhum plantão neste dia.
        </div>
      ) : (
        <>
          {!s.closed && s.hasOpenShift && (
            <p className="rounded-md border border-border bg-secondary px-3 py-2 text-sm text-muted-foreground">
              Plantão em andamento — os valores ainda podem mudar. Para fechar o dia, encerre o plantão primeiro.
            </p>
          )}

          <div className="flex flex-col gap-3">
            {s.lines.map((l, i) => (
              <MotoboyDayCard key={(l.motoboyId ?? "") + i} line={l} closed={s.closed}
                onToggle={toggle} onPrint={() => printMotoboyReport(s, [l])} />
            ))}
          </div>

          {/* total geral */}
          <div className="rounded-2xl border border-primary/40 bg-card p-5">
            <div className="grid grid-cols-3 gap-3 text-sm">
              <div><div className={sectionLbl}>Entregas</div><div className="mt-1 font-display text-lg font-bold">{s.deliveriesCount}</div></div>
              <div><div className={sectionLbl}>Taxas</div><div className="mt-1 font-display text-lg font-bold">{formatCurrency(s.feesTotal)}</div></div>
              <div><div className={sectionLbl}>Diárias</div><div className="mt-1 font-display text-lg font-bold">{formatCurrency(s.dailyTotal)}</div></div>
            </div>
            <div className="mt-4 flex items-end justify-between border-t border-border pt-3">
              <span className="font-display text-base font-bold uppercase">Total geral do dia</span>
              <span className="font-display text-2xl font-extrabold text-primary">{formatCurrency(s.total)}</span>
            </div>
            <ZoneSummary deliveries={s.lines.flatMap((l) => l.deliveries)} title="Entregas do dia por bairro" />
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {s.closed ? (
              <button type="button" onClick={() => { setActionError(null); setAsk("reopen"); }} className={btnOutline}>
                <RotateCcw className="size-4" /> Reabrir dia
              </button>
            ) : (
              <button type="button" disabled={s.hasOpenShift} onClick={() => { setActionError(null); setAsk("close"); }} className={btnPrimary}>
                <Lock className="size-4" /> Fechar dia
              </button>
            )}
            <button type="button" onClick={() => printMotoboyReport(s, s.lines)} className={btnOutline}>
              <Printer className="size-4" /> Imprimir todos
            </button>
          </div>
        </>
      )}

      {ask === "close" && s && (
        <Confirm title="Fechar o dia?" confirmLabel="Fechar dia" busy={busy} error={actionError}
          body={<>
            Vai gravar o fechamento de {formatDateBR(date)}: {s.lines.length} motoboy(s), {s.deliveriesCount} entrega(s), total{" "}
            <strong className="text-foreground">{formatCurrency(s.total)}</strong>. Depois de fechado, só muda reabrindo o dia.
          </>}
          onCancel={() => setAsk(null)} onConfirm={() => void doClose()} />
      )}
      {ask === "reopen" && (
        <Confirm title="Reabrir o dia?" confirmLabel="Reabrir" danger busy={busy} error={actionError}
          reason={{ label: "Motivo da reabertura", placeholder: "Ex.: corrigir entrega do Luiz" }} reasonRequired
          body={<>O fechamento atual fica guardado no histórico e o dia volta a aceitar ajustes. Depois, feche de novo.</>}
          onCancel={() => setAsk(null)} onConfirm={(r) => void doReopen(r)} />
      )}
    </div>
  );
}

/** Para onde foram as entregas: bairros com quantidade e soma das taxas. */
function ZoneSummary({ deliveries, title }: { deliveries: DayDelivery[]; title: string }) {
  const zones = groupByZone(deliveries);
  if (zones.length === 0) return null;
  return (
    <div className="mt-3">
      <div className="mb-1.5 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3.5" /> {title}</div>
      <div className="flex flex-wrap gap-1.5">
        {zones.map((z) => (
          <span key={z.zone} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-1 text-xs">
            <span className="font-semibold text-foreground">{z.zone}</span>
            <span className="text-muted-foreground">{z.count}× · {formatCurrency(z.fees)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function MotoboyDayCard({
  line, closed, onToggle, onPrint,
}: {
  line: DayLine; closed: boolean;
  onToggle: (d: DayDelivery, counted: boolean, reason?: string) => Promise<string | null>;
  onPrint: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-2xl border border-border bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="font-display text-lg font-extrabold">{line.name}</div>
          <div className="text-xs text-muted-foreground">
            Plantão: {line.shifts.map((sh) => formatShiftRange(sh)).join(" · ") || "—"}
          </div>
        </div>
        <button type="button" onClick={onPrint} aria-label={`Imprimir relatório de ${line.name}`} title="Imprimir relatório"
          className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:border-primary hover:text-primary">
          <Printer className="size-4" />
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
        <div><div className="text-xs text-muted-foreground">Entregas</div><div className="font-bold">{line.deliveriesCount}</div></div>
        <div><div className="text-xs text-muted-foreground">Taxas</div><div className="font-bold">{formatCurrency(line.feesTotal)}</div></div>
        <div><div className="text-xs text-muted-foreground">Diária</div><div className="font-bold">{formatCurrency(line.dailyRate)}</div></div>
        <div><div className="text-xs text-muted-foreground">Total a pagar</div><div className="font-display text-lg font-extrabold text-primary">{formatCurrency(line.total)}</div></div>
      </div>

      <ZoneSummary deliveries={line.deliveries} title="Para onde foram as entregas" />

      <button type="button" onClick={() => setOpen((o) => !o)} className="mt-3 flex w-full items-center justify-between rounded-lg bg-secondary px-3 py-2.5 text-sm font-bold">
        <span>{open ? "Ocultar entregas" : `Ver entregas (${line.deliveries.length})`}</span>
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        line.deliveries.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Nenhuma entrega vinculada.</p>
        ) : (
          <div className="mt-2 flex flex-col divide-y divide-border rounded-lg border border-border">
            {line.deliveries.map((d) => (
              <DeliveryRow key={d.id} d={d} closed={closed} whatsapp={line.whatsapp} onToggle={onToggle} />
            ))}
          </div>
        )
      )}
    </div>
  );
}

function DeliveryRow({
  d, closed, whatsapp, onToggle,
}: {
  d: DayDelivery; closed: boolean; whatsapp: string;
  onToggle: (d: DayDelivery, counted: boolean, reason?: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelled = d.orderStatus === "cancelado";
  const msgData = deliveryToMessageData(d);

  async function setCounted(counted: boolean, reason?: string) {
    setBusy(true); setError(null);
    const err = await onToggle(d, counted, reason);
    setBusy(false);
    if (err) { setError(err); return false; }
    return true;
  }

  return (
    <div className="px-3 py-2.5">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between gap-2 text-left text-sm">
        <span className="flex min-w-0 flex-col items-start gap-1">
          <span className={cn("whitespace-nowrap", !d.effective && "text-muted-foreground line-through")}>
            <span className="font-bold">#{d.orderNumber}</span> <span className="text-muted-foreground">· {formatTime(d.assignedAt)}</span>
          </span>
          <span className="flex max-w-full items-center gap-1 text-xs text-muted-foreground">
            <MapPin className="size-3 shrink-0" />
            <span className="truncate"><span className="font-semibold text-foreground">{d.zone || "Sem bairro"}</span>{deliveryAddress(d) ? ` · ${deliveryAddress(d)}` : ""}</span>
          </span>
          {cancelled ? <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[0.65rem] font-bold uppercase text-red-400">Pedido cancelado</span>
            : !d.counted ? <span className="rounded-full bg-secondary px-2 py-0.5 text-[0.65rem] font-bold uppercase text-muted-foreground">Não contabilizada</span> : null}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className={cn("font-display font-bold", !d.effective && "text-muted-foreground line-through")}>{formatCurrency(d.fee)}</span>
          <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </span>
      </button>

      {open && (
        <div className="mt-2 rounded-lg bg-secondary p-3 text-sm">
          <div className="font-semibold">{d.customerName || "—"}</div>
          <div className="text-muted-foreground">
            {[msgData.street, msgData.number].filter(Boolean).join(", ")}{d.complement ? ` — ${d.complement}` : ""}
            <br />{d.zone}{d.reference ? <><br />Ref.: {d.reference}</> : null}
          </div>
          <div className="mt-1 text-muted-foreground">Total do pedido: <span className="text-foreground">{formatCurrency(d.orderTotal)}</span>{d.paymentMethod ? ` · ${d.paymentMethod}` : ""}</div>
          {!d.counted && d.uncountedReason && <div className="mt-1 text-xs text-muted-foreground">Motivo: {d.uncountedReason}</div>}
          {cancelled && <div className="mt-1 text-xs text-red-300">Pedido cancelado — a taxa não entra no fechamento.</div>}

          <div className="mt-3 flex flex-wrap gap-2">
            {whatsapp && (
              <a href={whatsappLink(whatsapp, buildMotoboyMessage(msgData))} target="_blank" rel="noreferrer"
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-bold hover:border-primary">
                <MessageCircle className="size-4" /> Enviar para WhatsApp
              </a>
            )}
            {!closed && !cancelled && (d.counted ? (
              <button type="button" disabled={busy} onClick={() => { setError(null); setAsk(true); }}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-red-500/40 px-3 text-sm font-bold text-red-400 hover:bg-red-500/10 disabled:opacity-50">
                <X className="size-4" /> Não contabilizar
              </button>
            ) : (
              <button type="button" disabled={busy} onClick={() => void setCounted(true)}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-bold hover:border-primary disabled:opacity-50">
                <RotateCcw className="size-4" /> {busy ? "Aguarde…" : "Contabilizar de novo"}
              </button>
            ))}
          </div>
          {error && !ask && <div className="mt-2"><ErrorMsg>{error}</ErrorMsg></div>}
        </div>
      )}

      {ask && (
        <Confirm title="Retirar do fechamento?" confirmLabel="Não contabilizar" danger busy={busy} error={error}
          reason={{ label: "Motivo (opcional)", placeholder: "Ex.: entrega feita por outro motoboy" }}
          body={<>O pedido #{d.orderNumber} continua existindo normalmente. Só a taxa de {formatCurrency(d.fee)} deixa de entrar no total deste motoboy.</>}
          onCancel={() => setAsk(false)}
          onConfirm={async (r) => { if (await setCounted(false, r)) setAsk(false); }} />
      )}
    </div>
  );
}

/* ─────────────────────────────── HISTÓRICO ─────────────────────────────── */

type Preset = "hoje" | "ontem" | "semana" | "mes" | "custom";
const PRESETS: { key: Preset; label: string }[] = [
  { key: "hoje", label: "Hoje" }, { key: "ontem", label: "Ontem" }, { key: "semana", label: "Esta semana" },
  { key: "mes", label: "Este mês" }, { key: "custom", label: "Período" },
];

function HistoryPanel({ onOpenDay }: { onOpenDay: (d: string) => void }) {
  const today = businessDate();
  const [preset, setPreset] = useState<Preset>("semana");
  const [from, setFrom] = useState(addDays(today, -7));
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState<DayOverview[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const range = useMemo((): [string, string] => {
    switch (preset) {
      case "hoje": return [today, today];
      case "ontem": return [addDays(today, -1), addDays(today, -1)];
      case "semana": return [weekStart(today), today];
      case "mes": return [monthStart(today), today];
      default: return from <= to ? [from, to] : [to, from];
    }
  }, [preset, from, to, today]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchDaysOverview(range[0], range[1]).then((r) => {
      if (!alive) return;
      if (r.ok) { setRows(r.data); setError(null); } else setError(r.error);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [range]);

  const totals = rows.reduce((a, r) => ({ total: a.total + r.total, fees: a.fees + r.feesTotal, n: a.n + r.deliveriesCount }), { total: 0, fees: 0, n: 0 });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button key={p.key} type="button" onClick={() => setPreset(p.key)}
            className={cn("rounded-full border px-3 py-1.5 text-xs font-bold transition-colors",
              preset === p.key ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
            {p.label}
          </button>
        ))}
      </div>
      {preset === "custom" && (
        <div className="grid grid-cols-2 gap-2 sm:max-w-md">
          <label className="text-xs text-muted-foreground">De
            <input type="date" value={from} max={today} onChange={(e) => e.target.value && setFrom(e.target.value)} className={cn(selectCls, "mt-1")} />
          </label>
          <label className="text-xs text-muted-foreground">Até
            <input type="date" value={to} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} className={cn(selectCls, "mt-1")} />
          </label>
        </div>
      )}

      <div className="text-sm text-muted-foreground">
        {formatDateBR(range[0])}{range[1] !== range[0] ? ` a ${formatDateBR(range[1])}` : ""}
      </div>

      {error && <ErrorMsg>{error}</ErrorMsg>}

      {loading ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Carregando…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">Nenhum plantão nesse período.</div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-border bg-card p-3"><div className={sectionLbl}>Entregas</div><div className="mt-1 font-display text-lg font-bold">{totals.n}</div></div>
            <div className="rounded-xl border border-border bg-card p-3"><div className={sectionLbl}>Taxas</div><div className="mt-1 font-display text-lg font-bold">{formatCurrency(totals.fees)}</div></div>
            <div className="rounded-xl border border-border bg-card p-3"><div className={sectionLbl}>Total pago</div><div className="mt-1 font-display text-lg font-bold text-primary">{formatCurrency(totals.total)}</div></div>
          </div>
          <div className="flex flex-col gap-2">
            {rows.map((r) => (
              <button key={r.date} type="button" onClick={() => onOpenDay(r.date)}
                className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4 text-left transition-colors hover:border-primary">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display font-bold">{formatDateShort(r.date)}</span>
                    {r.closed
                      ? <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[0.65rem] font-bold uppercase text-emerald-400">Fechado</span>
                      : r.hasOpenShift
                        ? <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[0.65rem] font-bold uppercase text-sky-300">Em andamento</span>
                        : <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[0.65rem] font-bold uppercase text-amber-300">Aberto</span>}
                    {r.reopenCount > 0 && <span className="text-[0.7rem] text-muted-foreground">reaberto {r.reopenCount}×</span>}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{r.motoboys.join(", ")} · {r.deliveriesCount} entrega(s)</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="font-display font-extrabold">{formatCurrency(r.total)}</span>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </div>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────── CADASTRO ─────────────────────────────── */

function RegistryPanel({ motoboys, openShift, reload }: { motoboys: Motoboy[]; openShift: MotoboyShift | null; reload: () => Promise<void> }) {
  const [drawer, setDrawer] = useState<Motoboy | "new" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggleActive(m: Motoboy) {
    if (busyId) return;
    setBusyId(m.id); setError(null);
    const r = await updateMotoboy(m.id, { active: !m.active });
    await reload();
    setBusyId(null);
    if (!r.ok) setError(`${m.name}: ${r.error}`);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <button type="button" onClick={() => setDrawer("new")} className={btnPrimary}>
          <Plus className="size-4" /> Novo motoboy
        </button>
      </div>

      {error && <ErrorMsg>{error}</ErrorMsg>}

      {motoboys.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-14 text-center text-sm text-muted-foreground">
          Nenhum motoboy cadastrado ainda.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {motoboys.map((m) => {
            const onDuty = openShift?.motoboyId === m.id;
            return (
              <div key={m.id} className={cn("rounded-2xl border border-border bg-card p-4", !m.active && "opacity-70")}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-lg font-extrabold">{m.name}</span>
                  <span className={cn("rounded-full px-2 py-0.5 text-[0.68rem] font-bold uppercase tracking-wider",
                    m.active ? "bg-emerald-500/15 text-emerald-400" : "bg-secondary text-muted-foreground")}>
                    {m.active ? "Ativo" : "Inativo"}
                  </span>
                  {onDuty && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[0.68rem] font-bold uppercase tracking-wider text-primary">De plantão</span>}
                </div>
                <div className="mt-2 flex flex-col gap-0.5 text-sm text-muted-foreground">
                  <span>WhatsApp: <span className="text-foreground">{formatWhatsapp(m.whatsapp)}</span></span>
                  <span>Diária: <span className="text-foreground">{formatCurrency(m.dailyRate)}</span></span>
                  <span className="text-xs">Cadastrado em {new Date(m.createdAt).toLocaleDateString("pt-BR")} · atualizado em {new Date(m.updatedAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setDrawer(m)} className={btnOutline}><Pencil className="size-4" /> Editar</button>
                  <button type="button" disabled={busyId === m.id || (onDuty && m.active)} onClick={() => toggleActive(m)}
                    title={onDuty && m.active ? "Encerre o plantão antes de desativar" : undefined}
                    className={cn(btnOutline, m.active ? "hover:border-red-500 hover:text-red-400" : "")}>
                    <Power className="size-4" /> {busyId === m.id ? "Aguarde…" : m.active ? "Desativar" : "Ativar"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {drawer && (
        <MotoboyDrawer
          motoboy={drawer === "new" ? null : drawer}
          others={motoboys}
          onClose={() => setDrawer(null)}
          onSaved={() => { setDrawer(null); void reload(); }}
        />
      )}
    </div>
  );
}
