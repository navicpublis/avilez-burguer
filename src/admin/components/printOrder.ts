import { formatCurrency } from "@/utils/format";
import type { ManagedOrder } from "@/services/orders-store";
import { normalizeItem } from "@/services/order-items";

/**
 * printOrder — imprime um comprovante do pedido usando SOMENTE a impressão do
 * navegador, sem biblioteca. Abre uma janela separada, escreve um HTML enxuto
 * (um único container), imprime e fecha.
 *
 * Por que janela separada: garante que só o comprovante vá para a impressora —
 * nada da página do Admin, nada duplicado/escondido. Isso evita o bug de
 * "folhas em branco infinitas" (que costuma vir de conteúdo oculto/duplicado ou
 * de @media print mal configurado na própria página).
 */
export function printOrder(order: ManagedOrder): void {
  const c = order.customer;
  const isPickup = /retirada/i.test(c.neighborhood || "");
  const created = new Date(order.createdAt);
  const data = created.toLocaleDateString("pt-BR");
  const hora = created.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  const enderecoLinhas = isPickup
    ? ["Retirada no local"]
    : [
        [c.street, c.number].filter(Boolean).join(", "),
        c.complement?.trim() ? c.complement.trim() : "",
        c.neighborhood || "",
        c.reference?.trim() ? `Ref.: ${c.reference.trim()}` : "",
      ].filter(Boolean);

  const pagamento =
    order.payment === "Dinheiro" && order.changeFor
      ? `Dinheiro (troco para ${formatCurrency(Number(order.changeFor))})`
      : order.payment;

  const esc = (s: string) =>
    String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch] as string));

  // Mesmo detalhamento do Admin/WhatsApp (order-items.ts). Cada unidade
  // personalizada sai em bloco próprio: base, adicionais (qtd × preço),
  // subtotal dos adicionais, observação e total individual. Nada é cortado:
  // textos longos quebram linha (word-break) em vez de serem escondidos.
  const itensHtml = order.items
    .map((it) => {
      const v = normalizeItem(it);
      const title = `${esc(v.name)}${v.unitLabel ? ` <span class="unit">(${esc(v.unitLabel)})</span>` : ""}`;
      const rows: string[] = [];
      if (v.addons.length) {
        if (v.basePrice != null) rows.push(`<div class="sub"><span>Base</span><span>${formatCurrency(v.basePrice)}</span></div>`);
        v.addons.forEach((a) => {
          const price = a.total != null && a.total > 0
            ? `${formatCurrency(a.total)}`
            : "";
          const each = a.qty > 1 && a.unitPrice ? ` <span class="each">(${formatCurrency(a.unitPrice)} cada)</span>` : "";
          rows.push(`<div class="add"><span>+ ${a.qty}x ${esc(a.name)}${each}</span><span class="addv">${price}</span></div>`);
        });
        if (v.addonsTotal != null && v.addonsTotal > 0) {
          rows.push(`<div class="sub"><span>Subtotal adicionais</span><span>${formatCurrency(v.addonsTotal)}</span></div>`);
        }
      } else if (v.unitLabel) {
        rows.push(`<div class="sub"><span>Sem adicionais</span><span></span></div>`);
      }
      if (v.obs) rows.push(`<div class="obs">Obs.: ${esc(v.obs)}</div>`);
      if (v.qty > 1) rows.push(`<div class="sub"><span>Unitário</span><span>${formatCurrency(v.unitPrice)}</span></div>`);
      return `<tr>
        <td class="q">${v.qty}x</td>
        <td><div class="pn">${title}</div>${rows.join("")}</td>
        <td class="v">${formatCurrency(v.lineTotal)}</td>
      </tr>`;
    })
    .join("");

  const totaisHtml = [
    `<tr><td>Subtotal</td><td class="v">${formatCurrency(order.subtotal)}</td></tr>`,
    isPickup ? "" : `<tr><td>Taxa de entrega</td><td class="v">${order.fee > 0 ? formatCurrency(order.fee) : "Grátis"}</td></tr>`,
    order.discount > 0 ? `<tr><td>Desconto${order.coupon ? ` (${esc(order.coupon)})` : ""}</td><td class="v">- ${formatCurrency(order.discount)}</td></tr>` : "",
    `<tr class="tot"><td>TOTAL</td><td class="v">${formatCurrency(order.total)}</td></tr>`,
  ].join("");

  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>Pedido ${esc(order.id)}</title>
<style>
  /* bobina 80mm: área útil ~72mm. Margem pequena + largura máxima de 72mm
     evitam que a coluna de valores/adicionais seja cortada na térmica. */
  @page { margin: 2mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif; color: #111; font-size: 13px; width: 100%; max-width: 72mm; margin: 0 auto; padding: 1mm; }
  .brand { text-align: center; margin-bottom: 8px; }
  .brand .n { font-size: 18px; font-weight: 800; letter-spacing: .5px; }
  .brand .s { font-size: 11px; color: #555; }
  h2 { font-size: 14px; margin: 10px 0 4px; border-bottom: 1px dashed #999; padding-bottom: 3px; }
  .row { margin: 2px 0; }
  .lbl { color: #555; }
  table { width: 100%; border-collapse: collapse; }
  td { vertical-align: top; padding: 3px 0; }
  td.q { width: 26px; font-weight: 700; }
  td.v { padding-left: 4px; }
  td.v { text-align: right; white-space: nowrap; }
  td { word-break: break-word; overflow-wrap: anywhere; }
  .pn { font-weight: 700; }
  .unit { font-weight: 700; font-size: 11px; }
  .add, .sub { color: #222; font-size: 12px; margin-top: 1px; display: flex; justify-content: space-between; gap: 6px; }
  .sub { color: #555; }
  .each { color: #555; font-size: 11px; }
  .addv { white-space: nowrap; }
  .obs { color: #111; font-size: 12px; font-weight: 700; margin-top: 2px; }
  .items td { border-bottom: 1px dashed #ddd; }
  .totals { margin-top: 6px; }
  .totals .tot td { border-top: 2px solid #111; font-weight: 800; font-size: 15px; padding-top: 6px; }
  .foot { text-align: center; margin-top: 12px; font-size: 11px; color: #666; }
</style></head>
<body>
  <div class="brand">
    <div class="n">AVILEZ BURGUER</div>
    <div class="s">Comprovante de pedido</div>
  </div>

  <div class="row"><span class="lbl">Pedido:</span> <strong>${esc(order.id)}</strong></div>
  <div class="row"><span class="lbl">Data:</span> ${data} &nbsp; <span class="lbl">Hora:</span> ${hora}</div>

  <h2>Cliente</h2>
  <div class="row">${esc(c.name)}</div>
  <div class="row">${esc(c.phone)}</div>
  <h2>${isPickup ? "Retirada" : "Entrega"}</h2>
  ${enderecoLinhas.map((l) => `<div class="row">${esc(l)}</div>`).join("")}

  <h2>Itens</h2>
  <table class="items"><tbody>${itensHtml}</tbody></table>

  <table class="totals"><tbody>${totaisHtml}</tbody></table>

  <h2>Pagamento</h2>
  <div class="row">${esc(pagamento)}</div>
  ${order.notes && order.notes.trim() ? `<h2>Observações</h2><div class="row">${esc(order.notes.trim())}</div>` : ""}

  <div class="foot">Obrigado pela preferência!</div>
</body></html>`;

  const win = window.open("", "_blank", "width=380,height=640");
  if (!win) return; // pop-up bloqueado — não faz nada (sem quebrar)
  win.document.open();
  win.document.write(html);
  win.document.close();

  // imprime após o conteúdo carregar; fecha a janela ao terminar/cancelar.
  const doPrint = () => {
    win.focus();
    win.print();
    // fecha logo após o diálogo (evita janela órfã); não afeta a impressão.
    setTimeout(() => { try { win.close(); } catch { /* ignore */ } }, 300);
  };
  if (win.document.readyState === "complete") doPrint();
  else win.onload = doPrint;
}
