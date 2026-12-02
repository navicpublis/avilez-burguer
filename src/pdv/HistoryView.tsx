/** Vendas do PDV: lista paginada no servidor, relatório, reimpressão, cancelamento. */
import { useEffect, useMemo, useState } from "react";
import { ChefHat, Download, Printer, Receipt, XCircle } from "lucide-react";

import { cn } from "@/lib/utils";
import { feedRange, type FeedPeriod } from "@/services/orders-feed";
import { STATUS_META, type OrderStatus } from "@/services/order-status";
import { useCatalog } from "@/hooks";
import {
  BASE_METHODS,
  cancelSale,
  cashHistory,
  getPdvSettings,
  loadSale,
  pdvReport,
  salesPage,
  setSaleStatus,
  type PdvFilters,
  type PdvReport,
  type PdvSaleRow,
} from "./pdv-db";
import { printCashClosure, printKitchenTicket, printReceipt, printSalesReport } from "./pdv-print";
import { AuthorizeDialog } from "./CashViews";
import { Btn, ErrorBox, PdvModal, inputCls, money, toast } from "./ui";

const PERIODS: { key: FeedPeriod; label: string }[] = [
  { key: "hoje", label: "Hoje" },
  { key: "ontem", label: "Ontem" },
  { key: "7d", label: "7 dias" },
  { key: "30d", label: "30 dias" },
  { key: "custom", label: "Período" },
];
const dt = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export function HistoryView({ open, onClose, isAdmin }: { open: boolean; onClose: () => void; isAdmin: boolean }) {
  const catalog = useCatalog();
  const [period, setPeriod] = useState<FeedPeriod>("hoje");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [operator, setOperator] = useState("");
  const [method, setMethod] = useState("");
  const [product, setProduct] = useState("");
  const [methods, setMethods] = useState<string[]>([...BASE_METHODS]);
  const [rows, setRows] = useState<PdvSaleRow[]>([]);
  const [cursor, setCursor] = useState<{ createdAt: string; id: string } | null>(null);
  const [report, setReport] = useState<PdvReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<"vendas" | "relatorio" | "caixas">("vendas");
  const [cancelRow, setCancelRow] = useState<PdvSaleRow | null>(null);
  const [restock, setRestock] = useState(true);
  const [operators, setOperators] = useState<{ id: string; name: string }[]>([]);

  // operador: só o caixa aberto (o servidor garante); admin: filtros de período
  const filters: PdvFilters = useMemo(() => {
    const r = isAdmin ? feedRange({ period, customFrom: from, customTo: to }) : {};
    return { ...r, operator: operator || null, method: method || null, product: product || null };
  }, [isAdmin, period, from, to, operator, method, product]);
  const customIncomplete = isAdmin && period === "custom" && (!from || !to);

  async function load(reset = true) {
    if (customIncomplete) return;
    setLoading(true);
    setErr(null);
    try {
      const pg = await salesPage(filters, reset ? null : cursor);
      setRows((prev) => (reset ? pg.rows : [...prev, ...pg.rows.filter((r) => !prev.some((p) => p.id === r.id))]));
      setCursor(pg.next);
      if (reset && isAdmin) {
        const rep = await pdvReport(filters);
        setReport(rep);
        if (!operator) setOperators(rep.by_operator.filter((o) => o.operator_id).map((o) => ({ id: o.operator_id, name: o.name || "—" })));
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    void load(true);
    void getPdvSettings().then((s) => setMethods([...BASE_METHODS, ...s.extra_payment_methods])).catch(() => {});
  }, [open, filters]); // eslint-disable-line react-hooks/exhaustive-deps

  async function reprint(r: PdvSaleRow, kind: "kitchen" | "receipt") {
    try {
      const s = await loadSale(r.id);
      if (!(kind === "kitchen" ? printKitchenTicket(s) : printReceipt(s))) toast("Libere pop-ups para imprimir.", "err");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }
  async function status(r: PdvSaleRow, st: "producao" | "entregue") {
    try {
      await setSaleStatus(r.id, st);
      setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, status: st } : x)));
    } catch (e) {
      toast((e as Error).message, "err");
    }
  }

  async function exportCsv() {
    setLoading(true);
    try {
      const all: PdvSaleRow[] = [];
      let cur: { createdAt: string; id: string } | null = null;
      for (let i = 0; i < 50; i++) {
        const pg = await salesPage(filters, cur, 100);
        all.push(...pg.rows);
        cur = pg.next;
        if (!cur) break;
      }
      const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const head = ["Venda", "Data", "Status", "Operador", "Cliente", "Itens", "Desconto", "Total", "Pagamentos", "Motivo cancelamento"];
      const lines = all.map((r) =>
        [r.order_number, dt(r.created_at), STATUS_META[r.status as OrderStatus]?.label ?? r.status, r.operator_name, r.customer_name, r.item_count,
          r.discount.toFixed(2).replace(".", ","), r.total.toFixed(2).replace(".", ","),
          r.payments.map((p) => `${p.method} ${Number(p.amount).toFixed(2).replace(".", ",")}`).join(" + "), r.cancellation_reason ?? ""].map(esc).join(";")
      );
      const blob = new Blob(["﻿" + [head.map(esc).join(";"), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `vendas-pdv-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast(`${all.length} vendas exportadas`);
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setLoading(false);
    }
  }

  const chip = (on: boolean) => cn("h-9 shrink-0 rounded-full border px-3 text-sm font-bold", on ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground");
  const periodLabel = period === "custom" ? `${from} a ${to}` : PERIODS.find((p) => p.key === period)?.label ?? "";

  return (
    <PdvModal open={open} onClose={onClose} size="xl" title="Vendas do PDV" description={isAdmin ? "Histórico e relatório (consultas paginadas no servidor)" : "Vendas do caixa aberto"}>
      {isAdmin && (
        <div className="mb-3 flex gap-1.5">
          {(["vendas", "relatorio", "caixas"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)} className={chip(tab === t)}>
              {t === "vendas" ? "Vendas" : t === "relatorio" ? "Relatório" : "Caixas fechados"}
            </button>
          ))}
        </div>
      )}
      {isAdmin && tab !== "caixas" && (
        <div className="mb-3 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {PERIODS.map((p) => (
              <button key={p.key} type="button" onClick={() => setPeriod(p.key)} className={chip(period === p.key)}>
                {p.label}
              </button>
            ))}
          </div>
          {period === "custom" && (
            <div className="flex flex-wrap gap-2">
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={cn(inputCls, "h-10 w-auto")} aria-label="De" />
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={cn(inputCls, "h-10 w-auto")} aria-label="Até" />
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-3">
            <select value={operator} onChange={(e) => setOperator(e.target.value)} className={cn(inputCls, "h-10 text-sm")} aria-label="Operador">
              <option value="">Todos os operadores</option>
              {operators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <select value={method} onChange={(e) => setMethod(e.target.value)} className={cn(inputCls, "h-10 text-sm")} aria-label="Forma de pagamento">
              <option value="">Todas as formas</option>
              {methods.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <select value={product} onChange={(e) => setProduct(e.target.value)} className={cn(inputCls, "h-10 text-sm")} aria-label="Produto">
              <option value="">Todos os produtos</option>
              {catalog.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        </div>
      )}

      <ErrorBox>{err}</ErrorBox>
      {customIncomplete && <p className="py-4 text-center text-sm text-muted-foreground">Escolha as duas datas.</p>}

      {tab === "caixas" ? (
        <CashHistory />
      ) : tab === "relatorio" && report ? (
        <div>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Faturamento", money(report.revenue)],
              ["Vendas", String(report.sales_count)],
              ["Ticket médio", money(report.avg_ticket)],
              ["Descontos", money(report.discount_total)],
            ].map(([l, v]) => (
              <div key={l} className="rounded-xl bg-secondary p-3"><div className="text-xs font-bold uppercase text-muted-foreground">{l}</div><div className="font-display text-xl font-extrabold">{v}</div></div>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <Table title="Formas de pagamento" rows={report.by_method.map((m) => [`${m.method} (${m.count})`, money(m.total)])} />
            <Table title="Mais vendidos" rows={report.top_products.map((p) => [`${p.qty}x ${p.name}`, money(p.revenue)])} />
            <Table title="Operadores" rows={report.by_operator.map((o) => [`${o.name || "—"} (${o.count})`, money(o.total)])} />
            <Table title={`Cancelamentos: ${report.cancelled_count}`} rows={[["Valor cancelado", money(report.cancelled_total)]]} />
            <Table title="Movimentações de caixa" rows={report.cash_movements.slice(0, 15).map((m) => [`${m.type === "sangria" ? "Sangria" : "Suprimento"} · ${m.reason}${m.cancelled ? " (cancelada)" : ""}`, money(m.amount)])} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Btn onClick={() => printSalesReport(report, periodLabel)}><Printer className="size-4" /> Imprimir relatório</Btn>
            <Btn onClick={() => void exportCsv()} disabled={loading}><Download className="size-4" /> Exportar vendas (CSV)</Btn>
          </div>
        </div>
      ) : (
        <>
          {rows.length === 0 && !loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nenhuma venda neste filtro.</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {rows.map((r) => {
                const meta = STATUS_META[r.status as OrderStatus];
                const cancelled = r.status === "cancelado";
                return (
                  <li key={r.id} className={cn("px-3 py-2.5", cancelled && "opacity-60")}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div className="font-bold">
                        {r.order_number} <span className="text-xs font-semibold text-muted-foreground">· {dt(r.created_at)} · {r.operator_name}{r.customer_name && r.customer_name !== "Balcão" ? ` · ${r.customer_name}` : ""}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {meta && <span className={cn("rounded-full px-2 py-0.5 text-xs font-bold", meta.badge)}>{meta.label}</span>}
                        <span className={cn("font-display text-lg font-extrabold", cancelled && "line-through")}>{money(r.total)}</span>
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {r.item_count} {r.item_count === 1 ? "item" : "itens"} · {r.payments.map((p) => `${p.method} ${money(Number(p.amount))}`).join(" + ")}
                      {r.discount > 0 && ` · desconto ${money(r.discount)}`}
                      {cancelled && r.cancellation_reason && ` · cancelada por ${r.cancelled_by_name}: ${r.cancellation_reason}`}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <SmallBtn onClick={() => void reprint(r, "kitchen")}><ChefHat className="size-3.5" /> Comanda</SmallBtn>
                      <SmallBtn onClick={() => void reprint(r, "receipt")}><Receipt className="size-3.5" /> Comprovante</SmallBtn>
                      {!cancelled && r.status === "confirmado" && <SmallBtn onClick={() => void status(r, "producao")}>Em produção</SmallBtn>}
                      {!cancelled && (r.status === "confirmado" || r.status === "producao") && <SmallBtn onClick={() => void status(r, "entregue")}>Entregue</SmallBtn>}
                      {!cancelled && <SmallBtn danger onClick={() => { setRestock(true); setCancelRow(r); }}><XCircle className="size-3.5" /> Cancelar</SmallBtn>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {cursor && (
            <div className="mt-3 flex justify-center">
              <Btn onClick={() => void load(false)} disabled={loading}>{loading ? "Carregando…" : "Carregar mais"}</Btn>
            </div>
          )}
          {isAdmin && rows.length > 0 && (
            <div className="mt-3 flex justify-end">
              <Btn variant="ghost" onClick={() => void exportCsv()} disabled={loading}><Download className="size-4" /> Exportar CSV</Btn>
            </div>
          )}
        </>
      )}

      <AuthorizeDialog
        open={!!cancelRow}
        isAdmin={isAdmin}
        title={`Cancelar ${cancelRow?.order_number ?? ""}`}
        description={cancelRow ? `Total ${money(cancelRow.total)}. A venda fica registrada como cancelada (não é apagada).` : ""}
        confirmLabel="Cancelar venda"
        extra={
          <label className="mb-3 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={restock} onChange={(e) => setRestock(e.target.checked)} />
            <span>Devolver os ingredientes ao estoque (desmarque se o lanche já foi feito).</span>
          </label>
        }
        onClose={() => setCancelRow(null)}
        onConfirm={async (reason, pin) => {
          const r = await cancelSale(cancelRow!.id, reason, restock, pin);
          toast(r.restocked ? "Venda cancelada e estoque devolvido" : "Venda cancelada");
          await load(true);
        }}
      />
    </PdvModal>
  );
}

function SmallBtn({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cn("inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-xs font-bold", danger ? "text-red-300 hover:bg-red-500/10" : "text-muted-foreground hover:bg-secondary hover:text-foreground")}>
      {children}
    </button>
  );
}

function Table({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">{title}</div>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">—</p> : rows.map(([a, b], i) => (
        <div key={i} className="flex justify-between gap-2 py-0.5 text-sm"><span className="min-w-0 truncate">{a}</span><span className="shrink-0 font-bold">{b}</span></div>
      ))}
    </div>
  );
}

function CashHistory() {
  const [list, setList] = useState<Awaited<ReturnType<typeof cashHistory>>>([]);
  useEffect(() => {
    void cashHistory(30).then(setList).catch(() => setList([]));
  }, []);
  if (!list.length) return <p className="py-8 text-center text-sm text-muted-foreground">Nenhum caixa registrado.</p>;
  return (
    <ul className="divide-y divide-border rounded-xl border border-border">
      {list.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
          <div>
            <div className="font-bold">{dt(c.opened_at)} → {c.closed_at ? dt(c.closed_at) : <span className="text-emerald-300">aberto</span>}</div>
            <div className="text-xs text-muted-foreground">
              Abertura {c.opened_by_name} ({money(Number(c.opening_amount))}){c.closed_by_name ? ` · fechamento ${c.closed_by_name}` : ""}
              {c.closures > 1 && ` · ${c.closures} fechamentos (reaberto)`}
            </div>
          </div>
          {c.last_closure && (
            <div className="flex items-center gap-2">
              <span className={cn("font-bold", Number(c.last_closure.difference) < 0 ? "text-red-300" : Number(c.last_closure.difference) > 0 ? "text-emerald-300" : "")}>
                Dif. {money(Number(c.last_closure.difference))}
              </span>
              <SmallBtn onClick={() => printCashClosure({ ...c.last_closure!, expected_cash: Number(c.last_closure!.expected_cash), counted_cash: Number(c.last_closure!.counted_cash), difference: Number(c.last_closure!.difference) })}>
                <Printer className="size-3.5" /> Relatório
              </SmallBtn>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
