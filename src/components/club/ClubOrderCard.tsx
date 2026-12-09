import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";

import { money, setClubToken } from "@/services/club";
import { fetchClubOrderInfo, type ClubOrderInfo } from "@/services/club-db";
import { ClubStamps } from "./ClubStamps";

/**
 * Card do Clube na página de acompanhamento do pedido. Quando o pedido está
 * PAGO E CONCLUÍDO, o link do pedido identifica o cliente neste aparelho
 * (quem tem o link é quem fez o pedido) e libera o "Meu Clube".
 */
export function ClubOrderCard({ publicToken, status }: { publicToken: string; status: string }) {
  const [info, setInfo] = useState<ClubOrderInfo | null>(null);

  useEffect(() => {
    let alive = true;
    fetchClubOrderInfo(publicToken).then((v) => {
      if (!alive) return;
      setInfo(v);
      if (v?.portalToken) setClubToken(v.portalToken);
    });
    return () => { alive = false; };
  }, [publicToken, status]);

  if (!info) return null;

  let msg: string;
  if (!info.eligibleTime) msg = "Este pedido é de antes do início do Clube Avilez.";
  else if (!info.concluded) msg = "Seu selo será liberado quando o pedido for pago e concluído.";
  else if (info.stamp === "valido") msg = "Selo deste pedido liberado no seu cartão!";
  else if (info.orderValue < info.minOrderValue) msg = `Pedidos a partir de ${money(info.minOrderValue)} em produtos ganham selo.`;
  else msg = "Este pedido não gerou selo.";

  return (
    <div className="mt-4 rounded-2xl border border-primary/30 bg-card p-6">
      <div className="mb-1 text-[0.78rem] font-bold uppercase tracking-wider text-primary">Clube Avilez</div>
      <p className="text-sm text-muted-foreground">{msg}</p>
      {info.portalToken && (
        <>
          <div className="mt-4">
            <ClubStamps filled={Math.min(info.stamps, info.stampsPerCycle)} total={info.stampsPerCycle} size="sm" />
          </div>
          <a href="/clube" className="mt-4 flex h-12 items-center justify-center gap-1 rounded-xl bg-primary font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft">
            {info.rewardsAvailable > 0 ? "Ver minha recompensa" : "Ver meu Clube"} <ChevronRight className="size-4" />
          </a>
        </>
      )}
    </div>
  );
}
