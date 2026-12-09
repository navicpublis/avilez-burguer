import { ChevronRight } from "lucide-react";

import { useClubInfo, useClubPortal } from "@/hooks/use-club";
import { BurgerGlyph } from "./ClubStamps";

/** Chamada discreta no carrinho: "Já participa do Clube Avilez?" */
export function ClubCartPromo() {
  const { info } = useClubInfo();
  const { portal } = useClubPortal();
  if (!info) return null;
  const left = portal ? Math.max(0, portal.stampsPerCycle - portal.stamps) : null;
  return (
    <a
      href="/clube"
      className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-3 transition-colors hover:bg-primary/10"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-brand-ink">
        <BurgerGlyph className="size-6" />
      </span>
      <span className="min-w-0 flex-1">
        {portal ? (
          <>
            <span className="block text-[0.86rem] font-bold">Clube Avilez · {portal.stamps}/{portal.stampsPerCycle} selos</span>
            <span className="block text-[0.78rem] text-muted-foreground">
              {left === 0 ? "Seu hambúrguer grátis está liberado!" : `${left === 1 ? "Falta 1 selo" : `Faltam ${left} selos`} para seu hambúrguer por nossa conta.`}
            </span>
          </>
        ) : (
          <>
            <span className="block text-[0.86rem] font-bold">Já participa do Clube Avilez?</span>
            <span className="block text-[0.78rem] text-muted-foreground">Junte selos e ganhe um hambúrguer por nossa conta!</span>
          </>
        )}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </a>
  );
}
