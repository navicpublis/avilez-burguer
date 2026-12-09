import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, Gift, Loader2, LogOut, Users } from "lucide-react";

import { cn } from "@/lib/utils";
import { Container } from "@/components/ui";
import logoWhite from "@/assets/logo-white.png";
import { ClubStamps, BurgerGlyph } from "@/components/club/ClubStamps";
import { ClubShare } from "@/components/club/ClubShare";
import { ClubIdentify } from "@/components/club/ClubIdentify";
import { useClubInfo, useClubPortal, usePendingReward, invalidateClubPortal } from "@/hooks/use-club";
import { useShop } from "@/store/shop-context";
import { findProduct } from "@/services/catalog-menu";
import { chooseClubReward } from "@/services/club-db";
import {
  clubErrorMessage, getClubToken, getSeenStamps, money, orList, rewardOrigin, rewardTitle, setClubToken, setPendingReward, setSeenStamps,
  type ClubPortal, type ClubProgramInfo, type ClubReward,
} from "@/services/club";

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "";

/**
 * /clube — página do Clube Avilez (mobile first).
 *   • Meu Cartão Fidelidade   • Indique e Ganhe
 * Sem identificação: explica o programa e oferece o acesso seguro
 * (WhatsApp + nº de um pedido concluído + valor). Nunca mostra dados fictícios.
 */
export function ClubPage() {
  const { info, ready } = useClubInfo();
  const { token, portal, loading, error, reload } = useClubPortal();

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 pt-safe backdrop-blur">
        <Container>
          <div className="flex h-14 items-center justify-between gap-3">
            <a href="/" className="inline-flex items-center gap-1 text-sm font-semibold text-muted-foreground transition-colors hover:text-foreground">
              <ChevronLeft className="size-4" /> Cardápio
            </a>
            <a href="/" aria-label="Avilez Burguer — início" className="inline-flex rounded-sm transition-opacity hover:opacity-85">
              <img src={logoWhite} alt="Avilez Burguer" width={280} height={189} className="block h-8 w-auto object-contain" />
            </a>
            <span className="w-[4.5rem]" />
          </div>
        </Container>
      </header>

      {/* título */}
      <section className="bg-[#fdbe0a] text-brand-ink">
        <Container className="max-w-2xl py-7">
          <p className="text-[0.72rem] font-extrabold uppercase tracking-[0.18em]">Fidelidade + Indicação</p>
          <h1 className="mt-1 font-condensed text-[2.9rem] uppercase leading-[0.9] [transform:skewX(-4deg)] [transform-origin:left] sm:text-6xl">Clube Avilez</h1>
          <p className="mt-2 max-w-[34ch] text-[0.95rem] font-medium text-brand-ink/80">Junte selos, indique amigos e coma por nossa conta.</p>
        </Container>
      </section>

      <Container className="max-w-2xl py-6 pb-28">
        {!ready ? (
          <Loading />
        ) : !info ? (
          <Card><p className="text-center text-muted-foreground">O Clube Avilez começa em breve. Fique de olho!</p></Card>
        ) : token && portal ? (
          <Member portal={portal} info={info} onChanged={reload} />
        ) : token && loading ? (
          <Loading />
        ) : token && error ? (
          <Card>
            <p className="text-center text-sm text-muted-foreground">{clubErrorMessage(error)}</p>
            <button type="button" onClick={reload} className="mx-auto mt-3 block text-sm font-bold text-primary underline">Tentar de novo</button>
          </Card>
        ) : (
          <Visitor info={info} />
        )}
      </Container>
    </div>
  );
}

/* ───────────────────────────── visitante ───────────────────────────── */

function Visitor({ info }: { info: ClubProgramInfo }) {
  const burgers = orList(info.rewardProducts.map((p) => p.name)) || "um dos nossos hambúrgueres";
  function goToForm() {
    document.getElementById("entrar")?.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => document.getElementById("club-name")?.focus({ preventScroll: true }), 350);
  }
  return (
    <div className="flex flex-col gap-5">
      <Section id="entrar" title="Entre no Clube">
        <p className="-mt-1 mb-4 text-[0.92rem] text-muted-foreground">
          Veja seu cartão fidelidade e pegue seu link de indicação. É grátis e não precisa de senha.
        </p>
        <ClubIdentify onDone={() => invalidateClubPortal()} />
      </Section>

      <Section id="cartao" title="Meu Cartão Fidelidade">
        <ClubStamps filled={0} total={info.stampsPerCycle} />
        <p className="mt-4 text-[0.92rem] text-muted-foreground">
          Cada pedido a partir de <b className="text-foreground">{money(info.minOrderValue)}</b> vale <b className="text-foreground">1 selo</b>.
          Com {info.stampsPerCycle} selos você ganha <b className="text-foreground">{burgers}</b> grátis. Vale no site e no balcão.
        </p>
      </Section>

      <Section id="indique" title="Indique e Ganhe">
        <ReferralRules info={info} />
        <button type="button" onClick={goToForm} className="mt-4 flex h-12 w-full items-center justify-center rounded-lg bg-primary font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft">
          Pegar meu link de indicação
        </button>
      </Section>
    </div>
  );
}

/* ───────────────────────────── participante ───────────────────────────── */

function Member({ portal, info, onChanged }: { portal: ClubPortal; info: ClubProgramInfo; onChanged: () => void }) {
  const total = portal.stampsPerCycle;
  const filled = Math.min(portal.stamps, total);
  const left = Math.max(0, total - filled);
  const available = portal.rewards.filter((r) => r.status === "disponivel");
  const burgerReady = available.filter((r) => r.kind === "hamburguer_gratis" && r.source === "fidelidade");

  // anima só os selos conquistados desde a última visita
  const [animateFrom] = useState<number | null>(() => {
    const seen = getSeenStamps();
    return filled > seen ? seen : null;
  });
  useEffect(() => { setSeenStamps(filled); }, [filled]);

  function logout() {
    setClubToken(null);
    invalidateClubPortal();
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[0.78rem] font-bold uppercase tracking-wider text-muted-foreground">Olá{portal.firstName ? "," : ""}</div>
          <div className="font-display text-2xl font-extrabold">{portal.firstName || "cliente Avilez"}</div>
        </div>
        <button type="button" onClick={logout} className="inline-flex items-center gap-1 text-[0.8rem] font-semibold text-muted-foreground hover:text-foreground">
          <LogOut className="size-3.5" /> Não é você?
        </button>
      </div>

      {portal.status === "bloqueado" && (
        <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">Seu Clube está em revisão. Fale com a Avilez pelo WhatsApp.</p>
      )}

      {burgerReady.map((r) => (
        <BurgerWon key={r.id} reward={r} portal={portal} onChanged={onChanged} />
      ))}

      <Section id="cartao" title="Meu Cartão Fidelidade" aside={`Cartão ${portal.cycleNumber}`}>
        <ClubStamps filled={filled} total={total} animateFrom={animateFrom} />
        <div className="mt-4 flex items-baseline justify-between gap-3">
          <span className="font-display text-3xl font-extrabold">{filled}<span className="text-lg text-muted-foreground">/{total}</span></span>
          <span className="text-right text-[0.9rem] text-muted-foreground">
            {left === 0 ? "Cartão completo!" : <>{left === 1 ? "Falta" : "Faltam"} <b className="text-foreground">{left}</b> {left === 1 ? "selo" : "selos"} para seu hambúrguer grátis</>}
          </span>
        </div>
        <p className="mt-3 text-[0.78rem] text-muted-foreground">
          1 selo por pedido a partir de {money(info.minOrderValue)} em produtos, liberado quando o pedido é pago e concluído. Vale no site e no balcão.
        </p>
        {portal.cycles.length > 0 && <CyclesHistory portal={portal} />}
      </Section>

      {available.filter((r) => !burgerReady.includes(r)).length > 0 && (
        <Section title="Recompensas disponíveis">
          <div className="flex flex-col gap-2.5">
            {available.filter((r) => !burgerReady.includes(r)).map((r) => (
              <RewardRow key={r.id} reward={r} portal={portal} onChanged={onChanged} />
            ))}
          </div>
        </Section>
      )}

      <Section id="indique" title="Indique e Ganhe">
        <ClubShare code={portal.referralCode} />
        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <Stat label="Indicações válidas" value={portal.referralsValid} highlight />
          <Stat label="Pendentes" value={portal.referralsPending} />
        </div>
        <ReferralProgress valid={portal.referralsValid} goalA={portal.goalDiscount} goalB={portal.goalBurger} pct={portal.discountPct} />
        <div className="mt-4"><ReferralRules info={info} /></div>
        {portal.referrals.length > 0 && <ReferralList portal={portal} />}
      </Section>

      <ReceiptHelp />
    </div>
  );
}

/** "VOCÊ CONQUISTOU SEU HAMBÚRGUER GRÁTIS!" + escolha + usar no próximo pedido. */
function BurgerWon({ reward, portal, onChanged }: { reward: ClubReward; portal: ClubPortal; onChanged: () => void }) {
  return (
    <div className="overflow-hidden rounded-2xl border-2 border-primary bg-primary text-brand-ink">
      <div className="flex items-center gap-3 px-5 pt-5">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-brand-ink text-[#fdbe0a]"><BurgerGlyph className="size-7" /></span>
        <h2 className="font-condensed text-[1.7rem] uppercase leading-[0.95]">Você conquistou seu hambúrguer grátis!</h2>
      </div>
      <div className="px-5 pb-5 pt-4">
        <RewardChooser reward={reward} portal={portal} onChanged={onChanged} tone="ink" />
      </div>
    </div>
  );
}

function RewardRow({ reward, portal, onChanged }: { reward: ClubReward; portal: ClubPortal; onChanged: () => void }) {
  return (
    <div className="rounded-xl border border-border bg-secondary p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-brand-ink"><Gift className="size-5" /></span>
        <div className="min-w-0">
          <div className="font-display font-bold">{rewardTitle(reward)}</div>
          <div className="text-[0.78rem] text-muted-foreground">{rewardOrigin(reward)}{reward.expiresAt ? ` · válida até ${fmtDate(reward.expiresAt)}` : ""}</div>
        </div>
      </div>
      <div className="mt-3"><RewardChooser reward={reward} portal={portal} onChanged={onChanged} tone="dark" /></div>
    </div>
  );
}

/** Escolha do hambúrguer (quando é o caso) + "Usar no próximo pedido". */
function RewardChooser({ reward, portal, onChanged, tone }: { reward: ClubReward; portal: ClubPortal; onChanged: () => void; tone: "ink" | "dark" }) {
  const { addItems, openCart } = useShop();
  const pending = usePendingReward();
  const isBurger = reward.kind === "hamburguer_gratis";
  const [choice, setChoice] = useState<string | null>(reward.chosenProductId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = pending?.rewardId === reward.id;
  const products = portal.rewardProducts;

  async function use() {
    setError(null);
    if (isBurger) {
      if (!choice) return setError("Escolha seu prêmio.");
      setBusy(true);
      try {
        const token = getClubToken() ?? "";
        if (choice !== reward.chosenProductId) await chooseClubReward(token, reward.id, choice);
        const p = findProduct(choice);
        if (!p) throw new Error("Hambúrguer indisponível no cardápio agora.");
        addItems(choice, [{ addons: [], obs: "" }]);
        setPendingReward({ rewardId: reward.id, kind: reward.kind, productId: choice, label: `${p.name} grátis` });
        invalidateClubPortal();
        onChanged();
        openCart();
      } catch (e) {
        setError(e instanceof Error && !/CLUBE_/.test(e.message) ? e.message : clubErrorMessage(e));
      } finally {
        setBusy(false);
      }
    } else {
      setPendingReward({ rewardId: reward.id, kind: reward.kind, productId: null, label: rewardTitle(reward) });
      window.location.href = "/";
    }
  }

  const ink = tone === "ink";
  return (
    <div className="flex flex-col gap-3">
      {isBurger && (
        <div className={cn("grid gap-2", products.length > 2 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-2")} role="radiogroup" aria-label="Escolha seu prêmio">
          {products.map((p) => {
            const on = choice === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => setChoice(p.id)}
                className={cn(
                  "min-h-[3.25rem] rounded-lg border-2 px-3 py-2 text-left text-[0.9rem] font-bold leading-tight transition-colors",
                  ink
                    ? on ? "border-brand-ink bg-brand-ink text-[#fdbe0a]" : "border-brand-ink/30 text-brand-ink hover:border-brand-ink"
                    : on ? "border-primary bg-primary/10 text-foreground" : "border-border text-foreground hover:border-primary/60",
                )}
              >
                {p.name}
              </button>
            );
          })}
        </div>
      )}
      {error && <p className={cn("text-[0.82rem] font-semibold", ink ? "text-red-800" : "text-red-300")}>{error}</p>}
      <button
        type="button"
        onClick={use}
        disabled={busy}
        className={cn(
          "inline-flex h-12 items-center justify-center gap-2 rounded-lg font-bold transition-colors active:scale-[0.99] disabled:opacity-60",
          ink ? "bg-brand-ink text-[#fdbe0a] hover:bg-black" : "bg-primary text-primary-foreground hover:bg-brand-yellow-soft",
        )}
      >
        {busy ? <Loader2 className="size-5 animate-spin" /> : selected ? "Separada para o próximo pedido ✓" : "Usar no próximo pedido"}
      </button>
      <p className={cn("text-[0.76rem]", ink ? "text-brand-ink/75" : "text-muted-foreground")}>
        No balcão: é só informar seu WhatsApp ao atendente. Vale uma única vez.
      </p>
    </div>
  );
}

function CyclesHistory({ portal }: { portal: ClubPortal }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-4 border-t border-border pt-3">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between text-[0.85rem] font-semibold text-muted-foreground hover:text-foreground">
        Cartões anteriores ({portal.cycles.length})
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="mt-2 flex flex-col divide-y divide-border text-[0.85rem]">
          {portal.cycles.map((c) => (
            <li key={c.number} className="flex items-center justify-between gap-3 py-2">
              <span>Cartão {c.number} <span className="text-muted-foreground">· completo em {fmtDate(c.completedAt)}</span></span>
              <span className="shrink-0 text-right text-[0.78rem] text-muted-foreground">
                {c.rewardStatus === "resgatada" ? `${c.product ?? "Hambúrguer"} resgatado` : c.rewardStatus === "disponivel" ? "Prêmio disponível" : c.rewardStatus === "expirada" ? "Prêmio expirado" : "—"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReferralProgress({ valid, goalA, goalB, pct }: { valid: number; goalA: number; goalB: number; pct: number }) {
  const ratio = Math.min(1, valid / goalB);
  const next = valid < goalA ? goalA : valid < goalB ? goalB : null;
  return (
    <div className="mt-4">
      <div className="relative h-2.5 rounded-full bg-secondary">
        <div className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width] duration-700 ease-out" style={{ width: `${ratio * 100}%` }} />
        <span className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background" style={{ left: `${(goalA / goalB) * 100}%`, background: valid >= goalA ? "hsl(var(--primary))" : "hsl(var(--muted))" }} />
      </div>
      <div className="relative mt-1.5 h-4 text-[0.72rem] text-muted-foreground">
        <span className="absolute -translate-x-1/2" style={{ left: `${(goalA / goalB) * 100}%` }}>{goalA} · {pct}%</span>
        <span className="absolute right-0">{goalB} · hambúrguer</span>
      </div>
      <p className="mt-2 text-[0.85rem] text-muted-foreground">
        {next ? <>{next - valid === 1 ? "Falta" : "Faltam"} <b className="text-foreground">{next - valid}</b> {next - valid === 1 ? "amigo" : "amigos"} para {next === goalA ? `os ${pct}% de desconto` : "o hambúrguer grátis"}.</> : "Você bateu as duas metas. Valeu demais!"}
      </p>
    </div>
  );
}

function ReferralRules({ info }: { info: ClubProgramInfo }) {
  const burgers = orList(info.rewardProducts.map((p) => p.name)) || "um dos nossos hambúrgueres";
  return (
    <ul className="flex flex-col gap-2 text-[0.9rem]">
      <li className="flex gap-2.5"><Users className="mt-0.5 size-4 shrink-0 text-primary" /><span><b>{info.goalDiscount} amigos</b> que fizerem o primeiro pedido válido = <b className="text-primary">{info.discountPct}% de desconto</b>.</span></li>
      <li className="flex gap-2.5"><Users className="mt-0.5 size-4 shrink-0 text-primary" /><span><b>{info.goalBurger} amigos</b> que fizerem o primeiro pedido válido = <b className="text-primary">1 hambúrguer grátis</b>.</span></li>
      <li className="text-[0.8rem] text-muted-foreground">No prêmio de hambúrguer grátis você escolhe: {burgers}. Vale o primeiro pedido de um cliente novo, a partir de {money(info.minOrderValue)}, pago e concluído.</li>
    </ul>
  );
}

function ReferralList({ portal }: { portal: ClubPortal }) {
  const [open, setOpen] = useState(false);
  const label: Record<string, string> = { valida: "válida", pendente: "aguardando 1º pedido", em_analise: "em análise", recusada: "não validada" };
  return (
    <div className="mt-4 border-t border-border pt-3">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-between text-[0.85rem] font-semibold text-muted-foreground hover:text-foreground">
        Minhas indicações ({portal.referrals.length})
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="mt-2 flex flex-col divide-y divide-border text-[0.85rem]">
          {portal.referrals.map((r, i) => (
            <li key={i} className="flex items-center justify-between py-2">
              <span>{r.name}</span>
              <span className={cn("text-[0.78rem]", r.status === "valida" ? "text-emerald-400" : "text-muted-foreground")}>{label[r.status] ?? r.status}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReceiptHelp() {
  return (
    <p className="text-center text-[0.78rem] text-muted-foreground">
      Dúvidas sobre selos ou recompensas? Fale com a gente pelo WhatsApp.
    </p>
  );
}

/* ───────────────────────────── peças ───────────────────────────── */

function Section({ id, title, aside, children }: { id?: string; title: string; aside?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 rounded-2xl border border-border bg-card p-5">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="font-condensed text-[1.6rem] uppercase leading-none">{title}</h2>
        {aside && <span className="text-[0.75rem] font-bold uppercase tracking-wider text-muted-foreground">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-2xl border border-border bg-card p-6">{children}</div>;
}

function Stat({ label, value, highlight }: { label: string; value: number; highlight?: boolean }) {
  return (
    <div className="rounded-xl bg-secondary px-3.5 py-3">
      <div className={cn("font-display text-2xl font-extrabold", highlight && "text-primary")}>{value}</div>
      <div className="text-[0.75rem] text-muted-foreground">{label}</div>
    </div>
  );
}

function Loading() {
  return <div className="flex justify-center py-16 text-muted-foreground"><Loader2 className="size-6 animate-spin" /></div>;
}
