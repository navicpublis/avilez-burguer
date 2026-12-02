/** Lado esquerdo (produtos), lado direito (venda atual) e personalização. */
import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { Minus, Pencil, Plus, Search, Star, Tag, Trash2, Copy } from "lucide-react";

import { cn } from "@/lib/utils";
import { useCatalog } from "@/hooks";
import { menuProducts, type Product } from "@/services/catalog-menu";
import { isPerUnitProduct, unitLabels, type CartItem } from "@/services/cart-items";
import { normalizeItem } from "@/services/order-items";
import { ProductCustomizerBody, useProductCustomizer } from "@/components/shop/ProductCustomizer";
import { topProducts } from "./pdv-db";
import {
  addLines,
  computeTotals,
  removeLine,
  setCustomerName,
  setLineQty,
  setNotes,
  updateLine,
  useSale,
} from "./pdv-sale";
import { Btn, PdvModal, inputCls, money } from "./ui";

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// ─────────────────────────── PRODUTOS ───────────────────────────
const ProductButton = memo(function ProductButton({ p, onPick }: { p: Product; onPick: (id: string) => void }) {
  return (
    <button
      type="button"
      disabled={!p.available}
      onClick={() => onPick(p.id)}
      className="flex min-h-[84px] items-center gap-2.5 rounded-xl border border-border bg-card p-2 text-left transition-colors hover:border-primary active:bg-primary/10 disabled:opacity-40"
    >
      <span className="size-14 shrink-0 overflow-hidden rounded-lg bg-secondary">
        {p.image ? (
          <img src={p.image} alt="" loading="lazy" decoding="async" width={56} height={56} className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center font-condensed text-lg text-primary/80">A.</span>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[0.9rem] font-bold leading-tight">{p.name}</span>
        <span className="mt-0.5 block font-display text-base font-extrabold text-primary">{money(p.price)}</span>
        {!p.available && <span className="text-[0.7rem] font-bold uppercase text-red-400">Indisponível</span>}
      </span>
    </button>
  );
});

export function ProductPanel({ onPick }: { onPick: (id: string) => void }) {
  const catalog = useCatalog();
  const [top, setTop] = useState<string[]>([]);
  const [tab, setTab] = useState<string>("__top");
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query); // digitar não trava a lista

  useEffect(() => {
    let alive = true;
    void topProducts(8).then((ids) => alive && setTop(ids));
    return () => {
      alive = false;
    };
  }, []);

  const categories = useMemo(
    () => catalog.categories.filter((c) => !c.hidden).sort((a, b) => a.order - b.order),
    [catalog.categories]
  );
  const all = useMemo(() => categories.flatMap((c) => menuProducts(c.id)), [categories, catalog.products]);
  const byId = useMemo(() => new Map(all.map((p) => [p.id, p])), [all]);
  const topList = useMemo(() => top.map((id) => byId.get(id)).filter((p): p is Product => !!p), [top, byId]);
  const activeTab = tab === "__top" && topList.length === 0 ? categories[0]?.id ?? "" : tab;

  const list = useMemo(() => {
    const t = fold(q.trim());
    if (t) return all.filter((p) => fold(p.name).includes(t));
    if (activeTab === "__top") return topList;
    return all.filter((p) => p.cat === activeTab);
  }, [q, all, activeTab, topList]);

  const chip = (on: boolean) =>
    cn("h-10 shrink-0 rounded-full border px-4 text-sm font-bold transition-colors", on ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:text-foreground");

  return (
    <section className="flex min-h-0 min-w-0 flex-col" aria-label="Produtos">
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar produto..." aria-label="Buscar produto" className={cn(inputCls, "pl-9")} />
      </div>
      {!query && (
        <div className="-mx-1 mb-2 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {topList.length > 0 && (
            <button type="button" onClick={() => setTab("__top")} className={chip(activeTab === "__top")}>
              <Star className="mr-1 inline size-3.5" />
              Mais vendidos
            </button>
          )}
          {categories.map((c) => (
            <button key={c.id} type="button" onClick={() => setTab(c.id)} className={chip(activeTab === c.id)}>
              {c.name}
            </button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto pb-24 lg:pb-2">
        {list.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Nenhum produto encontrado.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {list.map((p) => (
              <ProductButton key={p.id} p={p} onPick={onPick} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// ─────────────────────────── PERSONALIZAÇÃO ───────────────────────────
export function CustomizeDialog({ productId, editing, onClose }: { productId: string | null; editing?: CartItem; onClose: () => void }) {
  const c = useProductCustomizer(productId, editing);
  if (!c) return null;
  const { product, perUnit, units, isEditing, total } = c;
  function confirm() {
    const r = c!.result();
    if (editing) {
      const l = r.lines[0];
      updateLine(editing.uid, { addons: l.addons, obs: l.obs, combo: l.combo, ...(perUnit ? {} : { qty: l.qty }) });
    } else {
      addLines(r.productId, r.lines);
    }
    onClose();
  }
  return (
    <PdvModal
      open
      onClose={onClose}
      size="lg"
      title={product.name}
      description={`${money(product.price)} · ${isEditing ? "editando item da venda" : perUnit ? "cada unidade pode ter adicionais e observação próprios" : "escolha os adicionais"}`}
      footer={
        <button
          type="button"
          onClick={confirm}
          className="flex h-14 w-full items-center justify-between rounded-lg bg-primary px-5 font-extrabold text-primary-foreground hover:bg-brand-yellow-soft"
        >
          <span>{isEditing ? "Salvar alterações" : perUnit && units.length > 1 ? `Adicionar ${units.length} à venda` : "Adicionar à venda"}</span>
          <span className="font-display">{money(total)}</span>
        </button>
      }
    >
      <ProductCustomizerBody c={c} showHero={false} />
    </PdvModal>
  );
}

// ─────────────────────────── VENDA ATUAL ───────────────────────────
const SaleLine = memo(function SaleLine({
  item,
  label,
  locked,
  flash,
  onEdit,
}: {
  item: CartItem;
  label?: string;
  locked: boolean;
  flash: boolean;
  onEdit: (uid: string) => void;
}) {
  const detail = useMemo(() => computeTotals({ items: [item], discount: null }).items[0], [item]);
  const v = normalizeItem(label ? { ...detail, unitLabel: label } : detail);
  const perUnit = isPerUnitProduct(item.id);
  return (
    <li className={cn("rounded-lg border bg-secondary/50 px-3 py-2.5", flash ? "border-primary" : "border-border")}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[0.92rem] font-bold leading-tight">
            {v.qty}x {v.name}
            {v.unitLabel && <span className="text-muted-foreground"> · {v.unitLabel}</span>}
          </div>
          <ul className="mt-0.5 space-y-0.5 text-[0.78rem] text-muted-foreground">
            {v.addons.map((a, i) => (
              <li key={i}>
                + {a.qty}x {a.name} {a.total ? `(${money(a.total)})` : ""}
              </li>
            ))}
            {v.obs && <li className="font-semibold text-foreground/80">Obs.: {v.obs}</li>}
          </ul>
        </div>
        <span className="shrink-0 font-display font-extrabold">{money(v.lineTotal)}</span>
      </div>
      {!locked && (
        <div className="mt-2 flex items-center justify-between gap-2">
          {perUnit ? (
            <button type="button" onClick={() => addLines(item.id, [{ addons: item.addons, obs: item.obs, combo: !!item.combo, qty: 1 }])} className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-xs font-bold text-muted-foreground hover:bg-secondary hover:text-foreground">
              <Copy className="size-3.5" /> +1 igual
            </button>
          ) : (
            <div className="inline-flex items-center gap-1">
              <button type="button" aria-label="Diminuir" onClick={() => setLineQty(item.uid, item.qty - 1)} className="flex size-9 items-center justify-center rounded-md border border-border hover:bg-secondary">
                <Minus className="size-4" />
              </button>
              <span className="min-w-7 text-center font-display font-extrabold">{item.qty}</span>
              <button type="button" aria-label="Aumentar" onClick={() => setLineQty(item.uid, item.qty + 1)} className="flex size-9 items-center justify-center rounded-md border border-border hover:bg-secondary">
                <Plus className="size-4" />
              </button>
            </div>
          )}
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => onEdit(item.uid)} className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-xs font-bold text-muted-foreground hover:bg-secondary hover:text-foreground">
              <Pencil className="size-3.5" /> Editar
            </button>
            <button type="button" aria-label="Remover item" onClick={() => removeLine(item.uid)} className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-xs font-bold text-muted-foreground hover:bg-red-500/10 hover:text-red-400">
              <Trash2 className="size-3.5" /> Remover
            </button>
          </div>
        </div>
      )}
    </li>
  );
});

export function SalePanel({
  onEdit,
  onCheckout,
  onDiscount,
  onClear,
  pendingBanner,
}: {
  onEdit: (uid: string) => void;
  onCheckout: () => void;
  onDiscount: () => void;
  onClear: () => void;
  pendingBanner?: React.ReactNode;
}) {
  const sale = useSale();
  const totals = useMemo(() => computeTotals(sale), [sale.items, sale.discount]);
  const labels = useMemo(() => unitLabels(sale.items), [sale.items]);
  const [showExtra, setShowExtra] = useState(false);
  const flashUid = Date.now() - sale.lastAddedAt < 1200 ? sale.lastAddedUid : null;
  const empty = sale.items.length === 0;

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Venda atual">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-condensed text-2xl uppercase tracking-wide">Venda atual</h2>
        {!empty && !sale.pending && (
          <button type="button" onClick={onClear} className="text-xs font-bold text-muted-foreground hover:text-red-400">
            Limpar
          </button>
        )}
      </div>
      {pendingBanner}
      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {empty ? (
          <li className="rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground">Toque nos produtos para começar.</li>
        ) : (
          sale.items.map((it) => (
            <SaleLine key={it.uid} item={it} label={labels.get(it.uid)} locked={sale.pending} flash={flashUid === it.uid} onEdit={onEdit} />
          ))
        )}
      </ul>

      <div className="mt-2 border-t border-border pt-2">
        <button type="button" onClick={() => setShowExtra((v) => !v)} className="mb-1 text-xs font-bold text-muted-foreground hover:text-foreground">
          {showExtra ? "▾" : "▸"} Cliente / observação da venda {sale.customerName ? `· ${sale.customerName}` : ""}
        </button>
        {showExtra && (
          <div className="mb-2 grid gap-2">
            <input value={sale.customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Nome do cliente / mesa (opcional)" className={cn(inputCls, "h-10 text-sm")} />
            <input value={sale.notes} onChange={(e) => setNotes(e.target.value)} placeholder="Observação da venda (opcional)" className={cn(inputCls, "h-10 text-sm")} />
          </div>
        )}
        <div className="space-y-0.5 text-sm">
          <div className="flex justify-between text-muted-foreground">
            <span>Subtotal ({totals.units} {totals.units === 1 ? "item" : "itens"})</span>
            <span>{money(totals.subtotal)}</span>
          </div>
          <div className="flex items-center justify-between text-muted-foreground">
            <button type="button" disabled={empty || sale.pending} onClick={onDiscount} className="inline-flex items-center gap-1 font-bold text-primary disabled:opacity-40">
              <Tag className="size-3.5" /> {sale.discount ? `Desconto (${sale.discount.type === "pct" ? `${sale.discount.value}%` : money(sale.discount.value)})` : "Aplicar desconto"}
            </button>
            <span>{totals.discount > 0 ? `- ${money(totals.discount)}` : ""}</span>
          </div>
          <div className="flex items-baseline justify-between pt-1">
            <span className="text-base font-bold">Total</span>
            <span className="font-display text-3xl font-extrabold text-primary">{money(totals.total)}</span>
          </div>
        </div>
        <Btn variant="primary" disabled={empty || sale.pending} onClick={onCheckout} className="mt-2 h-14 w-full text-lg uppercase tracking-wide">
          Finalizar venda
        </Btn>
      </div>
    </section>
  );
}
