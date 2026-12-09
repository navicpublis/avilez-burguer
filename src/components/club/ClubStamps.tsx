import { useEffect, useState } from "react";
import { Gift } from "lucide-react";

import { cn } from "@/lib/utils";

/** Selo (hambúrguer estilizado) — desenho próprio, sem dependência. */
export function BurgerGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 10.5C4 7 7.6 4.5 12 4.5s8 2.5 8 6H4Z" fill="currentColor" fillOpacity={0.15} />
      <path d="M3.5 13.5h17" />
      <path d="M4.5 16.5h15a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 1-2.5-2.5Z" fill="currentColor" fillOpacity={0.15} />
    </svg>
  );
}

const KEYFRAMES = `@keyframes club-stamp-pop{0%{transform:scale(.4);opacity:0}60%{transform:scale(1.12);opacity:1}100%{transform:scale(1)}}
@keyframes club-stamp-glow{0%{box-shadow:0 0 0 0 rgba(253,190,10,.55)}100%{box-shadow:0 0 0 14px rgba(253,190,10,0)}}
@media (prefers-reduced-motion: reduce){.club-stamp-new{animation:none!important}}`;

/**
 * Cartão de selos (0..total). Os selos conquistados DESDE a última visita
 * entram com uma animação discreta (pop + brilho); o resto aparece parado.
 */
export function ClubStamps({
  filled,
  total,
  animateFrom,
  size = "md",
}: {
  filled: number;
  total: number;
  /** índice a partir do qual os selos são "novos" (anima). null = sem animação. */
  animateFrom?: number | null;
  size?: "sm" | "md";
}) {
  const [play, setPlay] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setPlay(true), 150); return () => window.clearTimeout(t); }, []);
  const n = Math.max(1, Math.min(total, 20));
  const cols = n <= 5 ? n : Math.ceil(n / 2);

  return (
    <>
      <style>{KEYFRAMES}</style>
      <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} role="img" aria-label={`${filled} de ${total} selos`}>
        {Array.from({ length: n }, (_, i) => {
          const on = i < filled;
          const last = i === n - 1;
          const isNew = on && animateFrom != null && i >= animateFrom;
          return (
            <span
              key={i}
              className={cn(
                "relative flex aspect-square items-center justify-center rounded-full border-2 transition-colors",
                size === "sm" ? "max-w-11" : "max-w-16",
                on ? "border-primary bg-primary text-brand-ink" : "border-dashed border-border text-muted-foreground",
                isNew && "club-stamp-new",
              )}
              style={isNew ? {
                opacity: play ? undefined : 0,
                animation: play ? `club-stamp-pop 520ms cubic-bezier(.22,1,.36,1) ${(i - (animateFrom ?? 0)) * 120}ms both, club-stamp-glow 900ms ease-out ${(i - (animateFrom ?? 0)) * 120 + 300}ms` : undefined,
              } : undefined}
            >
              {on ? (
                <BurgerGlyph className={size === "sm" ? "size-5" : "size-6 sm:size-7"} />
              ) : last ? (
                <Gift className={size === "sm" ? "size-4" : "size-5"} />
              ) : (
                <span className={cn("font-display font-bold", size === "sm" ? "text-[0.7rem]" : "text-xs")}>{i + 1}</span>
              )}
            </span>
          );
        })}
      </div>
    </>
  );
}
