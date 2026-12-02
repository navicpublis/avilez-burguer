/** Fechamento da venda: pagamentos (integral/dividido), troco, autorização. */
import { useEffect, useMemo, useRef, useState } from "react";
import { Banknote, CreditCard, QrCode, Wallet, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { BASE_METHODS, createSale, getPdvSettings, type SaleResult } from "./pdv-db";
import { computeTotals, finishSale, getSale, markPending, remoteItems, setDiscount, useSale, type PdvDiscount } from "./pdv-sale";
import { Btn, ErrorBox, Field, MoneyInput, PdvModal, PinInput, inputCls, money, moneyInput, parseMoney } from "./ui";

interface PayRow {
  key: number;
  method: string;
  amount: string;
  received: string;
}

const ICON: Record<string, typeof Banknote> = { Dinheiro: Banknote, PIX: QrCode, "Cartão de Débito": CreditCard, "Cartão de Crédito": CreditCard };
const cents = (n: number) => Math.round(n * 100);

export function CheckoutDialog({ open, onClose, onDone, isAdmin }: { open: boolean; onClose: () => void; onDone: (s: SaleResult) => void; isAdmin: boolean }) {
  const sale = useSale();
  const totals = useMemo(() => computeTotals(sale), [sale.items, sale.discount]);
  const [methods, setMethods] = useState<string[]>([...BASE_METHODS]);
  const [rows, setRows] = useState<PayRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [needPin, setNeedPin] = useState(false);
  const [pin, setPin] = useState("");
  const [stockShort, setStockShort] = useState(false);
  const [allowNegative, setAllowNegative] = useState(false);
  const [sending, setSending] = useState(false);
  const busy = useRef(false); // trava contra duplo clique (além do id único no servidor)

  useEffect(() => {
    if (!open) return;
    setRows([]);
    setError(null);
    setNeedPin(false);
    setPin("");
    setStockShort(false);
    setAllowNegative(false);
    void getPdvSettings()
      .then((s) => setMethods([...BASE_METHODS, ...s.extra_payment_methods]))
      .catch(() => setMethods([...BASE_METHODS]));
  }, [open]);

  const paid = rows.reduce((s, r) => s + (Number.isFinite(parseMoney(r.amount)) ? parseMoney(r.amount) : 0), 0);
  const remaining = (cents(totals.total) - cents(paid)) / 100;
  const change = rows.reduce((s, r) => {
    if (r.method !== "Dinheiro") return s;
    const a = parseMoney(r.amount);
    const rec = parseMoney(r.received);
    return Number.isFinite(a) && Number.isFinite(rec) && rec > a ? s + (cents(rec) - cents(a)) / 100 : s;
  }, 0);

  function addMethod(m: string) {
    const rest = Math.max(remaining, 0);
    setRows((prev) => [...prev, { key: Date.now(), method: m, amount: moneyInput(rest > 0 ? rest : 0), received: "" }]);
    setError(null);
  }
  function patch(key: number, p: Partial<PayRow>) {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...p } : r)));
  }

  function validate(): string | null {
    if (totals.total > 0 && rows.length === 0) return "Escolha a forma de pagamento.";
    for (const r of rows) {
      const a = parseMoney(r.amount);
      if (!Number.isFinite(a) || a <= 0) return `Informe o valor em ${r.method}.`;
      if (r.method === "Dinheiro" && r.received.trim()) {
        const rec = parseMoney(r.received);
        if (!Number.isFinite(rec) || rec < a) return "O valor recebido em dinheiro é menor que o valor a pagar.";
      }
    }
    if (cents(paid) !== cents(totals.total)) {
      return remaining > 0 ? `Faltam ${money(remaining)} para fechar o total.` : `Os pagamentos passam ${money(-remaining)} do total. Para troco, use "Recebido" no dinheiro.`;
    }
    return null;
  }

  async function submit() {
    if (busy.current) return;
    const v = validate();
    if (v) return setError(v);
    busy.current = true;
    setSending(true);
    setError(null);
    const s = getSale();
    // marca "enviando": se a página fechar/cair agora, a venda fica pendente
    // de conferência e não pode ser editada nem reenviada com outro id
    markPending(true);
    try {
      const res = await createSale({
        client_request_id: s.requestId,
        items: remoteItems(s),
        payments: rows.map((r) => ({
          method: r.method,
          amount: parseMoney(r.amount),
          received: r.method === "Dinheiro" && r.received.trim() ? parseMoney(r.received) : null,
        })),
        discount: s.discount,
        customer_name: s.customerName,
        notes: s.notes,
        allow_negative_stock: allowNegative,
        authorization_pin: pin || undefined,
      });
      // confirmado pelo servidor → só agora a venda é dada como concluída
      finishSale();
      onDone(res);
    } catch (e) {
      const err = e as { code?: string; network?: boolean; message?: string };
      if (err.network) {
        // sem resposta: NÃO sabemos se gravou. Mantém o carrinho travado e o
        // mesmo id: reenviar devolve a mesma venda (sem duplicar).
        setError("Conexão perdida. A venda NÃO foi confirmada. O carrinho foi mantido — confira a internet e toque em Finalizar de novo (não duplica).");
      } else {
        markPending(false); // o servidor recusou: nada foi gravado
        if (err.code === "AUTORIZACAO_NECESSARIA" || err.code === "PIN_INCORRETO") setNeedPin(true);
        if (err.code === "ESTOQUE_INSUFICIENTE") setStockShort(true);
        setError(err.message ?? "Não foi possível finalizar.");
      }
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  const canSubmit = !sending && (totals.total === 0 || rows.length > 0);

  return (
    <PdvModal
      open={open}
      onClose={() => !sending && onClose()}
      size="lg"
      title="Finalizar venda"
      description={`${totals.units} ${totals.units === 1 ? "item" : "itens"}${sale.customerName ? ` · ${sale.customerName}` : ""}`}
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm">
            {remaining > 0 ? (
              <span className="font-bold text-red-300">Falta {money(remaining)}</span>
            ) : remaining < 0 ? (
              <span className="font-bold text-red-300">Passou {money(-remaining)}</span>
            ) : (
              <span className="font-bold text-emerald-300">Pagamento confere ✓</span>
            )}
            {change > 0 && <span className="ml-3 font-display text-lg font-extrabold text-primary">Troco {money(change)}</span>}
          </div>
          <Btn variant="primary" disabled={!canSubmit} onClick={() => void submit()} className="h-14 px-8 text-base uppercase">
            {sending ? "Enviando…" : `Confirmar ${money(totals.total)}`}
          </Btn>
        </div>
      }
    >
      <div className="mb-4 flex items-baseline justify-between rounded-xl bg-secondary px-4 py-3">
        <span className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Total</span>
        <span className="font-display text-4xl font-extrabold text-primary">{money(totals.total)}</span>
      </div>

      <ErrorBox>{error}</ErrorBox>

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {methods.map((m) => {
          const Icon = ICON[m] ?? Wallet;
          return (
            <button key={m} type="button" disabled={sending} onClick={() => addMethod(m)} className="flex h-16 flex-col items-center justify-center gap-1 rounded-xl border border-border bg-card text-sm font-bold hover:border-primary disabled:opacity-50">
              <Icon className="size-5 text-primary" />
              {m}
            </button>
          );
        })}
      </div>
      {rows.length === 0 && totals.total > 0 && <p className="mb-3 text-center text-sm text-muted-foreground">Toque numa forma de pagamento. Para dividir, toque em outra depois.</p>}

      <div className="space-y-2">
        {rows.map((r) => {
          const a = parseMoney(r.amount);
          const rec = parseMoney(r.received);
          const troco = r.method === "Dinheiro" && Number.isFinite(a) && Number.isFinite(rec) && rec > a ? rec - a : 0;
          return (
            <div key={r.key} className="rounded-xl border border-border bg-card p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-bold">{r.method}</span>
                <button type="button" aria-label={`Remover ${r.method}`} disabled={sending} onClick={() => setRows((p) => p.filter((x) => x.key !== r.key))} className="rounded-md p-1 text-muted-foreground hover:bg-secondary">
                  <X className="size-4" />
                </button>
              </div>
              <div className={cn("grid gap-2", r.method === "Dinheiro" && "sm:grid-cols-2")}>
                <Field label="Valor a pagar">
                  <MoneyInput value={r.amount} onChange={(v) => patch(r.key, { amount: v })} ariaLabel={`Valor em ${r.method}`} />
                </Field>
                {r.method === "Dinheiro" && (
                  <Field label="Recebido (para troco)" hint={troco > 0 ? <span className="font-bold text-primary">Troco: {money(troco)}</span> : "Opcional"}>
                    <MoneyInput value={r.received} onChange={(v) => patch(r.key, { received: v })} ariaLabel="Valor recebido em dinheiro" />
                  </Field>
                )}
              </div>
              {r.method === "Dinheiro" && Number.isFinite(a) && (
                <div className="flex flex-wrap gap-1.5">
                  {[a, 10, 20, 50, 100, 200].filter((x, i, arr) => x >= a && arr.indexOf(x) === i).slice(0, 5).map((x) => (
                    <button key={x} type="button" onClick={() => patch(r.key, { received: moneyInput(x) })} className="h-9 rounded-md border border-border px-3 text-xs font-bold hover:border-primary">
                      {x === a ? "Valor exato" : money(x)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {stockShort && (
        <label className="mt-3 flex items-start gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm">
          <input type="checkbox" className="mt-1 size-4" checked={allowNegative} onChange={(e) => { setAllowNegative(e.target.checked); if (e.target.checked && !isAdmin) setNeedPin(true); }} />
          <span>Vender mesmo assim, deixando o estoque negativo {isAdmin ? "(você é administrador)" : "— precisa do PIN do administrador"}.</span>
        </label>
      )}
      {needPin && !isAdmin && (
        <div className="mt-3 rounded-lg border border-border p-3">
          <Field label="Autorização do administrador" hint="Desconto acima do limite ou estoque negativo precisam do PIN de um administrador.">
            <PinInput value={pin} onChange={setPin} autoFocus />
          </Field>
        </div>
      )}
    </PdvModal>
  );
}

export function DiscountDialog({ open, onClose, maxPctHint, isAdmin }: { open: boolean; onClose: () => void; maxPctHint: number; isAdmin: boolean }) {
  const sale = useSale();
  const [type, setType] = useState<PdvDiscount["type"]>("pct");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setType(sale.discount?.type ?? "pct");
    setValue(sale.discount ? String(sale.discount.value).replace(".", ",") : "");
    setReason(sale.discount?.reason ?? "");
    setErr(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const subtotal = computeTotals({ items: sale.items, discount: null }).subtotal;
  const v = parseMoney(value);
  const preview = computeTotals({ items: sale.items, discount: Number.isFinite(v) && v > 0 ? { type, value: v, reason } : null });

  function apply() {
    if (!Number.isFinite(v) || v <= 0) return setErr("Informe o valor do desconto.");
    if (type === "pct" && v > 100) return setErr("Máximo 100%.");
    if (type === "fixed" && v > subtotal) return setErr("O desconto não pode passar do subtotal.");
    if (!reason.trim()) return setErr("Informe o motivo do desconto.");
    setDiscount({ type, value: v, reason: reason.trim() });
    onClose();
  }
  const overLimit = !isAdmin && preview.discount > Math.round(subtotal * maxPctHint) / 100;
  return (
    <PdvModal
      open={open}
      onClose={onClose}
      size="sm"
      title="Desconto"
      description={`Subtotal ${money(subtotal)}`}
      footer={
        <div className="flex gap-2">
          {sale.discount && (
            <Btn onClick={() => { setDiscount(null); onClose(); }} className="flex-1">
              Remover
            </Btn>
          )}
          <Btn variant="primary" onClick={apply} className="flex-1">
            Aplicar {preview.discount > 0 ? `− ${money(preview.discount)}` : ""}
          </Btn>
        </div>
      }
    >
      <ErrorBox>{err}</ErrorBox>
      <div className="mb-3 grid grid-cols-2 gap-2">
        {(["pct", "fixed"] as const).map((t) => (
          <button key={t} type="button" onClick={() => setType(t)} className={cn("h-11 rounded-lg border text-sm font-bold", type === t ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground")}>
            {t === "pct" ? "Porcentagem (%)" : "Valor (R$)"}
          </button>
        ))}
      </div>
      <Field label={type === "pct" ? "Desconto em %" : "Desconto em R$"}>
        <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d.,]/g, ""))} className={inputCls} autoFocus aria-label="Valor do desconto" />
      </Field>
      <Field label="Motivo (obrigatório)">
        <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} placeholder="Ex.: cliente fiel, cortesia" />
      </Field>
      {overLimit && <p className="text-sm font-semibold text-amber-300">Acima do seu limite: ao finalizar, será pedido o PIN de um administrador.</p>}
    </PdvModal>
  );
}
