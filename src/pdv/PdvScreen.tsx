/** Tela principal do PDV: produtos (esquerda) + venda atual (direita). */
import { useCallback, useEffect, useState } from "react";
import { ArrowDownCircle, ArrowUpCircle, ChefHat, LayoutDashboard, ListOrdered, LogOut, Printer, Receipt, Settings, Wallet, Wifi, WifiOff } from "lucide-react";

import { cn } from "@/lib/utils";
import { isPerUnitProduct } from "@/services/cart-items";
import { findProduct } from "@/services/catalog-menu";
import { CashDialog, ClosureDialog, MovementDialog } from "./CashViews";
import { CheckoutDialog, DiscountDialog } from "./CheckoutDialog";
import { HistoryView } from "./HistoryView";
import { findSaleByRequest, getPdvSettings, loadSale, savePdvSettings, setMyPin, type CashClosure, type CashSummary, type SaleResult } from "./pdv-db";
import { getPrinterPrefs, printKitchenTicket, printReceipt, setPrinterPrefs, type PrinterPrefs } from "./pdv-print";
import { addLines, clearSale, computeTotals, finishSale, getSale, markPending, useSale } from "./pdv-sale";
import { CustomizeDialog, ProductPanel, SalePanel } from "./SalePanels";
import { Btn, ErrorBox, Field, PdvModal, PinInput, inputCls, money, toast, useOnline } from "./ui";

export function PdvScreen({
  name,
  isAdmin,
  session,
  onSession,
  onClosed,
  onLogout,
}: {
  name: string;
  isAdmin: boolean;
  session: CashSummary;
  onSession: (s: CashSummary) => void;
  onClosed: () => void;
  onLogout: () => void;
}) {
  const sale = useSale();
  const online = useOnline();
  const [customize, setCustomize] = useState<{ productId: string; editUid?: string } | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [discount, setDiscountOpen] = useState(false);
  const [done, setDone] = useState<SaleResult | null>(null);
  const [movement, setMovement] = useState<"sangria" | "suprimento" | null>(null);
  const [cash, setCash] = useState(false);
  const [closure, setClosure] = useState<CashClosure | null>(null);
  const [history, setHistory] = useState(false);
  const [settings, setSettings] = useState(false);
  const [mobileSale, setMobileSale] = useState(false);
  const [maxPct, setMaxPct] = useState(0);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void getPdvSettings().then((s) => setMaxPct(s.operator_max_discount_pct)).catch(() => {});
  }, []);

  const onPick = useCallback((id: string) => {
    if (getSale().pending) return toast("Confira a venda pendente antes de continuar.", "err");
    if (isPerUnitProduct(id)) return setCustomize({ productId: id });
    addLines(id, [{ addons: [], obs: "", combo: false, qty: 1 }]);
    toast(`+1 ${findProduct(id)?.name ?? "item"}`);
  }, []);
  const onEdit = useCallback((uid: string) => {
    const it = getSale().items.find((i) => i.uid === uid);
    if (it) setCustomize({ productId: it.id, editUid: uid });
  }, []);

  function afterSale(s: SaleResult) {
    setCheckout(false);
    setMobileSale(false);
    setDone(s);
    const prefs = getPrinterPrefs();
    if (prefs.autoKitchen) printKitchenTicket(s);
    if (prefs.autoReceipt) printReceipt(s);
  }

  async function verifyPending() {
    setChecking(true);
    try {
      const found = await findSaleByRequest(getSale().requestId);
      if (found) {
        finishSale();
        toast(`A venda ${found.order_number} FOI registrada.`);
        setDone(await loadSale(found.id).catch(() => null));
      } else {
        markPending(false);
        toast("A venda não chegou ao servidor. Pode finalizar de novo.");
      }
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setChecking(false);
    }
  }

  const editing = customize?.editUid ? sale.items.find((i) => i.uid === customize.editUid) : undefined;
  const totals = computeTotals(sale);
  const opened = new Date(session.opened_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  const pendingBanner = sale.pending && !checkout ? (
    <div className="mb-2 rounded-lg border border-amber-400/50 bg-amber-400/10 p-3 text-sm">
      <div className="font-bold text-amber-200">A conexão caiu durante o envio da venda.</div>
      <p className="mb-2 text-amber-100/80">Ela pode ou não ter sido registrada. O carrinho está guardado e travado para não duplicar.</p>
      <div className="flex flex-wrap gap-2">
        <Btn variant="primary" disabled={checking} onClick={() => void verifyPending()} className="h-10">{checking ? "Conferindo…" : "Conferir no servidor"}</Btn>
        <Btn disabled={checking} onClick={() => setCheckout(true)} className="h-10">Enviar de novo</Btn>
      </div>
    </div>
  ) : null;

  const hb = "inline-flex h-10 items-center gap-1.5 rounded-lg px-2.5 text-sm font-bold text-muted-foreground hover:bg-secondary hover:text-foreground";

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
      {/* barra superior */}
      <header className="flex min-w-0 shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2">
        <div className="mr-1 shrink-0 whitespace-nowrap font-condensed text-xl uppercase leading-none tracking-wide sm:text-2xl">
          Avilez <span className="text-primary">PDV</span>
        </div>
        <div className="hidden items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-bold text-emerald-300 md:flex">
          <span className="size-2 rounded-full bg-emerald-400" /> Caixa aberto · {opened} · {session.opened_by_name}
        </div>
        <div className={cn("flex items-center gap-1 text-xs font-bold", online ? "text-muted-foreground" : "text-red-300")} title={online ? "Conectado" : "Sem conexão"}>
          {online ? <Wifi className="size-4" /> : <WifiOff className="size-4" />}
          <span className="hidden sm:inline">{online ? name : "SEM CONEXÃO"}</span>
        </div>
        <nav className="ml-auto flex min-w-0 items-center gap-0.5 overflow-x-auto">
          <button type="button" className={hb} onClick={() => setHistory(true)}><ListOrdered className="size-4" /><span className="hidden lg:inline">Vendas</span></button>
          <button type="button" className={hb} onClick={() => setMovement("sangria")}><ArrowUpCircle className="size-4" /><span className="hidden lg:inline">Sangria</span></button>
          <button type="button" className={hb} onClick={() => setMovement("suprimento")}><ArrowDownCircle className="size-4" /><span className="hidden lg:inline">Suprimento</span></button>
          <button type="button" className={hb} onClick={() => setCash(true)}><Wallet className="size-4" /><span className="hidden lg:inline">Caixa</span></button>
          <button type="button" className={hb} onClick={() => setSettings(true)} aria-label="Ajustes"><Settings className="size-4" /></button>
          {isAdmin && <a className={hb} href="/admin" aria-label="Voltar ao Admin"><LayoutDashboard className="size-4" /><span className="hidden xl:inline">Admin</span></a>}
          <button type="button" className={hb} onClick={onLogout} aria-label="Sair"><LogOut className="size-4" /></button>
        </nav>
      </header>
      {!online && <div className="shrink-0 bg-red-500 px-3 py-1.5 text-center text-sm font-bold text-white">Sem conexão: dá para montar a venda, mas ela só é concluída quando o servidor confirmar.</div>}

      {/* conteúdo */}
      <main className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_400px]">
        <ProductPanel onPick={onPick} />
        <div className={cn("min-h-0 flex-col rounded-xl border border-border bg-card p-3 lg:flex", mobileSale ? "fixed inset-0 z-40 flex rounded-none" : "hidden")}>
          {mobileSale && (
            <button type="button" onClick={() => setMobileSale(false)} className="mb-2 self-start text-sm font-bold text-muted-foreground lg:hidden">← Voltar aos produtos</button>
          )}
          <SalePanel onEdit={onEdit} onCheckout={() => setCheckout(true)} onDiscount={() => setDiscountOpen(true)} onClear={() => clearSale()} pendingBanner={pendingBanner} />
        </div>
      </main>

      {/* celular: barra fixa com o total */}
      {!mobileSale && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card p-2 lg:hidden">
          <button type="button" onClick={() => setMobileSale(true)} className="flex h-14 w-full items-center justify-between rounded-lg bg-primary px-4 font-extrabold text-primary-foreground">
            <span>{sale.pending ? "Venda pendente — conferir" : `Ver venda (${totals.units})`}</span>
            <span className="font-display text-xl">{money(totals.total)}</span>
          </button>
        </div>
      )}

      {customize && <CustomizeDialog productId={customize.productId} editing={editing} onClose={() => setCustomize(null)} />}
      <CheckoutDialog open={checkout} onClose={() => setCheckout(false)} onDone={afterSale} isAdmin={isAdmin} />
      <DiscountDialog open={discount} onClose={() => setDiscountOpen(false)} maxPctHint={maxPct} isAdmin={isAdmin} />
      <MovementDialog type={movement} onClose={() => setMovement(null)} onDone={onSession} />
      <CashDialog open={cash} isAdmin={isAdmin} onClose={() => setCash(false)} onSummary={onSession} onClosed={(c) => { setCash(false); setClosure(c); }} />
      <ClosureDialog closure={closure} onClose={() => { setClosure(null); onClosed(); }} />
      <HistoryView open={history} onClose={() => setHistory(false)} isAdmin={isAdmin} />
      <SettingsDialog open={settings} onClose={() => setSettings(false)} isAdmin={isAdmin} onMaxPct={setMaxPct} />
      <SaleDoneDialog sale={done} onClose={() => setDone(null)} />
    </div>
  );
}

function SaleDoneDialog({ sale, onClose }: { sale: SaleResult | null; onClose: () => void }) {
  useEffect(() => {
    if (!sale) return;
    const k = (e: KeyboardEvent) => e.key === "Enter" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [sale, onClose]);
  if (!sale) return null;
  return (
    <PdvModal open onClose={onClose} size="sm" title={`Venda ${sale.order_number}`} description={sale.duplicate ? "Esta venda já estava registrada (envio repetido não duplicou)." : "Registrada e confirmada pelo servidor."}
      footer={<Btn variant="primary" onClick={onClose} className="h-14 w-full text-base uppercase">Nova venda</Btn>}>
      <div className="mb-3 text-center">
        <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Total</div>
        <div className="font-display text-4xl font-extrabold">{money(sale.total)}</div>
        {sale.change > 0 && (
          <div className="mt-2 rounded-xl bg-primary px-4 py-3 text-primary-foreground">
            <div className="text-xs font-bold uppercase">Troco</div>
            <div className="font-display text-4xl font-extrabold">{money(sale.change)}</div>
          </div>
        )}
        <div className="mt-2 text-sm text-muted-foreground">{sale.payments.map((p) => `${p.method} ${money(p.amount)}`).join(" + ")}</div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Btn onClick={() => !printKitchenTicket(sale) && toast("Libere pop-ups para imprimir.", "err")}><ChefHat className="size-4" /> Comanda</Btn>
        <Btn onClick={() => !printReceipt(sale) && toast("Libere pop-ups para imprimir.", "err")}><Receipt className="size-4" /> Comprovante</Btn>
      </div>
    </PdvModal>
  );
}

function SettingsDialog({ open, onClose, isAdmin, onMaxPct }: { open: boolean; onClose: () => void; isAdmin: boolean; onMaxPct: (n: number) => void }) {
  const [prefs, setPrefs] = useState<PrinterPrefs>(getPrinterPrefs);
  const [pin, setPin] = useState("");
  const [extra, setExtra] = useState("");
  const [maxPct, setMax] = useState("0");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setPrefs(getPrinterPrefs());
    setPin("");
    setErr(null);
    if (isAdmin) void getPdvSettings().then((s) => { setExtra(s.extra_payment_methods.join(", ")); setMax(String(s.operator_max_discount_pct)); }).catch(() => {});
  }, [open, isAdmin]);
  function savePrefs(p: PrinterPrefs) {
    setPrefs(p);
    setPrinterPrefs(p);
  }
  async function saveAdmin() {
    setErr(null);
    try {
      const pct = Number(maxPct.replace(",", "."));
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return setErr("Limite de desconto inválido (0 a 100).");
      const methods = extra.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 10);
      await savePdvSettings({ extra_payment_methods: methods, operator_max_discount_pct: pct });
      onMaxPct(pct);
      if (pin) {
        await setMyPin(pin);
        setPin("");
      }
      toast("Configurações salvas");
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  const opt = (on: boolean) => cn("h-11 flex-1 rounded-lg border text-sm font-bold", on ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground");
  return (
    <PdvModal open={open} onClose={onClose} title="Ajustes do PDV" size="md">
      <ErrorBox>{err}</ErrorBox>
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground"><Printer className="size-4" /> Impressora deste aparelho</h3>
      <div className="mb-2 flex gap-2">
        {([80, 58] as const).map((w) => (
          <button key={w} type="button" onClick={() => savePrefs({ ...prefs, width: w })} className={opt(prefs.width === w)}>{w} mm</button>
        ))}
      </div>
      <label className="mb-1 flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={prefs.autoKitchen} onChange={(e) => savePrefs({ ...prefs, autoKitchen: e.target.checked })} /> Imprimir a comanda da cozinha ao finalizar</label>
      <label className="mb-4 flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={prefs.autoReceipt} onChange={(e) => savePrefs({ ...prefs, autoReceipt: e.target.checked })} /> Imprimir o comprovante ao finalizar</label>

      {isAdmin && (
        <>
          <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Administrador</h3>
          <Field label="Seu PIN de autorização (4 a 8 números)" hint="Usado para autorizar, no balcão, ações de operadores (cancelar, desconto especial, reabrir caixa).">
            <PinInput value={pin} onChange={setPin} />
          </Field>
          <Field label="Outras formas de pagamento" hint="Separe por vírgula. Ex.: Vale-refeição, Fiado">
            <input value={extra} onChange={(e) => setExtra(e.target.value)} className={inputCls} />
          </Field>
          <Field label="Desconto que o operador pode dar sem PIN (%)">
            <input inputMode="decimal" value={maxPct} onChange={(e) => setMax(e.target.value.replace(/[^\d.,]/g, ""))} className={inputCls} />
          </Field>
          <Btn variant="primary" onClick={() => void saveAdmin()} className="w-full">Salvar</Btn>
        </>
      )}
    </PdvModal>
  );
}
