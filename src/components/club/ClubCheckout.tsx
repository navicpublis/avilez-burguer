import { useEffect, useMemo } from "react";
import { Check, Plus } from "lucide-react";

import { cn } from "@/lib/utils";
import { findProduct } from "@/services/catalog-menu";
import { money, rewardOrigin, rewardTitle, type ClubReward } from "@/services/club";
import { useClubInfo, useClubPortal, usePendingReward } from "@/hooks/use-club";
import { useShop } from "@/store/shop-context";
import { ClubShare } from "./ClubShare";

/** Recompensa aplicada ao pedido em andamento (estimativa; o banco confirma). */
export interface ClubUse {
  rewardId: string;
  kind: ClubReward["kind"];
  productId: string | null;
  discount: number;
  label: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Bloco do Clube no resumo do checkout:
 *  • usar uma recompensa disponível (hambúrguer grátis / % de desconto);
 *  • "Indique e ganhe!" com o link exclusivo do cliente identificado.
 * O desconto mostrado é uma prévia — o valor final vem do servidor.
 */
export function ClubCheckout({
  subtotal,
  value,
  onChange,
}: {
  subtotal: number;
  value: ClubUse | null;
  onChange: (v: ClubUse | null) => void;
}) {
  const { info } = useClubInfo();
  const { portal } = useClubPortal();
  const pending = usePendingReward();
  const { cart, addItems } = useShop();

  const available = useMemo(() => (portal?.rewards ?? []).filter((r) => r.status === "disponivel"), [portal]);
  const rewardIds = useMemo(() => (portal?.rewardProducts ?? []).map((p) => p.id), [portal]);

  /** Como aplicar a recompensa agora (ou null se falta o hambúrguer no pedido). */
  function plan(r: ClubReward): ClubUse | null {
    if (r.kind === "desconto_percentual") {
      return { rewardId: r.id, kind: r.kind, productId: null, discount: round2((subtotal * Number(r.discountPct ?? 0)) / 100), label: rewardTitle(r) };
    }
    const candidates = r.chosenProductId ? [r.chosenProductId] : rewardIds;
    const pid = candidates.find((id) => cart.some((i) => i.id === id));
    if (!pid) return null;
    const p = findProduct(pid);
    return { rewardId: r.id, kind: r.kind, productId: pid, discount: Math.min(round2(p?.price ?? 0), subtotal), label: `${p?.name ?? "Hambúrguer"} grátis` };
  }

  // escolhida na página do Clube → já vem marcada
  useEffect(() => {
    if (value || !pending) return;
    const r = available.find((x) => x.id === pending.rewardId);
    const p = r ? plan(r) : null;
    if (p) onChange(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.rewardId, available.length, cart.length]);

  // carrinho/valor mudou: recalcula (ou solta se o hambúrguer saiu do pedido)
  useEffect(() => {
    if (!value) return;
    const r = available.find((x) => x.id === value.rewardId);
    const p = r ? plan(r) : null;
    if (!p) onChange(null);
    else if (p.discount !== value.discount || p.productId !== value.productId) onChange(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtotal, cart, available]);

  if (!info) return null;

  function addBurger(productId: string) {
    addItems(productId, [{ addons: [], obs: "" }]);
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3.5">
      {available.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="text-[0.78rem] font-bold uppercase tracking-wider text-primary">Suas recompensas do Clube</div>
          {available.map((r) => {
            const p = plan(r);
            const on = value?.rewardId === r.id;
            const options = r.chosenProductId ? [r.chosenProductId] : rewardIds;
            return (
              <div key={r.id} className={cn("rounded-md border bg-secondary px-3 py-2.5", on ? "border-primary" : "border-border")}>
                <button
                  type="button"
                  disabled={!p}
                  onClick={() => onChange(on ? null : p)}
                  className="flex w-full items-center gap-3 text-left disabled:cursor-default"
                >
                  <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-full border-2", on ? "border-primary bg-primary" : "border-border")}>
                    <Check className={cn("size-3 text-primary-foreground", on ? "opacity-100" : "opacity-0")} strokeWidth={3} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[0.9rem] font-bold">{rewardTitle(r)}</span>
                    <span className="block text-[0.74rem] text-muted-foreground">{rewardOrigin(r)}</span>
                  </span>
                  {p && <span className="shrink-0 font-display text-[0.9rem] font-bold text-emerald-400">− {money(p.discount)}</span>}
                </button>
                {!p && r.kind === "hamburguer_gratis" && (
                  <div className="mt-2 flex flex-wrap gap-2 pl-8">
                    {options.map((pid) => {
                      const prod = findProduct(pid);
                      if (!prod) return null;
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => addBurger(pid)}
                          className="inline-flex h-9 items-center gap-1 rounded-md border border-primary/50 px-3 text-[0.8rem] font-bold text-primary transition-colors hover:bg-primary/10"
                        >
                          <Plus className="size-3.5" /> {prod.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          <p className="text-[0.74rem] text-muted-foreground">Recompensa não acumula com cupom. Adicionais e combo são cobrados normalmente.</p>
        </div>
      )}

      <div className={cn("flex flex-col gap-2", available.length > 0 && "border-t border-primary/20 pt-3")}>
        <div>
          <div className="font-display text-[0.95rem] font-extrabold uppercase text-primary">Indique e ganhe!</div>
          <p className="text-[0.8rem] text-muted-foreground">Compartilhe seu link exclusivo e acumule recompensas.</p>
        </div>
        {portal?.referralCode ? (
          <ClubShare code={portal.referralCode} />
        ) : (
          <p className="text-[0.78rem] text-muted-foreground">
            Seu link aparece logo depois deste pedido. Ou{" "}
            <a href="/clube" className="font-semibold text-primary underline">pegue agora no Clube</a>.
          </p>
        )}
      </div>
    </div>
  );
}

/** Mensagem no pedido concluído: quando o selo será liberado. */
export function ClubPlacedNote({ productsValue, code }: { productsValue: number; code?: string | null }) {
  const { info } = useClubInfo();
  if (!info) return null;
  const below = productsValue < info.minOrderValue;
  return (
    <div className="w-full rounded-lg border border-primary/30 bg-primary/5 p-4 text-left">
      <div className="font-display text-[0.95rem] font-extrabold uppercase text-primary">Clube Avilez</div>
      <p className="mt-1 text-[0.85rem] text-muted-foreground">
        {below
          ? `Pedidos a partir de ${money(info.minOrderValue)} em produtos ganham selo no cartão fidelidade.`
          : "Seu selo do cartão fidelidade será liberado assim que o pedido for pago e concluído."}
      </p>
      {code && (
        <div className="mt-3 border-t border-primary/20 pt-3">
          <div className="font-display text-[0.95rem] font-extrabold uppercase text-primary">Indique e ganhe!</div>
          <p className="mb-2 text-[0.8rem] text-muted-foreground">
            Mande seu link pros amigos: {info.goalDiscount} amigos = {info.discountPct}% de desconto, {info.goalBurger} amigos = hambúrguer grátis.
          </p>
          <ClubShare code={code} />
        </div>
      )}
    </div>
  );
}
