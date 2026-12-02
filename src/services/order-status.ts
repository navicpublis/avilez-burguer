/** Status de um pedido. */
export type OrderStatus =
  | "recebido"
  | "confirmado"
  | "producao"
  | "entrega"
  | "entregue"
  | "cancelado";

export interface StatusMeta {
  key: OrderStatus;
  label: string;
  emoji: string;
  /** classes do badge (texto + fundo) */
  badge: string;
  /** cor sólida (dot / timeline) */
  solid: string;
  desc: string;
}

export const STATUS_META: Record<OrderStatus, StatusMeta> = {
  recebido:   { key: "recebido",   label: "Recebido",          emoji: "🟡", badge: "text-primary bg-primary/10",      solid: "bg-primary",     desc: "Pedido recebido, aguardando confirmação." },
  confirmado: { key: "confirmado", label: "Confirmado",        emoji: "🔵", badge: "text-sky-400 bg-sky-400/10",      solid: "bg-sky-400",     desc: "Pedido confirmado pela loja." },
  producao:   { key: "producao",   label: "Em Produção",       emoji: "🟠", badge: "text-orange-400 bg-orange-400/10", solid: "bg-orange-400",  desc: "Seu pedido está sendo preparado na chapa." },
  entrega:    { key: "entrega",    label: "Saiu para Entrega", emoji: "🛵", badge: "text-violet-400 bg-violet-400/10", solid: "bg-violet-400",  desc: "Saiu para entrega e está a caminho." },
  entregue:   { key: "entregue",   label: "Entregue",          emoji: "🟢", badge: "text-emerald-400 bg-emerald-400/10", solid: "bg-emerald-400", desc: "Pedido entregue. Bom apetite!" },
  cancelado:  { key: "cancelado",  label: "Cancelado",         emoji: "🔴", badge: "text-red-400 bg-red-400/10",      solid: "bg-red-400",     desc: "Pedido cancelado." },
};

/** Ordem da linha do tempo (o "cancelado" fica fora do fluxo). */
export const STATUS_FLOW: OrderStatus[] = ["recebido", "confirmado", "producao", "entrega", "entregue"];

/** Rótulos curtos da timeline (conforme o documento). */
export const TIMELINE_LABELS: Record<OrderStatus, string> = {
  recebido: "Recebido",
  confirmado: "Confirmado",
  producao: "Produção",
  entrega: "Entrega",
  entregue: "Finalizado",
  cancelado: "Cancelado",
};

export const ALL_STATUSES: OrderStatus[] = ["recebido", "confirmado", "producao", "entrega", "entregue", "cancelado"];

/**
 * Próximo status no fluxo operacional (avanço de 1 clique).
 * entregue e cancelado não avançam (retornam null).
 */
export function nextStatus(status: OrderStatus, channel?: string): OrderStatus | null {
  const i = STATUS_FLOW.indexOf(status);
  if (i < 0 || i >= STATUS_FLOW.length - 1) return null;
  const next = STATUS_FLOW[i + 1];
  // venda do PDV (balcão) não sai para entrega: produção → entregue
  return channel === "pdv" && next === "entrega" ? "entregue" : next;
}

/** Rótulo do botão principal de avanço, conforme o status atual. */
export function advanceLabel(status: OrderStatus, channel?: string): string | null {
  if (channel === "pdv" && status === "producao") return "Entregar ao cliente";
  switch (status) {
    case "recebido":
      return "Confirmar Pedido";
    case "confirmado":
      return "Iniciar Produção";
    case "producao":
      return "Saiu para Entrega";
    case "entrega":
      return "Marcar como Entregue";
    default:
      return null; // entregue / cancelado: sem botão principal
  }
}

/** Normaliza status legado/desconhecido para "recebido". */
export function normalizeStatus(raw: string | undefined): OrderStatus {
  if (raw && (ALL_STATUSES as string[]).includes(raw)) return raw as OrderStatus;
  return "recebido";
}
