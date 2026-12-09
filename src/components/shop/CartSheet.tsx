import { useMemo, useState } from "react";
import { Pencil, Plus, ShoppingCart, Trash2 } from "lucide-react";

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetBody,
  SheetFooter,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { useSettings } from "@/hooks";
import { formatCurrency } from "@/utils/format";
import { findProduct } from "@/services/catalog-menu";
import { buildOrderItems, isPerUnitProduct, type CartItem } from "@/services/cart-items";
import { normalizeItem, type OrderItem } from "@/services/order-items";
import { useShop } from "@/store/shop-context";
import { QtyStepper } from "./QtyStepper";
import { ClubCartPromo } from "@/components/club/ClubCartPromo";

/**
 * CartSheet — bottom sheet do carrinho.
 * Lista itens (qtd, preço unitário, adicionais, observações), cupom,
 * subtotal, taxa de entrega e total. Estado vazio incluído.
 * "Finalizar Pedido" abre o checkout.
 */
export function CartSheet() {
  const {
    cart,
    cartOpen,
    closeCart,
    setQty,
    remove,
    subtotal,
    fee,
    feeReady,
    discount,
    total,
    coupon,
    applyCoupon,
    openCategories,
    openCheckout,
    openProduct,
    editItem,
  } = useShop();
  const { storeOpen } = useSettings();

  const [code, setCode] = useState(coupon ?? "");
  const [notice, setNotice] = useState<{ ok: boolean; msg: string } | null>(null);

  function handleCoupon() {
    if (!code.trim()) return;
    const ok = applyCoupon(code);
    setNotice(
      ok
        ? { ok: true, msg: "Cupom aplicado com sucesso." }
        : { ok: false, msg: "Cupom incorreto ou indisponível." }
    );
    window.setTimeout(() => setNotice(null), 3000);
  }

  const empty = cart.length === 0;

  // Mesma estrutura do pedido (order-items): cada linha com base, adicionais
  // (qtd × preço), observação e total — agrupadas por produto.
  const groups = useMemo(() => {
    const details = buildOrderItems(cart);
    const out: { productId: string; lines: { item: CartItem; detail: OrderItem }[] }[] = [];
    cart.forEach((item, i) => {
      let g = out.find((x) => x.productId === item.id);
      if (!g) {
        g = { productId: item.id, lines: [] };
        out.push(g);
      }
      g.lines.push({ item, detail: details[i] });
    });
    return out;
  }, [cart]);

  return (
    <Sheet open={cartOpen} onOpenChange={(o: boolean) => !o && closeCart()}>
      <SheetContent side="bottom" className="max-h-[90dvh]">
        <SheetHeader>
          <SheetTitle>Seu pedido</SheetTitle>
        </SheetHeader>

        <SheetBody>
          {empty ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <span className="flex size-14 items-center justify-center rounded-full bg-secondary">
                <ShoppingCart className="size-7 text-muted-foreground" strokeWidth={1.8} />
              </span>
              <h4 className="font-display text-lg">Seu carrinho está vazio</h4>
              <p className="max-w-[24ch] text-sm text-muted-foreground">
                Escolha um hambúrguer e comece seu pedido.
              </p>
            </div>
          ) : (
            <>
              {groups.map((g) => {
                const p = findProduct(g.productId);
                if (!p) return null;
                const perUnit = isPerUnitProduct(g.productId);
                const units = g.lines.reduce((s, l) => s + l.item.qty, 0);
                const groupTotal = g.lines.reduce((s, l) => s + l.detail.lineTotal, 0);
                return (
                  <div key={g.productId} className="animate-fade-up border-b border-border py-4 last:border-0">
                    <div className="flex gap-3.5">
                      <div className="size-14 shrink-0 overflow-hidden rounded-md bg-primary">
                        {p.image ? (
                          <img src={p.image} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-neutral-900 font-condensed text-xl text-primary/90">
                            A.
                          </div>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-1 items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-display text-[0.95rem] font-bold">
                            {units}x {p.name}
                          </div>
                          <div className="mt-0.5 text-[0.78rem] text-muted-foreground">
                            Preço base {formatCurrency(p.price)}
                          </div>
                        </div>
                        <span className="shrink-0 font-display font-extrabold">{formatCurrency(groupTotal)}</span>
                      </div>
                    </div>

                    <div className="mt-2.5 flex flex-col gap-2">
                      {g.lines.map(({ item, detail }) => (
                        <CartLine
                          key={item.uid}
                          detail={detail}
                          perUnit={perUnit}
                          combo={!!item.combo}
                          qty={item.qty}
                          onQty={(q) => setQty(item.uid, q)}
                          onEdit={() => editItem(item.uid)}
                          onRemove={() => remove(item.uid)}
                        />
                      ))}
                    </div>

                    {perUnit && (
                      <button
                        type="button"
                        onClick={() => {
                          closeCart();
                          openProduct(g.productId);
                        }}
                        className="mt-2 inline-flex items-center gap-1 text-[0.8rem] font-bold text-primary hover:underline"
                      >
                        <Plus className="size-3.5" /> Adicionar outro personalizado
                      </button>
                    )}
                  </div>
                );
              })}

              {/* Cupom */}
              <div className="mt-4 flex gap-2">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Cupom de desconto"
                  className="h-11 flex-1 rounded-md border border-border bg-secondary px-3.5 text-sm uppercase text-foreground placeholder:normal-case placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCoupon}
                  disabled={!code.trim()}
                  className="h-11 shrink-0 rounded-md border border-border bg-secondary px-4 text-[0.85rem] font-bold text-foreground transition-colors hover:bg-accent active:scale-[0.98] disabled:opacity-50"
                >
                  Aplicar
                </button>
              </div>
              {notice && (
                <p
                  className={cn(
                    "mt-2 text-xs font-medium",
                    notice.ok ? "text-emerald-400" : "text-red-400"
                  )}
                >
                  {notice.msg}
                </p>
              )}

              {/* Totais */}
              <div className="mt-4 flex flex-col gap-2">
                <div className="flex items-center justify-between text-[0.92rem] text-muted-foreground">
                  <span>Subtotal</span>
                  <span>{formatCurrency(subtotal)}</span>
                </div>
                <div className="flex items-center justify-between text-[0.92rem] text-muted-foreground">
                  <span>Taxa de entrega</span>
                  <span>
                    {feeReady ? (fee > 0 ? formatCurrency(fee) : "Grátis") : "A calcular"}
                  </span>
                </div>
                {discount > 0 && (
                  <div className="flex items-center justify-between text-[0.92rem] text-emerald-400">
                    <span>Desconto ({coupon})</span>
                    <span>− {formatCurrency(discount)}</span>
                  </div>
                )}
                <div className="mt-1 flex items-center justify-between border-t border-border pt-2 font-display text-xl font-extrabold">
                  <span>Total</span>
                  <span>{formatCurrency(total)}</span>
                </div>
              </div>

              {/* Clube Avilez — chamada discreta (só com o programa ativo) */}
              <div className="mt-4">
                <ClubCartPromo />
              </div>
            </>
          )}
        </SheetBody>

        <SheetFooter>
          {empty ? (
            <button
              type="button"
              onClick={() => {
                closeCart();
                openCategories();
              }}
              className="h-14 w-full rounded-lg bg-primary font-bold text-primary-foreground transition-[background-color,transform] duration-hover ease-brand hover:bg-brand-yellow-soft active:scale-[0.99]"
            >
              Ver cardápio
            </button>
          ) : (
            <div className="grid grid-cols-[1fr_1.3fr] gap-2.5">
              <button
                type="button"
                onClick={closeCart}
                className="h-[3.25rem] rounded-lg border-[1.5px] border-border font-bold text-foreground transition-colors hover:bg-secondary"
              >
                Continuar
              </button>
              <button
                type="button"
                onClick={storeOpen ? openCheckout : undefined}
                disabled={!storeOpen}
                className="h-[3.25rem] rounded-lg bg-primary font-bold text-primary-foreground transition-[background-color,transform] duration-hover ease-brand hover:bg-brand-yellow-soft active:scale-[0.99] disabled:pointer-events-none disabled:opacity-50"
              >
                {storeOpen ? "Finalizar Pedido" : "Loja fechada"}
              </button>
            </div>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** Uma unidade (hambúrguer/combo) ou uma linha (demais produtos) do carrinho. */
function CartLine({
  detail,
  perUnit,
  combo,
  qty,
  onQty,
  onEdit,
  onRemove,
}: {
  detail: OrderItem;
  perUnit: boolean;
  combo: boolean;
  qty: number;
  onQty: (q: number) => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const v = normalizeItem(detail);
  const title = v.unitLabel ?? (perUnit ? "Sua personalização" : `${formatCurrency(v.unitPrice)} cada`);
  return (
    <div className="rounded-md border border-border bg-secondary/60 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[0.85rem] font-bold">{title}</span>
        <span className="shrink-0 font-display text-[0.9rem] font-extrabold">
          {formatCurrency(perUnit ? v.unitPrice : v.lineTotal)}
        </span>
      </div>
      {combo && (
        <div className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-primary/15 px-2 py-0.5 text-[0.72rem] font-bold text-primary">
          Combo · Batata + Refri lata
        </div>
      )}
      <ul className="mt-1 space-y-0.5 text-[0.78rem] text-muted-foreground">
        {v.addons.length === 0 ? (
          <li>Sem adicionais</li>
        ) : (
          v.addons.map((a, i) => (
            <li key={i} className="flex justify-between gap-2">
              <span className="min-w-0">
                {a.qty}x {a.name}
                {a.qty > 1 && a.unitPrice ? ` (${formatCurrency(a.unitPrice)} cada)` : ""}
              </span>
              <span className="shrink-0">{a.total ? formatCurrency(a.total) : ""}</span>
            </li>
          ))
        )}
        {v.obs && <li className="italic">“{v.obs}”</li>}
      </ul>
      <div className="mt-2 flex items-center justify-between gap-2">
        {!perUnit || qty > 1 ? (
          <QtyStepper size="sm" value={qty} onChange={onQty} min={0} />
        ) : (
          <span />
        )}
        <div className="flex items-center gap-3 text-[0.78rem]">
          <button type="button" onClick={onEdit} className="inline-flex items-center gap-1 font-semibold text-muted-foreground hover:text-foreground">
            <Pencil className="size-3.5" /> Editar
          </button>
          <button type="button" onClick={onRemove} className="inline-flex items-center gap-1 font-semibold text-muted-foreground hover:text-red-400">
            <Trash2 className="size-3.5" /> Remover
          </button>
        </div>
      </div>
    </div>
  );
}
