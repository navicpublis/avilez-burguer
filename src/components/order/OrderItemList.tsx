import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import { normalizeItem, itemTitle, type OrderItem } from "@/services/order-items";

/**
 * Lista de itens de um pedido — MESMO detalhamento em todo lugar (resumo do
 * checkout, Admin e acompanhamento): cada unidade identificada, preço base,
 * adicionais com quantidade e preço, subtotal dos adicionais, observação e
 * total individual. Funciona com pedidos antigos (sem quantidade/base).
 */
export function OrderItemList({ items, className }: { items: OrderItem[]; className?: string }) {
  return (
    <div className={cn("flex flex-col", className)}>
      {items.map((it, i) => {
        const v = normalizeItem(it);
        const showBreakdown = v.addons.length > 0 && v.basePrice != null;
        return (
          <div key={i} className="border-b border-border py-2.5 last:border-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 text-sm font-bold">{itemTitle(v)}</span>
              <span className="shrink-0 font-display text-sm font-extrabold">{formatCurrency(v.lineTotal)}</span>
            </div>
            <div className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
              {showBreakdown && (
                <div className="flex justify-between gap-2">
                  <span>Base</span>
                  <span>{formatCurrency(v.basePrice ?? 0)}</span>
                </div>
              )}
              {v.addons.map((a, k) => (
                <div key={k} className="flex justify-between gap-2">
                  <span className="min-w-0">
                    + {a.qty}x {a.name}
                    {a.qty > 1 && a.unitPrice ? ` (${formatCurrency(a.unitPrice)} cada)` : ""}
                  </span>
                  {a.total != null && a.total > 0 && <span className="shrink-0">{formatCurrency(a.total)}</span>}
                </div>
              ))}
              {showBreakdown && v.addonsTotal != null && v.addonsTotal > 0 && (
                <div className="flex justify-between gap-2">
                  <span>Subtotal adicionais</span>
                  <span>{formatCurrency(v.addonsTotal)}</span>
                </div>
              )}
              {v.addons.length === 0 && v.unitLabel && <div>Sem adicionais</div>}
              {v.obs && <div className="italic">“{v.obs}”</div>}
              {v.qty > 1 && <div>{formatCurrency(v.unitPrice)} cada</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
