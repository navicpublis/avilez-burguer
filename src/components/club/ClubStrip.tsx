import { ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";
import { useClubInfo } from "@/hooks/use-club";

/**
 * Faixa fina no topo: "INDIQUE E GANHE!" → página do Clube.
 * Some ao rolar (não rouba espaço da navegação) e só aparece com o programa ativo.
 */
export function ClubStrip({ hidden }: { hidden?: boolean }) {
  const { info } = useClubInfo();
  if (!info) return null;
  return (
    <a
      href="/clube#indique"
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
      className={cn(
        "block overflow-hidden bg-brand-ink text-[#fdbe0a] transition-[height,opacity] duration-section ease-brand",
        hidden ? "h-0 opacity-0" : "h-8 opacity-100",
      )}
    >
      <span className="mx-auto flex h-8 max-w-screen-xl items-center justify-center gap-1 px-3 text-[0.68rem] sm:gap-1.5 sm:px-4 sm:text-[0.8rem]">
        <strong className="shrink-0 font-extrabold uppercase sm:tracking-wide">Indique e ganhe!</strong>
        <span className="min-w-0 truncate text-[#fdbe0a]/85">Convide seus amigos e ganhe recompensas.</span>
        <ChevronRight className="hidden size-3.5 shrink-0 min-[400px]:block" />
      </span>
    </a>
  );
}

/** Altura extra que a faixa ocupa (para a Hero compensar). */
export function useClubStripVisible(): boolean {
  return useClubInfo().info !== null;
}
