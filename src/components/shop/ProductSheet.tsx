import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetBody,
  SheetFooter,
} from "@/components/ui";
import { formatCurrency } from "@/utils/format";
import { useShop } from "@/store/shop-context";
import { ProductCustomizerBody, useProductCustomizer } from "./ProductCustomizer";

/**
 * ProductSheet — abre ao tocar num card de produto (ou em "Editar" no carrinho).
 * A personalização (adicionais com quantidade por unidade, observação, combo,
 * preço) é a mesma do PDV: ProductCustomizer.
 */
export function ProductSheet() {
  const { productId, editingUid, cart, closeProduct, addItems, updateItem, openCart } = useShop();
  const editingItem = editingUid ? cart.find((i) => i.uid === editingUid) : undefined;
  const c = useProductCustomizer(productId, editingItem);
  if (!c) return null;
  const { product, perUnit, units, isEditing, total } = c;

  function handleConfirm() {
    const r = c!.result();
    if (editingItem) {
      const l = r.lines[0];
      updateItem(editingItem.uid, { addons: l.addons, obs: l.obs, combo: l.combo, ...(perUnit ? {} : { qty: l.qty }) });
    } else {
      addItems(r.productId, r.lines);
    }
    closeProduct();
    openCart();
  }

  return (
    <Sheet open={!!productId} onOpenChange={(o: boolean) => !o && closeProduct()}>
      <SheetContent side="bottom" className="max-h-[92dvh]">
        <SheetHeader className="pb-0">
          <SheetTitle className="sr-only">{product.name}</SheetTitle>
        </SheetHeader>

        <SheetBody className="pt-0">
          <ProductCustomizerBody c={c} />
        </SheetBody>

        <SheetFooter>
          <button
            type="button"
            onClick={handleConfirm}
            className="flex h-14 w-full items-center justify-between gap-4 rounded-lg bg-primary px-5 font-bold text-primary-foreground transition-[background-color,transform] duration-hover ease-brand hover:bg-brand-yellow-soft active:scale-[0.99]"
          >
            <span>
              {isEditing ? "Salvar alterações" : perUnit && units.length > 1 ? `Adicionar ${units.length} ao carrinho` : "Adicionar ao carrinho"}
            </span>
            <span className="font-display">{formatCurrency(total)}</span>
          </button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
