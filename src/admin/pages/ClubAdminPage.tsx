import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { RefreshCw, Search, Power, Gift, Users, CheckCircle2, Star, AlertTriangle, Loader2, Check } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import { isSupabaseConfigured } from "@/lib/supabase";
import { useCatalog } from "@/hooks";
import { orList } from "@/services/club";
import {
  fetchClubOverview, fetchClubMembers, fetchClubReferrals, reviewClubReferral, activateClub, pauseClub, updateClubSettings,
  FLAG_LABEL,
  type ClubOverview, type ClubMemberRow, type MemberFilter, type ClubReferralRow, type ReferralStatus,
} from "@/services/club-admin";
import { ClubMemberDrawer, CopyLinkButton, ReferralBadge, fmtDate, fmtDateTime, fmtPhone } from "../components/ClubMemberDrawer";
import { ClubActionConfirm, type PendingAction } from "../components/ClubConfirm";

type Tab = "resumo" | "pessoas" | "indicacoes" | "ajustes";
const TABS: { key: Tab; label: string }[] = [
  { key: "resumo", label: "Resumo" },
  { key: "pessoas", label: "Pessoas" },
  { key: "indicacoes", label: "Indicações" },
  { key: "ajustes", label: "Ajustes" },
];
const TAB_KEY = "avilez_club_admin_tab";

const sectionLbl = "text-[0.72rem] font-bold uppercase tracking-wider text-muted-foreground";
const chip = (on: boolean) => cn("shrink-0 rounded-full border px-3 py-1.5 text-[0.8rem] font-bold transition-colors",
  on ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground");

function ErrorMsg({ children }: { children: ReactNode }) {
  return <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">{children}</p>;
}

function Stat({ label, value, hint, icon, tone }: { label: string; value: ReactNode; hint?: ReactNode; icon?: ReactNode; tone?: "primary" | "warn" }) {
  return (
    <div className="min-w-0 rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2 text-[0.75rem] font-semibold text-muted-foreground">
        <span className="truncate">{label}</span>{icon}
      </div>
      <div className={cn("mt-1.5 font-display text-[1.7rem] font-extrabold leading-none", tone === "primary" && "text-primary", tone === "warn" && "text-amber-300")}>{value}</div>
      {hint && <div className="mt-1 truncate text-[0.74rem] text-muted-foreground">{hint}</div>}
    </div>
  );
}

/* ─────────────────────────────── página ─────────────────────────────── */

/** Clube Avilez no Admin: números, pessoas (fidelidade + indicações), revisão e ajustes. */
export function ClubAdminPage() {
  const [tab, setTab] = useState<Tab>(() => {
    try { const t = localStorage.getItem(TAB_KEY) as Tab | null; return t && TABS.some((x) => x.key === t) ? t : "resumo"; } catch { return "resumo"; }
  });
  useEffect(() => { try { localStorage.setItem(TAB_KEY, tab); } catch { /* ignore */ } }, [tab]);

  const [ov, setOv] = useState<ClubOverview | null>(null);
  const [ovError, setOvError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [refFilter, setRefFilter] = useState<ReferralStatus | "todas">("todas");
  const [version, setVersion] = useState(0); // força recarregar listas
  const [action, setAction] = useState<PendingAction | null>(null);
  const [actionId, setActionId] = useState(0);

  const reload = useCallback(async () => {
    const r = await fetchClubOverview();
    if (r.ok) { setOv(r.data); setOvError(null); } else setOvError(r.error);
    setLoading(false);
  }, []);
  useEffect(() => { if (isSupabaseConfigured) void reload(); else setLoading(false); }, [reload]);

  const changed = useCallback(() => { void reload(); setVersion((v) => v + 1); }, [reload]);
  const ask = (a: PendingAction) => { setActionId((n) => n + 1); setAction(a); };

  const toggle = () => {
    if (!ov) return;
    ask(ov.settings.active ? {
      title: "Pausar o Clube", confirmLabel: "Pausar", danger: true,
      body: <>Some do site (faixa, botão e página). Pedidos feitos enquanto estiver pausado <b>não</b> ganham selo. Nada é apagado.</>,
      run: () => pauseClub(),
    } : {
      title: "Ligar o Clube", confirmLabel: "Ligar agora",
      body: <>Aparece no site na hora. {ov.settings.startedAt ? "Volta a contar selos a partir de agora." : "A contagem de selos começa a partir de agora."}</>,
      run: () => activateClub(),
    });
  };

  return (
    <main className="w-full max-w-[1100px] px-4 py-7 pb-16 sm:px-6">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-condensed text-[2.2rem] uppercase leading-none tracking-tight">Clube Avilez</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Cartão fidelidade e Indique e Ganhe: pessoas, selos, prêmios e indicações.</p>
        </div>
        {ov && (
          <div className="flex items-center gap-2">
            <span className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[0.8rem] font-bold",
              ov.live ? "bg-emerald-500/15 text-emerald-300" : "bg-secondary text-muted-foreground")}>
              <span className={cn("size-2 rounded-full", ov.live ? "bg-emerald-400" : "bg-muted-foreground")} />
              {ov.live ? "No ar" : "Desligado"}
            </span>
            <button type="button" onClick={toggle} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border px-3.5 text-sm font-bold hover:border-primary">
              <Power className="size-4" /> {ov.settings.active ? "Pausar" : "Ligar"}
            </button>
            <button type="button" onClick={changed} aria-label="Atualizar" className="grid size-10 place-items-center rounded-lg border border-border hover:border-primary">
              <RefreshCw className="size-4" />
            </button>
          </div>
        )}
      </div>

      {!isSupabaseConfigured ? (
        <div className="rounded-2xl border border-dashed border-border py-14 text-center text-sm text-muted-foreground">O Clube precisa do banco (Supabase) conectado.</div>
      ) : loading ? (
        <div className="py-14 text-center text-sm text-muted-foreground">Carregando…</div>
      ) : ovError || !ov ? (
        <ErrorMsg>{ovError ?? "Não foi possível carregar o Clube."}</ErrorMsg>
      ) : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
            {TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)}
                className={cn("min-w-0 truncate rounded-full border px-3 py-2 text-[0.85rem] font-bold transition-colors sm:px-4 sm:text-sm",
                  tab === t.key ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground hover:text-foreground")}>
                {t.label}
                {t.key === "indicacoes" && ov.referralsReview > 0 && (
                  <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[0.7rem] text-black">{ov.referralsReview}</span>
                )}
              </button>
            ))}
          </div>

          {tab === "resumo" && (
            <Overview ov={ov} onReview={() => { setRefFilter("em_analise"); setTab("indicacoes"); }} onPeople={() => setTab("pessoas")} />
          )}
          {tab === "pessoas" && <People version={version} onOpen={setOpenId} />}
          {tab === "indicacoes" && (
            <Referrals version={version} filter={refFilter} setFilter={setRefFilter} onOpen={setOpenId} ask={ask} />
          )}
          {tab === "ajustes" && <Settings ov={ov} onSaved={changed} />}
        </>
      )}

      {openId && (
        <ClubMemberDrawer key={openId} customerId={openId} onClose={() => setOpenId(null)} onChanged={changed} onOpenMember={setOpenId} />
      )}
      <ClubActionConfirm key={actionId} action={action} onClose={() => setAction(null)} onDone={changed} />
    </main>
  );
}

/* ─────────────────────────────── resumo ─────────────────────────────── */

function Overview({ ov, onReview, onPeople }: { ov: ClubOverview; onReview: () => void; onPeople: () => void }) {
  const s = ov.settings;
  return (
    <div className="flex flex-col gap-6">
      {!ov.live && (
        <div className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">
          {s.active ? "O Clube está ligado e entra no ar na data de início." : "O Clube está desligado: nada aparece no site e nenhum pedido ganha selo. Use o botão Ligar quando quiser lançar."}
        </div>
      )}
      {ov.referralsReview > 0 && (
        <button type="button" onClick={onReview} className="flex items-center gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-left">
          <AlertTriangle className="size-5 shrink-0 text-amber-300" />
          <span className="text-sm"><b>{ov.referralsReview} indicação(ões) em análise</b> — confira e aprove ou recuse.</span>
        </button>
      )}

      <section>
        <div className={cn(sectionLbl, "mb-2")}>Cartão fidelidade</div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Pessoas no Clube" value={ov.members} hint={`+${ov.membersMonth} este mês${ov.membersBlocked ? ` · ${ov.membersBlocked} bloqueada(s)` : ""}`} icon={<Users className="size-4" />} />
          <Stat label="Selos dados" value={ov.stampsTotal} hint={`${ov.stampsMonth} este mês${ov.stampsRevoked ? ` · ${ov.stampsRevoked} retirados` : ""}`} icon={<CheckCircle2 className="size-4" />} />
          <Stat label="Cartões completos" value={ov.cyclesCompleted} hint={`${ov.membersWithStamps} pessoa(s) juntando selos`} icon={<Star className="size-4" />} />
          <Stat label="Prêmios para usar" value={ov.rewardsAvailable} tone={ov.rewardsAvailable ? "primary" : undefined} hint={ov.rewardsExpired ? `${ov.rewardsExpired} expirado(s)` : "hambúrguer ou desconto"} icon={<Gift className="size-4" />} />
        </div>
      </section>

      <section>
        <div className={cn(sectionLbl, "mb-2")}>Indique e ganhe</div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Indicações válidas" value={ov.referralsValid} tone="primary" hint={`${ov.referrers} pessoa(s) indicando`} />
          <Stat label="Aguardando 1º pedido" value={ov.referralsPending} hint="amigo ainda não concluiu" />
          <Stat label="Em análise" value={ov.referralsReview} tone={ov.referralsReview ? "warn" : undefined} hint="precisa da sua revisão" />
          <Stat label="Recusadas" value={ov.referralsRefused} />
        </div>
      </section>

      <section>
        <div className={cn(sectionLbl, "mb-2")}>Prêmios usados</div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Hambúrgueres grátis" value={ov.burgersRedeemed} />
          <Stat label={`Descontos de ${s.referralDiscountPct}%`} value={ov.discountsRedeemed} />
          <Stat label="Total em prêmios" value={formatCurrency(ov.discountTotal)} hint="valor dado em desconto" />
          <Stat label="Alertas (30 dias)" value={ov.alerts} tone={ov.alerts ? "warn" : undefined} hint="estornos depois de usar prêmio" />
        </div>
      </section>

      <div className="rounded-2xl border border-border bg-card p-4 text-[0.85rem] text-muted-foreground">
        <b className="text-foreground">Regras atuais:</b> 1 selo por pedido a partir de {formatCurrency(s.minOrderValue)} em produtos · {s.stampsPerCycle} selos =
        {" "}{orList(ov.rewardProducts.map((p) => p.name)) || <span className="text-amber-300">escolha as opções em Ajustes</span>} grátis ·
        {" "}{s.referralGoalDiscount} indicações = {s.referralDiscountPct}% · {s.referralGoalBurger} indicações = hambúrguer grátis.
        {s.startedAt && <> No ar desde {fmtDateTime(s.startedAt)}.</>}
        <button type="button" onClick={onPeople} className="ml-1 font-semibold text-primary underline">Ver pessoas</button>
      </div>
    </div>
  );
}

/* ─────────────────────────────── pessoas ─────────────────────────────── */

const FILTERS: { key: MemberFilter; label: string }[] = [
  { key: "todos", label: "Todos" },
  { key: "premio", label: "Com prêmio" },
  { key: "quase", label: "Quase lá" },
  { key: "indicadores", label: "Indicando" },
  { key: "bloqueados", label: "Bloqueados" },
];
const PAGE = 50;

function People({ version, onOpen }: { version: number; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MemberFilter>("todos");
  const [rows, setRows] = useState<ClubMemberRow[]>([]);
  const [total, setTotal] = useState(0);
  const [per, setPer] = useState(10);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { const t = window.setTimeout(() => setQuery(q), 300); return () => window.clearTimeout(t); }, [q]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchClubMembers(query, filter, PAGE, 0).then((r) => {
      if (!alive) return;
      if (r.ok) { setRows(r.data.rows); setTotal(r.data.total); setPer(r.data.stampsPerCycle); setError(null); } else setError(r.error);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [query, filter, version]);

  async function loadMore() {
    setMore(true);
    const r = await fetchClubMembers(query, filter, PAGE, rows.length);
    if (r.ok) setRows((old) => [...old, ...r.data.rows]); else setError(r.error);
    setMore(false);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nome, WhatsApp ou código (AVZ…)"
          className="h-11 w-full rounded-lg border border-border bg-secondary pl-9 pr-3 text-sm focus-visible:border-primary focus-visible:outline-none" />
      </div>
      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {FILTERS.map((f) => <button key={f.key} type="button" className={chip(filter === f.key)} onClick={() => setFilter(f.key)}>{f.label}</button>)}
      </div>

      {error && <ErrorMsg>{error}</ErrorMsg>}
      {loading ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Carregando…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          {query || filter !== "todos" ? "Ninguém encontrado com esse filtro." : "Ainda não tem ninguém no Clube."}
        </div>
      ) : (
        <>
          <div className="text-[0.8rem] text-muted-foreground">{total} pessoa(s)</div>
          <ul className="flex flex-col gap-2">
            {rows.map((r) => (
              <li key={r.customerId}>
                <div role="button" tabIndex={0} onClick={() => onOpen(r.customerId)} onKeyDown={(e) => { if (e.key === "Enter") onOpen(r.customerId); }}
                  className="flex cursor-pointer items-start gap-3 rounded-2xl border border-border bg-card p-3.5 transition-colors hover:border-primary/60">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-bold">{r.name}</span>
                      {r.status === "bloqueado" && <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[0.68rem] font-bold text-red-300">Bloqueado</span>}
                    </div>
                    <div className="truncate text-[0.78rem] text-muted-foreground">{fmtPhone(r.phoneKey)} · {r.code}</div>
                    {(r.rewardsAvailable > 0 || r.cycles > 0 || r.refValid > 0 || r.refPending > 0) && (
                      <div className="mt-2 flex flex-wrap gap-1.5 text-[0.74rem]">
                        {r.rewardsAvailable > 0 && <span className="rounded-full bg-primary/15 px-2 py-0.5 font-bold text-primary">{r.rewardsAvailable} prêmio(s)</span>}
                        {r.cycles > 0 && <span className="rounded-full bg-secondary px-2 py-0.5 font-semibold text-muted-foreground">{r.cycles} cartão(ões)</span>}
                        {(r.refValid > 0 || r.refPending > 0) && (
                          <span className="rounded-full bg-secondary px-2 py-0.5 font-semibold text-muted-foreground">{r.refValid} indicação(ões){r.refPending ? ` + ${r.refPending} pend.` : ""}</span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <div className="text-right">
                      <div className="font-display text-lg font-extrabold leading-none">{r.stamps}<span className="text-[0.8rem] text-muted-foreground">/{per}</span></div>
                      <div className="mt-1 h-1.5 w-16 overflow-hidden rounded-full bg-secondary sm:w-24">
                        <div className="h-full bg-primary" style={{ width: `${Math.min(100, (r.stamps / per) * 100)}%` }} />
                      </div>
                    </div>
                    <div onClick={(e) => e.stopPropagation()}><CopyLinkButton code={r.code} compact /></div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {rows.length < total && (
            <button type="button" onClick={loadMore} disabled={more} className="mx-auto inline-flex h-10 items-center gap-2 rounded-lg border border-border px-4 text-sm font-bold hover:border-primary disabled:opacity-50">
              {more && <Loader2 className="size-4 animate-spin" />} Carregar mais
            </button>
          )}
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────── indicações ─────────────────────────────── */

const REF_FILTERS: { key: ReferralStatus | "todas"; label: string }[] = [
  { key: "todas", label: "Todas" },
  { key: "em_analise", label: "Em análise" },
  { key: "pendente", label: "Aguardando 1º pedido" },
  { key: "valida", label: "Válidas" },
  { key: "recusada", label: "Recusadas" },
];

function Referrals({ version, filter, setFilter, onOpen, ask }: {
  version: number; filter: ReferralStatus | "todas"; setFilter: (f: ReferralStatus | "todas") => void;
  onOpen: (id: string) => void; ask: (a: PendingAction) => void;
}) {
  const [rows, setRows] = useState<ClubReferralRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    fetchClubReferrals(filter, 200, 0).then((r) => {
      if (!alive) return;
      if (r.ok) { setRows(r.data.rows); setTotal(r.data.total); setError(null); } else setError(r.error);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [filter, version]);

  const nameBtn = "font-bold text-foreground underline-offset-2 hover:text-primary hover:underline";

  return (
    <div className="flex flex-col gap-4">
      <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {REF_FILTERS.map((f) => <button key={f.key} type="button" className={chip(filter === f.key)} onClick={() => setFilter(f.key)}>{f.label}</button>)}
      </div>
      {error && <ErrorMsg>{error}</ErrorMsg>}
      {loading ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Carregando…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">Nenhuma indicação aqui.</div>
      ) : (
        <>
          <div className="text-[0.8rem] text-muted-foreground">{total} indicação(ões){rows.length < total ? ` · mostrando ${rows.length}` : ""}</div>
          <ul className="flex flex-col gap-2">
            {rows.map((r) => (
              <li key={r.id} className="rounded-2xl border border-border bg-card p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 text-[0.9rem]">
                    <button type="button" className={nameBtn} onClick={() => onOpen(r.referrerId)}>{r.referrerName}</button>
                    <span className="mx-1.5 text-muted-foreground">indicou</span>
                    <button type="button" className={nameBtn} onClick={() => onOpen(r.referredId)}>{r.referredName}</button>
                  </div>
                  <ReferralBadge status={r.status} />
                </div>
                <div className="mt-1 text-[0.76rem] text-muted-foreground">
                  {fmtDate(r.createdAt)} · {fmtPhone(r.referredPhone)} · código {r.referrerCode}
                  {r.validatedOrderNumber ? ` · validou no ${r.validatedOrderNumber}` : r.firstOrderNumber ? ` · 1º pedido ${r.firstOrderNumber}` : ""}
                  {r.reviewedByName ? ` · revisado por ${r.reviewedByName}` : ""}
                </div>
                {r.flags.length > 0 && <div className="mt-1 text-[0.76rem] text-amber-300">{r.flags.map((f) => FLAG_LABEL[f] ?? f).join(" · ")}</div>}
                {r.status === "recusada" && r.reason && <div className="mt-1 text-[0.76rem] text-red-300">{r.reason}</div>}
                {r.status !== "recusada" && (
                  <div className="mt-2.5 flex gap-2">
                    {r.status === "em_analise" && (
                      <button type="button" className="inline-flex h-9 items-center gap-1 rounded-md bg-primary px-3 text-[0.8rem] font-bold text-primary-foreground"
                        onClick={() => ask({
                          title: "Aprovar indicação", confirmLabel: "Aprovar",
                          body: <>{r.referredName} passa a contar como indicação válida de {r.referrerName}.</>,
                          run: () => reviewClubReferral(r.id, true, null),
                        })}><Check className="size-4" /> Aprovar</button>
                    )}
                    <button type="button" className="inline-flex h-9 items-center rounded-md border border-red-500/40 px-3 text-[0.8rem] font-bold text-red-300 hover:bg-red-500/10"
                      onClick={() => ask({
                        title: "Recusar indicação", confirmLabel: "Recusar", danger: true,
                        body: <>A indicação de {r.referredName} deixa de contar para {r.referrerName}.</>,
                        reason: { label: "Motivo" }, reasonRequired: true,
                        run: (why) => reviewClubReferral(r.id, false, why),
                      })}>Recusar</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/* ─────────────────────────────── ajustes ─────────────────────────────── */

const inputCls = "h-11 w-full rounded-md border border-border bg-secondary px-3 text-sm focus-visible:border-primary focus-visible:outline-none";

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[0.82rem] font-semibold">{label}</span>
      {children}
      {hint && <span className="text-[0.74rem] text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Settings({ ov, onSaved }: { ov: ClubOverview; onSaved: () => void }) {
  const s = ov.settings;
  const catalog = useCatalog();
  const [form, setForm] = useState(() => ({
    min: s.minOrderValue.toFixed(2).replace(".", ","),
    per: String(s.stampsPerCycle),
    goalA: String(s.referralGoalDiscount),
    pct: String(s.referralDiscountPct),
    goalB: String(s.referralGoalBurger),
    validity: s.rewardValidityDays == null ? "" : String(s.rewardValidityDays),
    review: String(s.reviewMaxPerDay),
    products: s.rewardProductIds,
  }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const catName = (id: string) => catalog.categories.find((c) => c.id === id)?.name ?? id;
  const burgers = useMemo(() => {
    // qualquer produto, menos combos e bebidas (hambúrgueres primeiro, depois porções etc.)
    const isCombo = (p: { categoryId: string; name: string }) => p.categoryId === "combos" || /^\s*combo/i.test(p.name);
    const list = catalog.products.filter((p) => form.products.includes(p.id) || (!isCombo(p) && p.categoryId !== "bebidas"));
    const rank = (c: string) => (c === "hamburgueres" ? 0 : c === "porcoes" ? 1 : 2);
    return [...list].sort((a, b) => rank(a.categoryId) - rank(b.categoryId)
      || catName(a.categoryId).localeCompare(catName(b.categoryId), "pt-BR") || a.name.localeCompare(b.name, "pt-BR"));
  }, [catalog.products, catalog.categories, form.products]);

  const set = (k: keyof typeof form, v: string) => { setForm((f) => ({ ...f, [k]: v })); setMsg(null); };
  const toggleProduct = (id: string) => {
    setForm((f) => ({ ...f, products: f.products.includes(id) ? f.products.filter((x) => x !== id) : [...f.products, id] }));
    setMsg(null);
  };

  async function save() {
    const toNum = (v: string) => Number(String(v).replace(/\./g, "").replace(",", "."));
    const patch: Record<string, unknown> = {
      min_order_value: toNum(form.min),
      stamps_per_cycle: Math.round(toNum(form.per)),
      referral_goal_discount: Math.round(toNum(form.goalA)),
      referral_discount_pct: toNum(form.pct),
      referral_goal_burger: Math.round(toNum(form.goalB)),
      reward_validity_days: form.validity.trim() === "" ? "" : Math.round(toNum(form.validity)),
      review_max_per_day: Math.round(toNum(form.review)),
      reward_product_ids: form.products,
    };
    for (const [k, v] of Object.entries(patch)) {
      if (k === "reward_product_ids" || v === "") continue;
      if (!Number.isFinite(v as number)) { setMsg({ ok: false, text: "Confira os números." }); return; }
    }
    if (form.products.length === 0) { setMsg({ ok: false, text: "Escolha pelo menos 1 opção para o prêmio." }); return; }
    setBusy(true);
    const r = await updateClubSettings(patch);
    setBusy(false);
    if (!r.ok) { setMsg({ ok: false, text: r.error }); return; }
    setMsg({ ok: true, text: "Ajustes salvos." });
    onSaved();
  }

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="mb-1 font-display text-base font-bold">Opções do prêmio</h2>
        <p className="mb-3 text-[0.82rem] text-muted-foreground">
          Quem completa o cartão escolhe <b className="text-foreground">1</b> destes. Marque quantos quiser (ex.: 2 hambúrgueres e uma batata). Adicionais são cobrados.
        </p>
        {form.products.length > 0 && (
          <p className="mb-3 rounded-md bg-primary/10 px-3 py-2 text-[0.82rem]">
            O cliente vai escolher: <b>{orList(form.products.map((id) => catalog.products.find((p) => p.id === id)?.name ?? id))}</b>
          </p>
        )}
        {burgers.length === 0 ? (
          <p className="text-sm text-muted-foreground">Cardápio carregando…</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {burgers.map((p) => {
              const on = form.products.includes(p.id);
              return (
                <button key={p.id} type="button" onClick={() => toggleProduct(p.id)} aria-pressed={on}
                  className={cn("flex items-center justify-between gap-2 rounded-lg border-2 px-3 py-2.5 text-left transition-colors",
                    on ? "border-primary bg-primary/10" : "border-border hover:border-primary/50")}>
                  <span className="min-w-0">
                    <span className="block truncate text-[0.88rem] font-bold">{p.name}</span>
                    <span className="block text-[0.72rem] text-muted-foreground">{catName(p.categoryId)} · {formatCurrency(p.price)}</span>
                  </span>
                  <span className={cn("grid size-5 shrink-0 place-items-center rounded border-2", on ? "border-primary bg-primary text-primary-foreground" : "border-border")}>
                    {on && <Check className="size-3.5" strokeWidth={3} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-border bg-card p-5">
        <h2 className="mb-3 font-display text-base font-bold">Regras</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Valor mínimo do pedido (R$)" hint="Só produtos, sem taxa de entrega.">
            <input className={inputCls} value={form.min} onChange={(e) => set("min", e.target.value.replace(/[^\d,.]/g, ""))} inputMode="decimal" />
          </Field>
          <Field label="Selos por cartão" hint="Mudar afeta quem está juntando agora.">
            <input className={inputCls} value={form.per} onChange={(e) => set("per", e.target.value.replace(/\D/g, ""))} inputMode="numeric" />
          </Field>
          <Field label="Indicações para o desconto">
            <input className={inputCls} value={form.goalA} onChange={(e) => set("goalA", e.target.value.replace(/\D/g, ""))} inputMode="numeric" />
          </Field>
          <Field label="Desconto (%)">
            <input className={inputCls} value={form.pct} onChange={(e) => set("pct", e.target.value.replace(/[^\d,.]/g, ""))} inputMode="decimal" />
          </Field>
          <Field label="Indicações para o hambúrguer grátis">
            <input className={inputCls} value={form.goalB} onChange={(e) => set("goalB", e.target.value.replace(/\D/g, ""))} inputMode="numeric" />
          </Field>
          <Field label="Validade dos prêmios (dias)" hint="Vazio = não expira.">
            <input className={inputCls} value={form.validity} onChange={(e) => set("validity", e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="Sem validade" />
          </Field>
          <Field label="Indicações por dia antes de revisar" hint="Acima disso a indicação vai para “Em análise”.">
            <input className={inputCls} value={form.review} onChange={(e) => set("review", e.target.value.replace(/\D/g, ""))} inputMode="numeric" />
          </Field>
        </div>
      </section>

      {msg && (msg.ok
        ? <p className="rounded-md bg-emerald-500/10 px-3 py-2 text-sm font-semibold text-emerald-300">{msg.text}</p>
        : <ErrorMsg>{msg.text}</ErrorMsg>)}
      <button type="button" onClick={save} disabled={busy}
        className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-primary px-6 font-bold text-primary-foreground hover:bg-brand-yellow-soft disabled:opacity-50 sm:self-start">
        {busy && <Loader2 className="size-4 animate-spin" />} Salvar ajustes
      </button>
    </div>
  );
}
