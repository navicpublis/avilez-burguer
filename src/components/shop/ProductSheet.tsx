import { useEffect, useMemo, useState } from "react";
import { Copy } from "lucide-react";

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetBody,
  SheetFooter,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import {
  findProduct,
  productAddonGroups,
  OBS_SUGGESTIONS,
  canBecomeCombo,
  COMBO_PRICE,
  COMBO_LABEL,
} from "@/services/catalog-menu";
import { cartItemDetail, clampAddonQty, isPerUnitProduct, unitNoun, type CartAddonSel } from "@/services/cart-items";
import { MAX_ADDON_QTY } from "@/services/order-items";
import { useShop } from "@/store/shop-context";
import { QtyStepper } from "./QtyStepper";

/** Personalização em edição de UMA unidade (ou da linha, p/ não-hambúrguer). */
interface Draft {
  addons: Record<string, number>;
  obs: string;
  combo: boolean;
}
const emptyDraft = (): Draft => ({ addons: {}, obs: "", combo: false });
const cloneDraft = (d: Draft): Draft => ({ addons: { ...d.addons }, obs: d.obs, combo: d.combo });
const toSel = (d: Draft): CartAddonSel[] =>
  Object.entries(d.addons)
    .filter(([, q]) => q > 0)
    .map(([id, qty]) => ({ id, qty }));

/**
 * ProductSheet — abre ao tocar num card de produto (ou em "Editar" no carrinho).
 * Hambúrgueres/combos: cada unidade tem adicionais (com quantidade), observação
 * e combo PRÓPRIOS — abas "Hambúrguer 1, 2, 3...". Demais produtos: uma
 * personalização × quantidade. O preço exibido vem da mesma conta do carrinho.
 */
export function ProductSheet() {
  const { productId, editingUid, cart, closeProduct, addItems, updateItem, openCart } = useShop();
  const product = productId ? findProduct(productId) : undefined;
  const editingItem = editingUid ? cart.find((i) => i.uid === editingUid) : undefined;

  const [units, setUnits] = useState<Draft[]>([emptyDraft()]);
  const [active, setActive] = useState(0);
  const [qty, setQty] = useState(1); // só p/ produtos que não são por unidade

  // reseta/carrega o estado a cada produto aberto (ou linha em edição)
  useEffect(() => {
    setActive(0);
    if (editingItem) {
      const d: Draft = {
        addons: Object.fromEntries(editingItem.addons.map((a) => [a.id, a.qty])),
        obs: editingItem.obs,
        combo: !!editingItem.combo,
      };
      setUnits([d]);
      setQty(editingItem.qty);
    } else {
      setUnits([emptyDraft()]);
      setQty(1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, editingUid]);

  const groups = useMemo(() => (product ? productAddonGroups(product.id) : []), [product]);

  if (!product) return null;

  const perUnit = isPerUnitProduct(product.id);
  const noun = unitNoun(product.id);
  const showCombo = canBecomeCombo(product);
  const isEditing = !!editingItem;
  const idx = Math.min(active, units.length - 1);
  const draft = units[idx];

  // Preço pela MESMA função do carrinho (sem conta paralela).
  const priceOf = (d: Draft, q = 1) =>
    cartItemDetail({ uid: "draft", id: product.id, qty: q, addons: toSel(d), obs: d.obs, combo: showCombo && d.combo });
  const unitDetails = units.map((d) => priceOf(d, perUnit ? 1 : qty));
  const total = unitDetails.reduce((s, d) => s + d.lineTotal, 0);
  const current = unitDetails[idx];

  function patchDraft(fn: (d: Draft) => Draft) {
    setUnits((prev) => prev.map((d, i) => (i === idx ? fn(cloneDraft(d)) : d)));
  }

  /** Respeita o cadastro: soma das quantidades no grupo ≤ max (0 = livre). */
  function setAddonQty(groupId: string, addonId: string, next: number) {
    patchDraft((d) => {
      const g = groups.find((x) => x.id === groupId);
      let q = clampAddonQty(next);
      if (g && g.max > 0) {
        const others = g.addons.filter((a) => a.id !== addonId).reduce((s, a) => s + (d.addons[a.id] ?? 0), 0);
        q = Math.min(q, Math.max(0, g.max - others));
      }
      if (q > 0) d.addons[addonId] = q;
      else delete d.addons[addonId];
      return d;
    });
  }
  function groupUsed(groupId: string) {
    const g = groups.find((x) => x.id === groupId);
    return g ? g.addons.reduce((s, a) => s + (draft.addons[a.id] ?? 0), 0) : 0;
  }

  function appendObs(text: string) {
    patchDraft((d) => ({ ...d, obs: d.obs.trim() ? d.obs.replace(/\s*$/, "") + ", " + text : text }));
  }

  function setUnitCount(n: number) {
    const count = Math.max(1, n);
    setUnits((prev) => {
      if (count > prev.length) return [...prev, ...Array.from({ length: count - prev.length }, emptyDraft)];
      return prev.slice(0, count);
    });
    if (idx >= count) setActive(count - 1);
  }

  function copyToAll() {
    setUnits((prev) => prev.map(() => cloneDraft(draft)));
  }

  function handleConfirm() {
    if (editingItem) {
      const d = units[0];
      updateItem(editingItem.uid, {
        addons: toSel(d),
        obs: d.obs,
        combo: showCombo && d.combo,
        ...(perUnit ? {} : { qty }),
      });
    } else if (perUnit) {
      addItems(product!.id, units.map((d) => ({ addons: toSel(d), obs: d.obs, combo: showCombo && d.combo, qty: 1 })));
    } else {
      const d = units[0];
      addItems(product!.id, [{ addons: toSel(d), obs: d.obs, combo: showCombo && d.combo, qty }]);
    }
    closeProduct();
    openCart();
  }

  const sectionTitle = "mb-2.5 text-[0.78rem] font-bold uppercase tracking-wider text-muted-foreground";

  return (
    <Sheet open={!!productId} onOpenChange={(o: boolean) => !o && closeProduct()}>
      <SheetContent side="bottom" className="max-h-[92dvh]">
        <SheetHeader className="pb-0">
          <SheetTitle className="sr-only">{product.name}</SheetTitle>
        </SheetHeader>

        <SheetBody className="pt-0">
          {/* Foto grande (sangra nas laterais) */}
          <div className="-mx-6 mb-4 aspect-[16/10] overflow-hidden bg-primary">
            {product.image ? (
              <img src={product.image} alt={product.name} className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[radial-gradient(120%_120%_at_50%_0%,#1d1d1d_0%,#131313_100%)]">
                <span className="font-condensed text-5xl text-primary/90">A.</span>
                <span className="text-sm text-muted-foreground">Foto em breve</span>
              </div>
            )}
          </div>

          <h3 className="font-display text-2xl font-bold leading-tight">{product.name}</h3>
          <p className="mt-2 text-[0.95rem] leading-relaxed text-muted-foreground">{product.desc}</p>
          <p className="mt-3 font-display text-2xl font-extrabold text-primary">
            {formatCurrency(product.price)}
          </p>

          {/* Ingredientes */}
          <div className="mt-6">
            <div className={sectionTitle}>Ingredientes</div>
            <div className="flex flex-wrap gap-1.5">
              {product.ingredients.map((i) => (
                <span key={i} className="rounded-full border border-border bg-secondary px-2.5 py-1 text-xs text-neutral-300">
                  {i}
                </span>
              ))}
            </div>
          </div>

          {/* Quantidade de unidades (hambúrguer/combo) — define as abas abaixo */}
          {perUnit && !isEditing && (
            <div className="mt-6 flex items-center justify-between">
              <span className={cn(sectionTitle, "mb-0")}>Quantidade</span>
              <QtyStepper value={units.length} onChange={setUnitCount} />
            </div>
          )}

          {/* Abas: cada unidade é personalizada separadamente */}
          {perUnit && units.length > 1 && (
            <div className="sticky top-0 z-10 -mx-6 mt-4 bg-popover/95 px-6 py-2 backdrop-blur">
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {units.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setActive(i)}
                    className={cn(
                      "shrink-0 rounded-full border px-3 py-1.5 text-[0.8rem] font-bold transition-colors",
                      i === idx ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {noun} {i + 1} · {formatCurrency(unitDetails[i].unitPrice)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={copyToAll}
                className="mt-1 inline-flex items-center gap-1 text-[0.75rem] font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                <Copy className="size-3" /> Copiar a personalização do {noun.toLowerCase()} {idx + 1} para todos
              </button>
            </div>
          )}

          {/* Adicionais com quantidade */}
          {product.hasAddons && groups.length > 0 && (
            <div className="mt-6">
              <div className={sectionTitle}>
                Adicionais{perUnit && units.length > 1 ? ` · ${noun} ${idx + 1}` : ""}
              </div>
              {groups.map((g) => {
                const used = groupUsed(g.id);
                const full = g.max > 0 && used >= g.max;
                return (
                  <div key={g.id || "sem-grupo"} className="mb-3">
                    {groups.length > 1 || g.max > 0 ? (
                      <div className="mb-1.5 flex items-baseline justify-between text-[0.8rem]">
                        <span className="font-semibold text-foreground">{g.name}</span>
                        {g.max > 0 && <span className="text-muted-foreground">até {g.max} · {used}/{g.max}</span>}
                      </div>
                    ) : null}
                    {g.addons.map((a) => {
                      const q = draft.addons[a.id] ?? 0;
                      return (
                        <div
                          key={a.id}
                          className={cn(
                            "mb-2 flex w-full items-center justify-between gap-3 rounded-md border bg-secondary px-3.5 py-2.5",
                            q > 0 ? "border-primary" : "border-border"
                          )}
                        >
                          <div className="min-w-0">
                            <div className="text-[0.92rem] font-semibold">{a.name}</div>
                            <div className="text-[0.8rem] text-muted-foreground">
                              + {formatCurrency(a.price)} cada
                              {q > 0 && <span className="text-foreground"> · {q}x = {formatCurrency(a.price * q)}</span>}
                            </div>
                          </div>
                          <AddonStepper
                            value={q}
                            canInc={!full && q < MAX_ADDON_QTY}
                            onChange={(n) => setAddonQty(g.id, a.id, n)}
                            label={a.name}
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {/* Observações (da unidade) */}
          <div className="mt-6">
            <div className={sectionTitle}>
              Observações{perUnit && units.length > 1 ? ` · ${noun} ${idx + 1}` : ""}
            </div>
            <div className="mb-2.5 flex flex-wrap gap-1.5">
              {OBS_SUGGESTIONS.map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => appendObs(o)}
                  className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors duration-hover ease-brand hover:border-primary hover:text-foreground"
                >
                  {o}
                </button>
              ))}
            </div>
            <textarea
              value={draft.obs}
              onChange={(e) => {
                const v = e.target.value;
                patchDraft((d) => ({ ...d, obs: v }));
              }}
              placeholder="Ex.: sem cebola, caprichar no molho..."
              className="min-h-[4.5rem] w-full resize-y rounded-md border border-border bg-secondary px-3.5 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none"
            />
          </div>

          {/* Upsell: virar combo (só hambúrgueres tradicionais/artesanais) */}
          {showCombo && (
            <div className="mt-6 overflow-hidden rounded-xl border border-primary/40 bg-[linear-gradient(135deg,rgba(253,190,10,0.08),rgba(253,190,10,0.02))]">
              <div className="flex items-center justify-between gap-3 px-4 pt-4">
                <div className="min-w-0">
                  <div className="font-condensed text-xl uppercase tracking-wide text-foreground">
                    Virar combo?{perUnit && units.length > 1 ? ` (${noun} ${idx + 1})` : ""}
                  </div>
                  <p className="mt-0.5 text-[0.82rem] text-muted-foreground">Leve seu hambúrguer com {COMBO_LABEL.toLowerCase()}</p>
                </div>
                <span className="shrink-0 rounded-full bg-primary px-3 py-1.5 font-display text-sm font-extrabold text-primary-foreground">
                  + {formatCurrency(COMBO_PRICE)}
                </span>
              </div>
              <div className="flex gap-2 p-4 pt-3">
                <button
                  type="button"
                  onClick={() => patchDraft((d) => ({ ...d, combo: true }))}
                  className={cn(
                    "h-11 flex-1 rounded-lg text-sm font-extrabold uppercase tracking-wide transition-[background-color,transform] duration-hover ease-brand active:scale-[0.98]",
                    draft.combo ? "bg-primary text-primary-foreground" : "bg-primary/90 text-primary-foreground hover:bg-primary"
                  )}
                >
                  {draft.combo ? "Combo adicionado ✓" : "Sim, virar combo"}
                </button>
                <button
                  type="button"
                  onClick={() => patchDraft((d) => ({ ...d, combo: false }))}
                  className={cn(
                    "h-11 flex-1 rounded-lg border text-sm font-bold transition-colors duration-hover ease-brand",
                    draft.combo ? "border-border text-muted-foreground hover:text-foreground" : "border-primary/50 text-foreground"
                  )}
                >
                  Só o hambúrguer
                </button>
              </div>
            </div>
          )}

          {/* Resumo de preço da unidade atual: base + adicionais = total */}
          <div className="mt-6 rounded-lg border border-border bg-secondary p-3.5 text-[0.85rem]">
            <div className="flex justify-between text-muted-foreground">
              <span>Preço base</span>
              <span>{formatCurrency(current.basePrice ?? 0)}</span>
            </div>
            {(current.addonItems ?? []).map((a, i) => (
              <div key={i} className="flex justify-between gap-2 text-muted-foreground">
                <span className="min-w-0">
                  + {a.qty}x {a.name}
                  {a.qty > 1 && a.unitPrice != null ? ` (${formatCurrency(a.unitPrice)} cada)` : ""}
                </span>
                <span className="shrink-0">{formatCurrency(a.total ?? 0)}</span>
              </div>
            ))}
            {(current.addonsTotal ?? 0) > 0 && (
              <div className="flex justify-between text-muted-foreground">
                <span>Subtotal dos adicionais</span>
                <span>{formatCurrency(current.addonsTotal ?? 0)}</span>
              </div>
            )}
            <div className="mt-1 flex justify-between border-t border-border pt-1.5 font-bold text-foreground">
              <span>{perUnit && units.length > 1 ? `Total do ${noun.toLowerCase()} ${idx + 1}` : perUnit ? "Total da unidade" : "Total"}</span>
              <span>{formatCurrency(perUnit ? current.unitPrice : current.lineTotal)}</span>
            </div>
          </div>

          {/* Quantidade (produtos que não são personalizados por unidade) */}
          {!perUnit && (
            <div className="mt-6 flex items-center justify-between">
              <span className={cn(sectionTitle, "mb-0")}>Quantidade</span>
              <QtyStepper value={qty} onChange={setQty} />
            </div>
          )}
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

/** − n + compacto para a quantidade de um adicional (0..MAX). */
function AddonStepper({
  value,
  onChange,
  canInc,
  label,
}: {
  value: number;
  onChange: (n: number) => void;
  canInc: boolean;
  label: string;
}) {
  const btn =
    "flex size-8 items-center justify-center rounded-full bg-background text-lg leading-none text-foreground transition-[background-color,transform] duration-press ease-brand hover:bg-accent active:scale-90 disabled:opacity-40";
  return (
    <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-card p-1">
      <button type="button" aria-label={`Remover ${label}`} disabled={value <= 0} onClick={() => onChange(value - 1)} className={btn}>
        −
      </button>
      <span className="min-w-6 text-center font-display text-base font-extrabold">{value}</span>
      <button type="button" aria-label={`Adicionar ${label}`} disabled={!canInc} onClick={() => onChange(value + 1)} className={btn}>
        +
      </button>
    </div>
  );
}
