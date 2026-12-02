/**
 * pdv-print.ts — impressão térmica do PDV (58 mm ou 80 mm, só preto).
 *   • Comanda da cozinha: nº, horário, cada unidade com adicionais (qtd) e
 *     observação — letra grande, sem preços.
 *   • Comprovante: Avilez Burguer, nº, data/hora, itens, desconto, total,
 *     pagamentos e troco.
 *   • Relatórios: fechamento de caixa e relatório de vendas.
 * A largura fica salva NESTE aparelho (cada balcão tem sua impressora).
 */
import { formatCurrency } from "@/utils/format";
import { normalizeItem, type OrderItem } from "@/services/order-items";
import { siteConfig } from "@/services/site-config";
import type { CashClosure, CashSummary, PdvReport, SaleResult } from "./pdv-db";

const PREF_KEY = "avilez_pdv_printer";
export interface PrinterPrefs {
  width: 58 | 80;
  /** imprimir a comanda da cozinha automaticamente ao finalizar */
  autoKitchen: boolean;
  /** imprimir o comprovante automaticamente ao finalizar */
  autoReceipt: boolean;
}
export function getPrinterPrefs(): PrinterPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
    return { width: p.width === 58 ? 58 : 80, autoKitchen: p.autoKitchen === true, autoReceipt: p.autoReceipt === true };
  } catch {
    return { width: 80, autoKitchen: false, autoReceipt: false };
  }
}
export function setPrinterPrefs(p: PrinterPrefs) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

function esc(s: string): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
const dt = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
const hm = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

function page(title: string, body: string, width: 58 | 80): string {
  // área útil: 80 mm → ~72 mm; 58 mm → ~48 mm
  const w = width === 58 ? 48 : 72;
  const fs = width === 58 ? 11 : 12.5;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
  @page { margin: 2mm; }
  * { box-sizing: border-box; }
  body { margin: 0 auto; width: 100%; max-width: ${w}mm; padding: 1mm; color: #000; background: #fff;
         font-family: "Courier New", ui-monospace, monospace; font-size: ${fs}px; line-height: 1.3; }
  h1 { font-size: ${fs + 5}px; margin: 0; text-align: center; letter-spacing: .5px; }
  .c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; }
  .big { font-size: ${fs + 4}px; font-weight: 700; }
  .huge { font-size: ${fs + 9}px; font-weight: 700; text-align: center; }
  hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; }
  .row > span:last-child { white-space: nowrap; }
  .it { margin: 3px 0 5px; word-break: break-word; overflow-wrap: anywhere; }
  .sub { padding-left: 8px; }
  .obs { padding-left: 8px; font-weight: 700; }
  </style></head><body>${body}<script>window.onload=function(){setTimeout(function(){window.focus();window.print();},150)}<\/script></body></html>`;
}

function open(html: string): boolean {
  const win = window.open("", "_blank", "width=420,height=640");
  if (!win) return false;
  win.document.open();
  win.document.write(html);
  win.document.close();
  return true;
}

/** Bloco de um item (cozinha: sem preço; comprovante: com preço). */
function itemBlock(it: OrderItem, withPrice: boolean, kitchen: boolean): string {
  const v = normalizeItem(it);
  const title = `${v.qty}x ${esc(v.name)}${v.unitLabel ? ` (${esc(v.unitLabel)})` : ""}`;
  const rows: string[] = [];
  rows.push(withPrice ? `<div class="row b"><span>${title}</span><span>${formatCurrency(v.lineTotal)}</span></div>` : `<div class="${kitchen ? "big" : "b"}">${title}</div>`);
  if (withPrice && v.addons.length && v.basePrice != null) rows.push(`<div class="row sub"><span>base</span><span>${formatCurrency(v.basePrice)}</span></div>`);
  v.addons.forEach((a) => {
    const price = withPrice && a.total ? `<span>${formatCurrency(a.total)}</span>` : "<span></span>";
    rows.push(`<div class="row sub${kitchen ? " b" : ""}"><span>+ ${a.qty}x ${esc(a.name)}</span>${price}</div>`);
  });
  if (kitchen && !v.addons.length) rows.push(`<div class="sub">sem adicionais</div>`);
  if (v.obs) rows.push(`<div class="obs">OBS: ${esc(v.obs)}</div>`);
  if (withPrice && v.qty > 1) rows.push(`<div class="row sub"><span>${v.qty} × ${formatCurrency(v.unitPrice)}</span><span></span></div>`);
  return `<div class="it">${rows.join("")}</div>`;
}

export function kitchenTicketHtml(s: SaleResult, width: 58 | 80 = getPrinterPrefs().width): string {
  const body = `
    <div class="huge">${esc(s.order_number)}</div>
    <div class="c b">BALCÃO · ${hm(s.created_at)}</div>
    ${s.customer_name && s.customer_name !== "Balcão" ? `<div class="c big">${esc(s.customer_name)}</div>` : ""}
    <hr>${s.items.map((i) => itemBlock(i, false, true)).join("<hr>")}<hr>
    ${s.notes ? `<div class="obs">OBS DA VENDA: ${esc(s.notes)}</div><hr>` : ""}
    <div class="c">${s.items.reduce((a, i) => a + i.qty, 0)} item(ns)</div>`;
  return page(`Comanda ${s.order_number}`, body, width);
}

export function receiptHtml(s: SaleResult, width: 58 | 80 = getPrinterPrefs().width): string {
  const pays = s.payments
    .map((p) => `<div class="row"><span>${esc(p.method)}</span><span>${formatCurrency(p.amount)}</span></div>${p.received ? `<div class="row sub"><span>recebido</span><span>${formatCurrency(p.received)}</span></div>` : ""}`)
    .join("");
  const body = `
    <h1>AVILEZ BURGUER</h1>
    <div class="c">${esc(siteConfig.contact.whatsappDisplay)} · ${esc(siteConfig.contact.instagramHandle)}</div>
    <hr>
    <div class="row b"><span>${esc(s.order_number)}</span><span>${dt(s.created_at)}</span></div>
    <div>Operador: ${esc(s.operator_name || "")}</div>
    ${s.customer_name && s.customer_name !== "Balcão" ? `<div>Cliente: ${esc(s.customer_name)}</div>` : ""}
    <hr>${s.items.map((i) => itemBlock(i, true, false)).join("")}<hr>
    <div class="row"><span>Subtotal</span><span>${formatCurrency(s.subtotal)}</span></div>
    ${s.discount > 0 ? `<div class="row"><span>Desconto</span><span>- ${formatCurrency(s.discount)}</span></div>` : ""}
    <div class="row big"><span>TOTAL</span><span>${formatCurrency(s.total)}</span></div>
    <hr><div class="b">Pagamento</div>${pays}
    ${s.change > 0 ? `<div class="row big"><span>TROCO</span><span>${formatCurrency(s.change)}</span></div>` : ""}
    <hr><div class="c">Obrigado pela preferência!</div>
    <div class="c">Documento sem valor fiscal</div>`;
  return page(`Comprovante ${s.order_number}`, body, width);
}

export function printKitchenTicket(s: SaleResult) {
  return open(kitchenTicketHtml(s));
}
export function printReceipt(s: SaleResult) {
  return open(receiptHtml(s));
}

function summaryRows(s: CashSummary): string {
  const r = (l: string, v: number, b = false) => `<div class="row${b ? " b" : ""}"><span>${l}</span><span>${formatCurrency(v)}</span></div>`;
  return [
    r("Valor inicial", s.opening_amount),
    r("Vendas em dinheiro", s.cash_sales),
    r("Vendas em PIX", s.pix_sales),
    r("Vendas em cartões", s.card_sales),
    s.other_sales ? r("Outras formas", s.other_sales) : "",
    r(`Suprimentos (${s.suprimentos_count})`, s.suprimentos),
    r(`Sangrias (${s.sangrias_count})`, -s.sangrias),
    "<hr>",
    r("Dinheiro esperado", s.expected_cash, true),
    "<hr>",
    `<div class="row"><span>Vendas</span><span>${s.sales_count}</span></div>`,
    r("Total vendido", s.sales_total, true),
    r("Descontos", s.discount_total),
    `<div class="row"><span>Cancelamentos</span><span>${s.cancelled_count} (${formatCurrency(s.cancelled_total)})</span></div>`,
  ].join("");
}

export function printCashClosure(c: CashClosure) {
  const s = c.summary;
  const body = `
    <h1>FECHAMENTO DE CAIXA</h1><div class="c">Avilez Burguer</div><hr>
    <div>Abertura: ${dt(s.opened_at)} — ${esc(s.opened_by_name)}</div>
    <div>Fechamento: ${dt(c.closed_at)} — ${esc(c.closed_by_name)}</div><hr>
    ${summaryRows(s)}<hr>
    <div class="row b"><span>Contado</span><span>${formatCurrency(c.counted_cash)}</span></div>
    <div class="row big"><span>Diferença</span><span>${formatCurrency(c.difference)}</span></div>
    ${c.notes ? `<div class="obs">Obs.: ${esc(c.notes)}</div>` : ""}
    <hr><div class="c">Assinatura: ____________________</div>`;
  return open(page("Fechamento de caixa", body, getPrinterPrefs().width));
}

export function printCashSummary(s: CashSummary) {
  const body = `<h1>RESUMO DO CAIXA</h1><div class="c">${dt(new Date().toISOString())}</div><hr>${summaryRows(s)}`;
  return open(page("Resumo do caixa", body, getPrinterPrefs().width));
}

export function printSalesReport(r: PdvReport, periodLabel: string) {
  const body = `
    <h1>RELATÓRIO PDV</h1><div class="c">${esc(periodLabel)}</div><hr>
    <div class="row b"><span>Faturamento</span><span>${formatCurrency(r.revenue)}</span></div>
    <div class="row"><span>Vendas</span><span>${r.sales_count}</span></div>
    <div class="row"><span>Ticket médio</span><span>${formatCurrency(r.avg_ticket)}</span></div>
    <div class="row"><span>Descontos</span><span>${formatCurrency(r.discount_total)}</span></div>
    <div class="row"><span>Cancelamentos</span><span>${r.cancelled_count} (${formatCurrency(r.cancelled_total)})</span></div>
    <hr><div class="b">Formas de pagamento</div>
    ${r.by_method.map((m) => `<div class="row"><span>${esc(m.method)} (${m.count})</span><span>${formatCurrency(m.total)}</span></div>`).join("")}
    <hr><div class="b">Mais vendidos</div>
    ${r.top_products.map((p) => `<div class="row"><span>${p.qty}x ${esc(p.name)}</span><span>${formatCurrency(p.revenue)}</span></div>`).join("")}
    <hr><div class="b">Operadores</div>
    ${r.by_operator.map((o) => `<div class="row"><span>${esc(o.name || "—")} (${o.count})</span><span>${formatCurrency(o.total)}</span></div>`).join("")}`;
  return open(page("Relatório PDV", body, getPrinterPrefs().width));
}
