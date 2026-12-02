/** Peças pequenas e leves da interface do PDV (sem animações pesadas). */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";

/** "50" | "50,00" | "1.234,56" | "17.90" → número (NaN se inválido). */
export function parseMoney(v: string): number {
  const s = v.trim().replace(/\s|R\$/g, "");
  if (!s) return NaN;
  const norm = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
  const n = Number(norm);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}
export const money = (n: number) => formatCurrency(n);
export const moneyInput = (n: number) => (Number.isFinite(n) ? n.toFixed(2).replace(".", ",") : "");

export function PdvModal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
}) {
  const w = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-2xl", xl: "max-w-4xl" }[size];
  return (
    <Dialog open={open} onOpenChange={(o: boolean) => !o && onClose()}>
      <DialogContent className={cn(w, "flex max-h-[92dvh] flex-col gap-0 overflow-hidden p-0")}>
        <div className="border-b border-border px-5 py-4 pr-14">
          <DialogTitle className="font-condensed text-2xl uppercase tracking-wide">{title}</DialogTitle>
          {description ? (
            <DialogDescription className="mt-0.5 text-sm text-muted-foreground">{description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="border-t border-border bg-card px-5 py-3">{footer}</div>}
      </DialogContent>
    </Dialog>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="mb-3 block">
      <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

export const inputCls =
  "h-12 w-full rounded-lg border border-border bg-secondary px-3 text-base text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none";

export function MoneyInput({
  value,
  onChange,
  autoFocus,
  placeholder = "0,00",
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">R$</span>
      <input
        ref={ref}
        inputMode="decimal"
        aria-label={ariaLabel}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ""))}
        className={cn(inputCls, "pl-10 font-display text-lg font-extrabold")}
      />
    </div>
  );
}

export function PinInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <input
      type="password"
      inputMode="numeric"
      autoComplete="off"
      autoFocus={autoFocus}
      maxLength={8}
      aria-label="PIN do administrador"
      placeholder="PIN do administrador"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
      className={cn(inputCls, "text-center font-display text-xl tracking-[0.5em]")}
    />
  );
}

export function ErrorBox({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <div role="alert" className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2.5 text-sm font-semibold text-red-200">{children}</div>;
}

export function Btn({
  children,
  onClick,
  variant = "secondary",
  disabled,
  className,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
}) {
  const v = {
    primary: "bg-primary text-primary-foreground hover:bg-brand-yellow-soft font-extrabold",
    secondary: "border border-border bg-secondary text-foreground hover:bg-accent font-bold",
    danger: "bg-red-500 text-white hover:bg-red-600 font-bold",
    ghost: "text-muted-foreground hover:bg-secondary hover:text-foreground font-semibold",
  }[variant];
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={cn("inline-flex h-12 items-center justify-center gap-2 rounded-lg px-4 text-sm transition-colors disabled:opacity-50", v, className)}>
      {children}
    </button>
  );
}

// ───────────────────────── avisos (toast) ─────────────────────────
type Toast = { id: number; text: string; tone: "ok" | "err" };
let toasts: Toast[] = [];
const tl = new Set<() => void>();
export function toast(text: string, tone: "ok" | "err" = "ok") {
  const t = { id: Date.now() + Math.random(), text, tone };
  toasts = [...toasts.slice(-2), t];
  tl.forEach((l) => l());
  window.setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    tl.forEach((l) => l());
  }, tone === "err" ? 4000 : 1600);
}
export function Toasts() {
  const list = useSyncExternalStore(
    (l) => {
      tl.add(l);
      return () => tl.delete(l);
    },
    () => toasts,
    () => toasts
  );
  return (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 top-3 z-[100] flex flex-col items-center gap-2 px-3">
      {list.map((t) => (
        <div key={t.id} className={cn("rounded-full px-4 py-2 text-sm font-bold shadow-lg", t.tone === "ok" ? "bg-primary text-primary-foreground" : "bg-red-500 text-white")}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** Indicador de conexão (o navegador avisa online/offline). */
export function useOnline(): boolean {
  const [on, setOn] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOn(true);
    const down = () => setOn(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return on;
}
