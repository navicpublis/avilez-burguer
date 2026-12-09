import { useCallback, useEffect, useState, type ReactNode } from "react";
import { X, Copy, Check, MessageCircle, Plus, Lock, Trash2, ChevronDown, Gift, Users, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import { ClubStamps } from "@/components/club/ClubStamps";
import { copyText, referralLink } from "@/services/club";
import {
  fetchClubMember, removeClubStamp, addClubStamp, deleteClubMember, setClubMemberStatus,
  cancelClubReward, reviewClubReferral,
  CHANNEL_LABEL, EVENT_LABEL, FLAG_LABEL, REFERRAL_LABEL, REWARD_SOURCE_LABEL, REWARD_STATUS_LABEL, rewardLabel,
  type ClubMemberDetail, type ReferralStatus,
} from "@/services/club-admin";
import { ClubActionConfirm, type PendingAction } from "./ClubConfirm";

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "—";

export function fmtPhone(raw: string): string {
  let d = String(raw ?? "").replace(/\D/g, "");
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return raw || "—";
}

export function waLink(phoneKey: string, text = ""): string {
  const d = String(phoneKey ?? "").replace(/\D/g, "");
  return `https://wa.me/55${d}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

const REF_TONE: Record<ReferralStatus, string> = {
  valida: "bg-emerald-500/15 text-emerald-300",
  pendente: "bg-secondary text-muted-foreground",
  em_analise: "bg-amber-500/15 text-amber-300",
  recusada: "bg-red-500/15 text-red-300",
};

export function ReferralBadge({ status }: { status: ReferralStatus }) {
  return <span className={cn("inline-flex rounded-full px-2 py-0.5 text-[0.7rem] font-bold", REF_TONE[status])}>{REFERRAL_LABEL[status]}</span>;
}

export function CopyLinkButton({ code, className, compact }: { code: string; className?: string; compact?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" onClick={async (e) => {
        e.stopPropagation();
        if (await copyText(referralLink(code))) { setDone(true); window.setTimeout(() => setDone(false), 1600); }
      }}
      title={referralLink(code)}
      className={cn("inline-flex items-center justify-center gap-1.5 rounded-lg border border-border font-bold transition-colors hover:border-primary active:scale-[0.98]",
        compact ? "h-9 px-3 text-[0.78rem]" : "h-10 px-3.5 text-[0.85rem]", className)}>
      {done ? <Check className="size-4 text-emerald-400" /> : <Copy className="size-4" />}
      {done ? "Copiado!" : compact ? "Link" : "Copiar link de indicação"}
    </button>
  );
}

function Section({ title, icon, children, right }: { title: string; icon?: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-background/40 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-display text-[0.95rem] font-bold">{icon}{title}</h3>
        {right}
      </div>
      {children}
    </section>
  );
}

function Collapse({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-border pt-3">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between text-[0.82rem] font-semibold text-muted-foreground hover:text-foreground">
        {label} <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

const smallBtn = "inline-flex h-8 items-center justify-center rounded-md border border-border px-2.5 text-[0.75rem] font-bold transition-colors hover:border-primary disabled:opacity-50";
const smallDanger = "inline-flex h-8 items-center justify-center rounded-md border border-red-500/40 px-2.5 text-[0.75rem] font-bold text-red-300 transition-colors hover:bg-red-500/10";

/** Ficha de uma pessoa do Clube: tudo do cartão e das indicações + ações do admin. */
export function ClubMemberDrawer({
  customerId, onClose, onChanged, onOpenMember,
}: {
  customerId: string;
  onClose: () => void;
  /** algo mudou (atualiza lista/contadores) */
  onChanged: () => void;
  /** abrir outra pessoa (ex.: quem indicou) */
  onOpenMember: (id: string) => void;
}) {
  const [data, setData] = useState<ClubMemberDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<PendingAction | null>(null);
  const [actionId, setActionId] = useState(0);

  const load = useCallback(async () => {
    const r = await fetchClubMember(customerId);
    if (r.ok) { setData(r.data); setError(null); } else setError(r.error);
    setLoading(false);
  }, [customerId]);

  useEffect(() => { setLoading(true); setData(null); void load(); }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !action) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, action]);

  const ask = (a: PendingAction) => { setActionId((n) => n + 1); setAction(a); };
  const after = () => { void load(); onChanged(); };

  const m = data;
  const current = m ? m.stampList.filter((s) => s.current) : [];
  const history = m ? m.stampList : [];
  const nextGoal = m ? (m.referralsValid < m.goalDiscount ? m.goalDiscount : m.referralsValid < m.goalBurger ? m.goalBurger : null) : null;

  return (
    <div className="fixed inset-0 z-[70] flex justify-end bg-black/60" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Pessoa do Clube"
        className="flex h-full w-full max-w-[560px] flex-col border-l border-border bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="text-[0.7rem] font-bold uppercase tracking-wider text-muted-foreground">Clube Avilez</div>
            <h2 className="truncate font-condensed text-[1.9rem] uppercase leading-none">{m?.name ?? "…"}</h2>
            {m && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.82rem] text-muted-foreground">
                <a href={waLink(m.phoneKey)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-foreground hover:text-primary">
                  <MessageCircle className="size-3.5" /> {fmtPhone(m.phoneKey)}
                </a>
                <span>Código <b className="text-foreground">{m.code}</b></span>
                {m.status === "bloqueado" && <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[0.7rem] font-bold text-red-300">Bloqueado</span>}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="grid size-10 shrink-0 place-items-center rounded-lg border border-border hover:border-primary">
            <X className="size-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Carregando…</div>
          ) : error || !m ? (
            <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">{error ?? "Não encontrado."}</p>
          ) : (
            <div className="flex flex-col gap-4">
              {/* ações */}
              <div className="grid grid-cols-2 gap-2">
                <CopyLinkButton code={m.code} className="col-span-2" />
                <button type="button" className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-border text-[0.85rem] font-bold hover:border-primary disabled:opacity-50"
                  disabled={m.status !== "ativo"}
                  onClick={() => ask({
                    title: "Lançar selo", confirmLabel: "Lançar selo",
                    body: <>Adiciona <b>1 selo</b> no cartão de {m.name} (ex.: compra no balcão sem telefone).</>,
                    reason: { label: "Motivo", placeholder: "Ex.: compra no balcão dia 08/12" }, reasonRequired: true,
                    run: (r) => addClubStamp(m.customerId, r),
                  })}>
                  <Plus className="size-4" /> Lançar selo
                </button>
                <button type="button" className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-border text-[0.85rem] font-bold hover:border-primary"
                  onClick={() => ask(m.status === "ativo" ? {
                    title: "Bloquear no Clube", confirmLabel: "Bloquear", danger: true,
                    body: <>{m.name} para de ganhar selos e não consegue usar prêmios até ser desbloqueado. Nada é apagado.</>,
                    reason: { label: "Motivo", placeholder: "Ex.: suspeita de fraude" }, reasonRequired: true,
                    run: (r) => setClubMemberStatus(m.customerId, "bloqueado", r),
                  } : {
                    title: "Desbloquear", confirmLabel: "Desbloquear",
                    body: <>{m.name} volta a ganhar selos e usar prêmios.</>,
                    run: () => setClubMemberStatus(m.customerId, "ativo", null),
                  })}>
                  <Lock className="size-4" /> {m.status === "ativo" ? "Bloquear" : "Desbloquear"}
                </button>
              </div>
              {m.status === "bloqueado" && m.statusReason && (
                <p className="rounded-md bg-red-500/10 px-3 py-2 text-[0.82rem] text-red-300">Bloqueado: {m.statusReason}</p>
              )}

              {/* fidelidade */}
              <Section title="Cartão fidelidade" right={<span className="text-[0.78rem] font-bold text-muted-foreground">Cartão {m.cycleNumber}</span>}>
                <ClubStamps filled={Math.min(m.stamps, m.stampsPerCycle)} total={m.stampsPerCycle} />
                <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
                  <div className="font-display text-2xl font-extrabold">{m.stamps}<span className="text-base text-muted-foreground">/{m.stampsPerCycle}</span></div>
                  <div className="text-[0.82rem] text-muted-foreground">{m.cyclesCompleted} cartão(ões) completo(s) · {m.ordersCount} pedido(s) no total</div>
                </div>
                {current.length > 0 && (
                  <ul className="mt-3 flex flex-col divide-y divide-border rounded-lg border border-border">
                    {current.map((s) => (
                      <li key={s.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[0.82rem]">
                        <div className="min-w-0">
                          <div className="font-semibold">{s.orderNumber ? `Pedido ${s.orderNumber}` : "Selo lançado à mão"}</div>
                          <div className="truncate text-[0.74rem] text-muted-foreground">
                            {CHANNEL_LABEL[s.channel] ?? s.channel} · {fmtDateTime(s.createdAt)}{s.value > 0 ? ` · ${formatCurrency(s.value)}` : ""}{s.note ? ` · ${s.note}` : ""}
                          </div>
                        </div>
                        <button type="button" className={smallDanger} onClick={() => ask({
                          title: "Retirar selo", confirmLabel: "Retirar selo", danger: true,
                          body: <>O selo {s.orderNumber ? `do pedido ${s.orderNumber}` : "lançado à mão"} sai do cartão de {m.name}. O pedido não muda.</>,
                          reason: { label: "Motivo", placeholder: "Ex.: pedido devolvido" }, reasonRequired: true,
                          run: (r) => removeClubStamp(s.id, r),
                        })}>Retirar</button>
                      </li>
                    ))}
                  </ul>
                )}
                {history.length > 0 && (
                  <Collapse label={`Todos os selos (${history.length})`}>
                    <ul className="flex flex-col gap-1.5 text-[0.78rem]">
                      {history.map((s) => (
                        <li key={s.id} className="flex items-start justify-between gap-2">
                          <span className={cn(s.status === "estornado" && "text-muted-foreground line-through")}>
                            {s.orderNumber ?? "À mão"} · {CHANNEL_LABEL[s.channel] ?? s.channel} · {fmtDate(s.createdAt)}
                            {s.cycleNumber ? ` · cartão ${s.cycleNumber}` : ""}
                          </span>
                          {s.status === "valido" && !s.current && s.cycleNumber ? (
                            <button type="button" className={smallDanger} onClick={() => ask({
                              title: "Retirar selo", confirmLabel: "Retirar selo", danger: true,
                              body: <>Esse selo é do cartão {s.cycleNumber} (já completo). Se o prêmio desse cartão ainda não foi usado, ele é cancelado e os outros selos voltam pro cartão atual.</>,
                              reason: { label: "Motivo" }, reasonRequired: true,
                              run: (r) => removeClubStamp(s.id, r),
                            })}>Retirar</button>
                          ) : s.status === "estornado" ? (
                            <span className="shrink-0 text-right text-[0.72rem] text-muted-foreground">{s.revokeReason ?? "estornado"}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </Collapse>
                )}
              </Section>

              {/* prêmios */}
              <Section title="Prêmios" icon={<Gift className="size-4 text-primary" />}>
                {m.rewards.length === 0 ? (
                  <p className="text-[0.85rem] text-muted-foreground">Nenhum prêmio ainda.</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {m.rewards.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
                        <div className="min-w-0 text-[0.82rem]">
                          <div className="font-semibold">{rewardLabel(r)}</div>
                          <div className="text-[0.74rem] text-muted-foreground">
                            {REWARD_SOURCE_LABEL[r.source]} · {REWARD_STATUS_LABEL[r.status]}
                            {r.redeemedOrderNumber ? ` no pedido ${r.redeemedOrderNumber}` : ""}
                            {r.discountAmount ? ` (${formatCurrency(r.discountAmount)})` : ""}
                            {r.status === "cancelada" && r.cancelReason ? ` · ${r.cancelReason}` : ""}
                          </div>
                        </div>
                        {(r.status === "disponivel" || r.status === "expirada") && (
                          <button type="button" className={smallDanger} onClick={() => ask({
                            title: "Cancelar prêmio", confirmLabel: "Cancelar prêmio", danger: true,
                            body: <>{rewardLabel(r)} de {m.name} deixa de valer.</>,
                            reason: { label: "Motivo" }, reasonRequired: true,
                            run: (why) => cancelClubReward(r.id, why),
                          })}>Cancelar</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              {/* indique e ganhe */}
              <Section title="Indique e ganhe" icon={<Users className="size-4 text-primary" />}
                right={<CopyLinkButton code={m.code} compact />}>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-secondary p-3"><div className="font-display text-2xl font-extrabold text-primary">{m.referralsValid}</div><div className="text-[0.75rem] text-muted-foreground">Válidas</div></div>
                  <div className="rounded-lg bg-secondary p-3"><div className="font-display text-2xl font-extrabold">{m.referralsPending}</div><div className="text-[0.75rem] text-muted-foreground">Pendentes / em análise</div></div>
                </div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (m.referralsValid / m.goalBurger) * 100)}%` }} />
                </div>
                <p className="mt-1.5 text-[0.78rem] text-muted-foreground">
                  {nextGoal ? `Faltam ${nextGoal - m.referralsValid} para ${nextGoal === m.goalDiscount ? `${m.discountPct}% de desconto` : "o hambúrguer grátis"}.` : "Bateu as duas metas."}
                  {" "}Metas: {m.goalDiscount} = {m.discountPct}% · {m.goalBurger} = hambúrguer.
                </p>
                {m.referredBy && (
                  <p className="mt-2 text-[0.8rem] text-muted-foreground">
                    Foi indicado(a) por{" "}
                    <button type="button" className="font-semibold text-primary underline" onClick={() => onOpenMember(m.referredBy!.customerId)}>{m.referredBy.name}</button>{" "}
                    · <ReferralBadge status={m.referredBy.status} />
                  </p>
                )}
                {m.referrals.length > 0 && (
                  <ul className="mt-3 flex flex-col gap-2">
                    {m.referrals.map((r) => (
                      <li key={r.id} className="rounded-lg border border-border px-3 py-2 text-[0.82rem]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="min-w-0 truncate font-semibold">{r.name}</span>
                          <ReferralBadge status={r.status} />
                        </div>
                        <div className="mt-0.5 text-[0.74rem] text-muted-foreground">
                          {fmtPhone(r.phone)} · {fmtDate(r.createdAt)}
                          {r.validatedOrderNumber ? ` · validou no ${r.validatedOrderNumber}` : r.firstOrderNumber ? ` · 1º pedido ${r.firstOrderNumber}` : ""}
                        </div>
                        {r.flags.length > 0 && <div className="mt-1 text-[0.74rem] text-amber-300">{r.flags.map((f) => FLAG_LABEL[f] ?? f).join(" · ")}</div>}
                        {r.status === "recusada" && r.reason && <div className="mt-1 text-[0.74rem] text-red-300">{r.reason}</div>}
                        {r.status !== "recusada" && (
                          <div className="mt-2 flex gap-2">
                            {r.status === "em_analise" && (
                              <button type="button" className={smallBtn} onClick={() => ask({
                                title: "Aprovar indicação", confirmLabel: "Aprovar",
                                body: <>A indicação de {r.name} passa a contar para {m.name}.</>,
                                run: () => reviewClubReferral(r.id, true, null),
                              })}>Aprovar</button>
                            )}
                            <button type="button" className={smallDanger} onClick={() => ask({
                              title: "Recusar indicação", confirmLabel: "Recusar", danger: true,
                              body: <>A indicação de {r.name} deixa de contar para {m.name}.</>,
                              reason: { label: "Motivo" }, reasonRequired: true,
                              run: (why) => reviewClubReferral(r.id, false, why),
                            })}>Recusar</button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              {/* histórico */}
              <Section title="Histórico">
                <p className="text-[0.8rem] text-muted-foreground">
                  No Clube desde {fmtDate(m.joinedAt)}{m.joinedChannel ? ` (${CHANNEL_LABEL[m.joinedChannel] ?? m.joinedChannel})` : ""}.
                </p>
                {m.events.length > 0 && (
                  <Collapse label={`Últimos ${m.events.length} acontecimentos`}>
                    <ul className="flex flex-col gap-1.5 text-[0.78rem]">
                      {m.events.map((e, i) => (
                        <li key={i} className="flex justify-between gap-3">
                          <span>
                            {EVENT_LABEL[e.kind] ?? e.kind.replace(/_/g, " ")}
                            {typeof e.details?.motivo === "string" && e.details.motivo ? <span className="text-muted-foreground"> · {String(e.details.motivo)}</span> : null}
                            {e.actorName ? <span className="text-muted-foreground"> · {e.actorName}</span> : null}
                          </span>
                          <span className="shrink-0 text-muted-foreground">{fmtDateTime(e.createdAt)}</span>
                        </li>
                      ))}
                    </ul>
                  </Collapse>
                )}
              </Section>

              {/* excluir */}
              <button type="button" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-red-500/40 text-sm font-bold text-red-300 transition-colors hover:bg-red-500/10"
                onClick={() => ask({
                  title: "Excluir do Clube", confirmLabel: "Excluir", danger: true,
                  body: <>
                    Apaga o cartão, os selos, os prêmios e as indicações de <b>{m.name}</b>. Quem foi indicado por ela(e) deixa de contar.
                    <br /><br />O cadastro de cliente e os pedidos <b>não</b> são apagados. Se comprar de novo, entra no Clube do zero.
                  </>,
                  reason: { label: "Motivo", placeholder: "Ex.: pediu para sair" }, reasonRequired: true,
                  run: async (r) => {
                    const res = await deleteClubMember(m.customerId, r);
                    if (res.ok) { onChanged(); onClose(); }
                    return res;
                  },
                })}>
                <Trash2 className="size-4" /> Excluir do Clube
              </button>
            </div>
          )}
        </div>
      </aside>

      <div onClick={(e) => e.stopPropagation()}>
        <ClubActionConfirm key={actionId} action={action} onClose={() => setAction(null)} onDone={after} />
      </div>
    </div>
  );
}
