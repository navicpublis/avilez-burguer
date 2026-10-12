import { formatCurrency } from "@/utils/format";
import { formatDateBR, formatShiftRange, formatTime, deliveryAddress, groupByZone, type DayLine, type DaySummary } from "@/services/motoboys";

/**
 * printMotoboyReport — relatório A4 de entregas por motoboy.
 *
 * Mesmo padrão do printOrder: janela separada com HTML enxuto (só o relatório,
 * nada do Admin), imprime e fecha. Cada motoboy é UMA seção; a quebra de página
 * fica só ENTRE seções (nunca depois da última) → sem folha em branco no fim.
 *
 * `lines` = motoboys a imprimir (um = "Imprimir relatório"; todos = "Imprimir todos").
 * Os valores vêm do resumo do dia (snapshot, se o dia estiver fechado).
 */
export function printMotoboyReport(summary: DaySummary, lines: DayLine[]): void {
  if (!lines.length) return;

  const esc = (s: string) =>
    String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch] as string));

  const dateBR = formatDateBR(summary.date);
  const stamp = summary.closed
    ? `Dia fechado${summary.closedAt ? ` em ${new Date(summary.closedAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}` : ""}`
    : "PRÉVIA — dia ainda não fechado";

  const section = (l: DayLine) => {
    const counted = l.deliveries.filter((d) => d.effective);
    const removed = l.deliveries.filter((d) => !d.effective);
    const plantao = l.shifts.length ? l.shifts.map((s) => formatShiftRange(s)).join(" · ") : "—";
    const rows = counted.length
      ? counted.map((d) => {
          const addr = deliveryAddress(d);
          return `<tr><td class="nw">#${esc(d.orderNumber)}</td><td class="nw">${formatTime(d.assignedAt)}</td>`
            + `<td><strong>${esc(d.zone || "Sem bairro")}</strong>${addr ? `<div class="addr">${esc(addr)}</div>` : ""}</td>`
            + `<td class="v">${formatCurrency(d.fee)}</td></tr>`;
        }).join("")
      : `<tr><td colspan="4" class="empty">Nenhuma entrega contabilizada.</td></tr>`;
    const zones = groupByZone(l.deliveries);
    const zonesHtml = zones.length
      ? `<div class="zones"><span class="zt">Entregas por bairro:</span> ${zones.map((z) => `${esc(z.zone)} (${z.count} · ${formatCurrency(z.fees)})`).join(" &nbsp;•&nbsp; ")}</div>`
      : "";
    const removedHtml = removed.length
      ? `<div class="note">Não contabilizadas: ${removed.map((d) =>
          `#${esc(d.orderNumber)} (${d.orderStatus === "cancelado" ? "pedido cancelado" : esc(d.uncountedReason || "retirada do fechamento")})`).join("; ")}</div>`
      : "";
    return `<section class="sheet">
  <div class="brand">AVILEZ BURGUER</div>
  <div class="title">RELATÓRIO DE ENTREGA — MOTOBOY</div>
  <div class="stamp">${esc(stamp)}</div>
  <table class="info"><tbody>
    <tr><td class="k">Motoboy</td><td>${esc(l.name)}</td></tr>
    <tr><td class="k">Data</td><td>${dateBR}</td></tr>
    <tr><td class="k">Plantão</td><td>${esc(plantao)}</td></tr>
  </tbody></table>
  <table class="list">
    <thead><tr><th>Pedido</th><th>Horário</th><th>Destino</th><th class="v">Taxa</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${removedHtml}
  ${zonesHtml}
  <table class="totals"><tbody>
    <tr><td>Total de entregas</td><td class="v">${l.deliveriesCount}</td></tr>
    <tr><td>Total das taxas</td><td class="v">${formatCurrency(l.feesTotal)}</td></tr>
    <tr><td>Diária</td><td class="v">${formatCurrency(l.dailyRate)}</td></tr>
    <tr class="pay"><td>TOTAL A PAGAR</td><td class="v">${formatCurrency(l.total)}</td></tr>
  </tbody></table>
  <div class="sign">
    <div><div class="line"></div>Assinatura do motoboy</div>
    <div><div class="line"></div>Responsável</div>
  </div>
</section>`;
  };

  const title = lines.length === 1 ? `Relatório ${lines[0].name} ${dateBR}` : `Fechamento motoboys ${dateBR}`;

  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif; color: #111; font-size: 12.5pt; }
  .sheet { break-after: page; page-break-after: always; }
  .sheet:last-child { break-after: auto; page-break-after: auto; }
  .brand { font-size: 20pt; font-weight: 800; letter-spacing: 1px; text-align: center; }
  .title { font-size: 12pt; font-weight: 700; text-align: center; margin-top: 2px; letter-spacing: .5px; }
  .stamp { text-align: center; font-size: 9.5pt; color: #555; margin: 4px 0 14px; }
  table { width: 100%; border-collapse: collapse; }
  .info td { padding: 4px 0; border-bottom: 1px solid #e5e5e5; }
  .info td.k { width: 30%; color: #555; }
  .list { margin-top: 16px; }
  .list th { text-align: left; font-size: 10pt; text-transform: uppercase; letter-spacing: .5px; border-bottom: 2px solid #111; padding: 6px 0; }
  .list td { padding: 6px 0; border-bottom: 1px dashed #ccc; }
  .list tr { break-inside: avoid; }
  .v { text-align: right; white-space: nowrap; }
  .nw { white-space: nowrap; padding-right: 14px; }
  .addr { font-size: 9.5pt; color: #555; margin-top: 1px; }
  .zones { margin-top: 10px; font-size: 10pt; color: #222; }
  .zones .zt { font-weight: 700; }
  .empty { color: #777; font-style: italic; text-align: center; }
  .note { margin-top: 8px; font-size: 9.5pt; color: #555; }
  .totals { margin-top: 18px; width: 60%; margin-left: auto; }
  .totals td { padding: 4px 0; }
  .totals .pay td { border-top: 2px solid #111; font-size: 15pt; font-weight: 800; padding-top: 8px; }
  .sign { display: flex; gap: 40px; margin-top: 56px; break-inside: avoid; }
  .sign > div { flex: 1; text-align: center; font-size: 10pt; color: #333; }
  .sign .line { border-top: 1px solid #111; margin-bottom: 6px; height: 1px; }
</style></head>
<body>${lines.map(section).join("")}</body></html>`;

  const win = window.open("", "_blank", "width=820,height=900");
  if (!win) return; // pop-up bloqueado — não quebra nada
  win.document.open();
  win.document.write(html);
  win.document.close();
  const doPrint = () => {
    win.focus();
    win.print();
    setTimeout(() => { try { win.close(); } catch { /* ignore */ } }, 300);
  };
  if (win.document.readyState === "complete") doPrint();
  else win.onload = doPrint;
}
