import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { clubErrorMessage, setClubToken } from "@/services/club";
import { enterClub } from "@/services/club-db";
import { useShop } from "@/store/shop-context";

/**
 * Entrar no Clube: NOME + WHATSAPP (os mesmos que a pessoa usa nos pedidos).
 * Quem já pediu: o banco confere o primeiro nome. Quem nunca pediu: já ganha o
 * cartão (zerado) e o link de indicação. Erros repetidos são limitados no banco.
 */
export function ClubIdentify({ onDone, cta = "Ver meu cartão e meu link" }: { onDone?: () => void; cta?: string }) {
  const { customer } = useShop();
  const [name, setName] = useState(() => customer?.name ?? "");
  const [phone, setPhone] = useState(() => customer?.phone ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (name.trim().length < 2) return setError("Informe seu nome.");
    if (phone.replace(/\D/g, "").length < 10) return setError("Informe seu WhatsApp com DDD.");
    setBusy(true);
    try {
      const r = await enterClub(name, phone);
      if (r.ok) { setClubToken(r.token); onDone?.(); }
      else setError(clubErrorMessage(r.error));
    } catch (err) {
      setError(clubErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const input = "h-12 w-full rounded-md border border-border bg-secondary px-3.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25";

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      <label className="flex flex-col gap-1.5">
        <span className="text-[0.85rem] font-semibold">Seu nome</span>
        <input id="club-name" className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Seu nome" autoComplete="name" maxLength={80} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-[0.85rem] font-semibold">Seu WhatsApp</span>
        <input className={input} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(21) 99999-9999" inputMode="tel" autoComplete="tel" />
      </label>
      <p className="text-[0.78rem] leading-relaxed text-muted-foreground">
        Use o mesmo nome e WhatsApp que você coloca nos pedidos.
      </p>
      {error && <p className="rounded-md bg-red-500/10 px-3 py-2 text-[0.85rem] font-semibold text-red-300" role="alert">{error}</p>}
      <button
        type="submit"
        disabled={busy}
        className="inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-primary font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft active:scale-[0.99] disabled:opacity-60"
      >
        {busy ? <><Loader2 className="size-5 animate-spin" /> Entrando…</> : cta}
      </button>
    </form>
  );
}
