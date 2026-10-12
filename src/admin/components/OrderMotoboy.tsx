import { useEffect, useState } from "react";
import { Bike, MessageCircle } from "lucide-react";

import { formatCurrency } from "@/utils/format";
import { isSupabaseConfigured } from "@/lib/supabase";
import { buildMotoboyMessage, whatsappLink, formatWhatsapp } from "@/services/motoboys";
import { fetchOrderMotoboy, type OrderMotoboyInfo } from "@/services/motoboys-db";
import type { ManagedOrder } from "@/services/orders-store";

/**
 * Bloco "Motoboy" no detalhe do pedido (somente leitura + link de WhatsApp).
 * Não altera o pedido. Usa o motoboy VINCULADO à entrega; se o pedido ainda não
 * foi aceito, oferece o motoboy de plantão. Retirada no local não mostra nada.
 */
export function OrderMotoboy({ order }: { order: ManagedOrder }) {
  const isPickup = /retirada/i.test(order.customer.neighborhood || "");
  const [info, setInfo] = useState<OrderMotoboyInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isSupabaseConfigured || !order.dbId || isPickup) return;
    let alive = true;
    fetchOrderMotoboy(order.dbId).then((r) => {
      if (!alive) return;
      if (r.ok) { setInfo(r.data); setError(null); } else setError(r.error);
    });
    return () => { alive = false; };
    // recarrega quando o status muda (o vínculo acontece ao aceitar o pedido)
  }, [order.dbId, order.status, isPickup]);

  if (!isSupabaseConfigured || !order.dbId || isPickup) return null;

  const target = info?.delivery
    ? { name: info.delivery.motoboyName, whatsapp: info.delivery.whatsapp }
    : info?.onDuty ?? null;

  const c = order.customer;
  const href = target
    ? whatsappLink(target.whatsapp, buildMotoboyMessage({
        orderNumber: order.id,
        customerName: c.name,
        customerPhone: c.phone,
        street: c.street,
        number: c.number,
        complement: c.complement,
        reference: c.reference,
        neighborhood: c.neighborhood,
        fee: order.fee,
        total: order.total,
        paymentMethod: order.payment,
        changeFor: order.changeFor != null && order.changeFor !== "" ? Number(order.changeFor) : null,
      }))
    : null;

  return (
    <div className="mt-6 rounded-lg border border-border bg-secondary p-4">
      <div className="mb-2 flex items-center gap-1.5 text-[0.72rem] font-bold uppercase tracking-wider text-muted-foreground">
        <Bike className="size-3.5" /> Motoboy
      </div>
      {error ? (
        <p className="text-sm text-muted-foreground">{error}</p>
      ) : !info ? (
        <p className="text-sm text-muted-foreground">Carregando…</p>
      ) : info.delivery ? (
        <p className="text-sm">
          <span className="font-bold">{info.delivery.motoboyName}</span>
          <span className="text-muted-foreground"> · taxa registrada {formatCurrency(info.delivery.fee)}{!info.delivery.counted ? " · não contabilizada" : ""}</span>
        </p>
      ) : info.onDuty ? (
        <p className="text-sm text-muted-foreground">
          De plantão: <span className="font-bold text-foreground">{info.onDuty.name}</span>. A entrega é vinculada quando o pedido é aceito.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">Nenhum motoboy está de plantão.</p>
      )}

      {target && href && (
        <a href={href} target="_blank" rel="noreferrer"
          className="mt-3 flex h-11 items-center justify-center gap-2 rounded-lg bg-primary font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft">
          <MessageCircle className="size-4" /> Enviar para WhatsApp de {target.name}
        </a>
      )}
      {target && <p className="mt-1.5 text-center text-xs text-muted-foreground">{formatWhatsapp(target.whatsapp)}</p>}
    </div>
  );
}
