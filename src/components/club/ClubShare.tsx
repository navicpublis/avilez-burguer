import { useState } from "react";
import { Check, Copy, MessageCircle } from "lucide-react";

import { copyText, referralLink, referralShareText, whatsappShareUrl } from "@/services/club";

/** Link exclusivo de indicação com "Copiar" e "Compartilhar no WhatsApp". */
export function ClubShare({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const link = referralLink(code);

  async function copy() {
    if (await copyText(link)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 rounded-lg border border-border bg-background/60 px-3 py-2.5">
        <span className="min-w-0 flex-1 truncate font-display text-[0.9rem] font-semibold text-foreground" title={link}>
          {link.replace(/^https?:\/\//, "")}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={copy}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border-[1.5px] border-border text-[0.88rem] font-bold text-foreground transition-colors hover:bg-secondary active:scale-[0.98]"
        >
          {copied ? <><Check className="size-4 text-primary" /> Copiado!</> : <><Copy className="size-4" /> Copiar link</>}
        </button>
        <a
          href={whatsappShareUrl(referralShareText(code))}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg bg-primary text-[0.88rem] font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft active:scale-[0.98]"
        >
          <MessageCircle className="size-4" /> WhatsApp
        </a>
      </div>
    </div>
  );
}
