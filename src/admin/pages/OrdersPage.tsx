import { memo, startTransition, useCallback, useEffect, useMemo, useState } from "react";
import {
  Search,
  Eye,
  Pencil,
  X,
  Clock,
  MapPin,
  Phone,
  CheckCircle2,
  ChevronRight,
  RefreshCw,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import {
  FEED_PERIODS,
  loadMoreOrders,
  refreshFeed,
  setFeedFilter,
  useOrdersFeed,
  type FeedPeriod,
} from "@/services/orders-feed";
import {
  STATUS_META,
  advanceLabel,
  type OrderStatus,
} from "@/services/order-status";
import {
  advanceStatus,
  cancelOrder,
  advanceStatusRemote,
  cancelOrderRemoteAction,
  type ManagedOrder,
} from "@/services/orders-store";
import { isSupabaseConfigured } from "@/lib/supabase";
import { StatusBadge } from "@/components/order/StatusBadge";
import { OrderDetail } from "../components/OrderDetail";

type FilterKey = "todos" | OrderStatus;
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "todos", label: "Todos" },
  { key: "recebido", label: "Recebidos" },
  { key: "confirmado", label: "Confirmados" },
  { key: "producao", label: "Em Produção" },
  { key: "entrega", label: "Saiu p/ Entrega" },
  { key: "entregue", label: "Entregues" },
  { key: "cancelado", label: "Cancelados" },
];

/** Seções na ordem operacional (usado quando o filtro é "Todos"). */
const GROUPS: { label: string; statuses: OrderStatus[] }[] = [
  { label: "Recebidos", statuses: ["recebido"] },
  { label: "Confirmados", statuses: ["confirmado"] },
  { label: "Em Produção", statuses: ["producao"] },
  { label: "Saiu para Entrega", statuses: ["entrega"] },
  { label: "Concluídos", statuses: ["entregue", "cancelado"] },
];

/** Minutos a partir dos quais um pedido em aberto é destacado (atrasado). */
const OVERDUE_MIN = 45;

/** Cor da borda esquerda do card por status. */
const LEFT_BORDER: Record<OrderStatus, string> = {
  recebido: "border-l-primary",
  confirmado: "border-l-sky-400",
  producao: "border-l-orange-400",
  entrega: "border-l-violet-400",
  entregue: "border-l-emerald-400",
  cancelado: "border-l-red-400",
};

/** Relógio que atualiza a cada 30s para os contadores de espera. */
function useNow(interval = 30000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(id);
  }, [interval]);
  return now;
}

function elapsed(iso: string, now: number) {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  let text: string;
  if (min < 1) text = "agora mesmo";
  else if (min < 60) text = `há ${min} min`;
  else {
    const h = Math.floor(min / 60);
    const m = min % 60;
    text = `há ${h}h${m ? ` ${m}min` : ""}`;
  }
  return { min, text };
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return timeOf(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

// ---------------- Card ----------------
// memo: só re-renderiza o card cujo pedido mudou (o relógio de 30s só
// atualiza cards em andamento — ver `now` abaixo).
const OrderCard = memo(function OrderCard({
  order,
  now,
  onOpen,
  onEdit,
}: {
  order: ManagedOrder;
  now: number;
  onOpen: (key: string) => void;
  onEdit: (key: string) => void;
}) {
  const c = order.customer;
  const meta = STATUS_META[order.status];
  const count = order.itemCount ?? order.items.reduce((s, i) => s + i.qty, 0);
  const key = order.dbId ?? order.id;
  const done = order.status === "entregue" || order.status === "cancelado";
  const { min, text } = elapsed(order.createdAt, now);
  const overdue = !done && min >= OVERDUE_MIN;
  const label = advanceLabel(order.status, order.channel);

  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleAdvance() {
    if (busy) return;
    setActionError(null);
    if (!isSupabaseConfigured) { advanceStatus(order.id); return; }
    setBusy(true);
    const r = await advanceStatusRemote(order);
    setBusy(false);
    if (!r.ok) setActionError(r.error ?? "Não foi possível atualizar o pedido.");
  }
  async function handleCancel() {
    if (busy) return;
    setActionError(null);
    if (!isSupabaseConfigured) { cancelOrder(order.id, reason); setConfirming(false); setReason(""); return; }
    setBusy(true);
    const r = await cancelOrderRemoteAction(order, reason);
    setBusy(false);
    if (r.ok) { setConfirming(false); setReason(""); }
    else setActionError(r.error ?? "Não foi possível cancelar o pedido.");
  }

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col rounded-2xl border border-l-4 bg-card p-4 transition-colors",
        overdue ? "border-red-500/60" : "border-border hover:border-neutral-700",
        LEFT_BORDER[order.status]
      )}
    >
      {/* topo: id + status */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-display text-sm font-bold">
            #{order.id}
            {order.channel === "pdv" && (
              <span className="rounded-full bg-primary px-1.5 py-0.5 font-sans text-[0.62rem] font-extrabold uppercase tracking-wide text-primary-foreground">Balcão</span>
            )}
          </div>
          <div className="truncate text-sm text-muted-foreground">
            {c.name}
            {order.channel === "pdv" && order.operatorName ? ` · op. ${order.operatorName}` : ""}
          </div>
        </div>
        <StatusBadge status={order.status} />
      </div>

      {/* contato + endereço (venda do balcão não tem entrega) */}
      {order.channel !== "pdv" && <div className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Phone className="size-3.5 shrink-0" /> {c.phone}
        </span>
        <span className="inline-flex items-start gap-1.5">
          <MapPin className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {[c.street, c.number].filter(Boolean).join(", ")}
            {c.complement ? ` · ${c.complement}` : ""}
            {" · "}<span className="font-semibold text-foreground">{c.neighborhood}</span>
            {c.reference ? <span className="block text-muted-foreground">Ref.: {c.reference}</span> : null}
          </span>
        </span>
      </div>}

      {/* meta: horário / itens / pagamento / tempo */}
      <div className="mt-3 grid grid-cols-2 gap-y-1.5 border-t border-border pt-3 text-xs">
        <span className="text-muted-foreground">
          <Clock className="mr-1 inline size-3.5 align-[-2px]" />
          {dayLabel(order.createdAt)}
        </span>
        <span className="text-right text-muted-foreground">
          {count} {count === 1 ? "item" : "itens"} · {order.payment}
        </span>
        <span className={cn("font-semibold", overdue ? "text-red-400" : "text-muted-foreground")}>
          {done ? meta.label : text}
        </span>
        <span className="text-right font-display text-base font-extrabold text-foreground">
          {formatCurrency(order.total)}
        </span>
      </div>

      {/* botão principal de avanço (1 clique) ou indicador de concluído */}
      {label ? (
        <button
          type="button"
          onClick={handleAdvance}
          disabled={busy}
          className="mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-primary text-sm font-bold text-primary-foreground transition-[background-color,transform] duration-hover ease-brand hover:bg-brand-yellow-soft active:scale-[0.99] disabled:opacity-60"
        >
          {busy ? "Processando…" : label} <ChevronRight className="size-4" />
        </button>
      ) : order.status === "entregue" ? (
        <div className="mt-3 flex h-11 items-center justify-center gap-1.5 rounded-lg bg-emerald-500/10 text-sm font-bold text-emerald-400">
          <CheckCircle2 className="size-4" /> Pedido concluído
        </div>
      ) : (
        <div className="mt-3 flex h-11 items-center justify-center gap-1.5 rounded-lg bg-red-500/10 text-sm font-bold text-red-400">
          <X className="size-4" /> Pedido cancelado
        </div>
      )}

      {actionError && (
        <p className="mt-2 rounded-md bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-300">
          {actionError}
        </p>
      )}

      {order.status === "cancelado" && order.cancelReason && (
        <p className="mt-2 text-xs text-muted-foreground">
          Motivo: <span className="text-foreground">{order.cancelReason}</span>
        </p>
      )}

      {/* ações rápidas */}
      {!confirming ? (
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onOpen(key)}
            className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-xs font-semibold text-muted-foreground transition-colors hover:border-primary hover:text-primary"
          >
            <Eye className="size-4" /> Detalhes
          </button>
          <button
            type="button"
            onClick={() => onEdit(key)}
            className="flex size-9 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:border-primary hover:text-primary"
            aria-label="Editar pedido"
          >
            <Pencil className="size-4" />
          </button>
          {!done && (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              className="flex size-9 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:border-red-500 hover:text-red-400"
              aria-label="Cancelar pedido"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      ) : (
        <div className="mt-2 rounded-lg border border-red-500/40 bg-red-500/5 p-3">
          <div className="text-xs font-semibold text-foreground">Cancelar este pedido?</div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Motivo (ex.: cliente desistiu)"
            className="mt-2 h-9 w-full rounded-md border border-border bg-secondary px-3 text-sm focus-visible:border-primary focus-visible:outline-none"
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                setReason("");
              }}
              className="h-9 flex-1 rounded-md border border-border text-xs font-semibold text-muted-foreground hover:bg-secondary"
            >
              Voltar
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={busy}
              className="h-9 flex-1 rounded-md bg-red-500 text-xs font-bold text-white transition-colors hover:bg-red-600 active:scale-[0.99] disabled:opacity-60"
            >
              Confirmar
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

// ---------------- Page ----------------
/**
 * OrdersPage — gestão de pedidos com avanço de status em 1 clique.
 * Carregamento inteligente: abre em "Hoje" + pedidos em andamento; histórico
 * por período, paginado no servidor (20 por vez); detalhes só ao abrir.
 */
export function OrdersPage() {
  const feed = useOrdersFeed();
  const { filter, orders } = feed;
  const now = useNow();
  const [query, setQuery] = useState(filter.search);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [customFrom, setCustomFrom] = useState(filter.customFrom ?? "");
  const [customTo, setCustomTo] = useState(filter.customTo ?? "");

  // busca no servidor, com espera de 400ms (não dispara a cada tecla)
  useEffect(() => {
    if (query === filter.search) return;
    const t = window.setTimeout(() => startTransition(() => setFeedFilter({ search: query.trim() })), 400);
    return () => window.clearTimeout(t);
  }, [query, filter.search]);

  const onOpen = useCallback((k: string) => setOpenKey(k), []);
  const onEdit = useCallback((k: string) => setEditKey(k), []);

  const sections = useMemo(() => {
    if (filter.status !== "todos") {
      return [{ label: FILTERS.find((f) => f.key === filter.status)?.label ?? "", items: orders }];
    }
    return GROUPS.map((g) => ({
      label: g.label,
      items: orders.filter((o) => g.statuses.includes(o.status)),
    })).filter((s) => s.items.length > 0);
  }, [filter.status, orders]);

  const totalCount = feed.counts ? Object.values(feed.counts).reduce((a, b) => a + b, 0) : null;
  const find = (k: string | null) => (k ? orders.find((o) => (o.dbId ?? o.id) === k) ?? null : null);
  const open = find(openKey);
  const editing = find(editKey);

  function choosePeriod(p: FeedPeriod) {
    if (p === "custom") {
      startTransition(() => setFeedFilter({ period: "custom", customFrom: customFrom || undefined, customTo: customTo || undefined }));
      return;
    }
    startTransition(() => setFeedFilter({ period: p }));
  }
  function applyCustom(from: string, to: string) {
    setCustomFrom(from);
    setCustomTo(to);
    if (from && to) startTransition(() => setFeedFilter({ period: "custom", customFrom: from <= to ? from : to, customTo: from <= to ? to : from }));
  }

  const chip = (active: boolean) =>
    cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors",
      active ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:bg-secondary"
    );

  return (
    <main className="w-full max-w-[1500px] px-4 py-6 pb-12 sm:px-6 sm:py-7">
      <div className="mb-5 flex items-start justify-between gap-3">
        <div>
          <h1 className="font-condensed text-[2.2rem] uppercase leading-none tracking-tight">Pedidos</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Avance cada pedido com um clique — atualiza o cliente em tempo real
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshFeed()}
          disabled={feed.loading}
          aria-label="Atualizar lista"
          className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:bg-secondary disabled:opacity-50"
        >
          <RefreshCw className={cn("size-4", feed.loading && "animate-spin")} />
        </button>
      </div>

      {/* período (histórico sob demanda) */}
      <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {FEED_PERIODS.map((p) => (
          <button key={p.key} type="button" onClick={() => choosePeriod(p.key)} className={chip(filter.period === p.key)}>
            {p.label}
          </button>
        ))}
      </div>
      {/* origem: site × PDV (balcão) */}
      <div className="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {([["todos", "Todas as origens"], ["site", "Pedidos do site"], ["pdv", "Vendas do PDV"]] as const).map(([k, l]) => (
          <button key={k} type="button" onClick={() => startTransition(() => setFeedFilter({ channel: k }))} className={chip((filter.channel ?? "todos") === k)}>
            {l}
          </button>
        ))}
      </div>
      {filter.period === "custom" && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-1.5 text-muted-foreground">
            De
            <input
              type="date"
              value={customFrom}
              onChange={(e) => applyCustom(e.target.value, customTo)}
              className="h-10 rounded-md border border-border bg-card px-2 text-foreground focus-visible:border-primary focus-visible:outline-none"
            />
          </label>
          <label className="flex items-center gap-1.5 text-muted-foreground">
            até
            <input
              type="date"
              value={customTo}
              onChange={(e) => applyCustom(customFrom, e.target.value)}
              className="h-10 rounded-md border border-border bg-card px-2 text-foreground focus-visible:border-primary focus-visible:outline-none"
            />
          </label>
          {(!customFrom || !customTo) && <span className="text-xs text-muted-foreground">Escolha as duas datas.</span>}
        </div>
      )}

      {/* busca */}
      <div className="mb-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-[1.05rem] -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar por nome, telefone, número do pedido ou bairro..."
            className="h-11 w-full rounded-lg border border-border bg-card pl-10 pr-4 text-sm placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none"
          />
        </div>
      </div>

      {/* status com contagem (do servidor, no período) */}
      <div className="-mx-4 mb-6 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
        {FILTERS.map((f) => {
          const n = f.key === "todos" ? totalCount : feed.counts ? feed.counts[f.key] ?? 0 : null;
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => startTransition(() => setFeedFilter({ status: f.key }))}
              className={chip(filter.status === f.key)}
            >
              {f.label}
              {n != null && (
                <span className={cn("rounded-full px-1.5 text-xs", filter.status === f.key ? "bg-primary/20" : "bg-secondary")}>{n}</span>
              )}
            </button>
          );
        })}
      </div>

      {feed.error && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300">
          <span>Não foi possível carregar os pedidos. {feed.error}</span>
          <button type="button" onClick={() => void refreshFeed()} className="shrink-0 font-bold underline">
            Tentar de novo
          </button>
        </div>
      )}

      {/* seções */}
      {feed.loading && orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-16 text-center text-muted-foreground">
          Carregando pedidos…
        </div>
      ) : sections.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-16 text-center text-muted-foreground">
          {filter.period === "custom" && (!filter.customFrom || !filter.customTo)
            ? "Escolha o período para ver os pedidos."
            : "Nenhum pedido encontrado neste filtro."}
        </div>
      ) : (
        <div className={cn("flex flex-col gap-8", feed.loading && "opacity-60")}>
          {sections.map((sec) => (
            <section key={sec.label}>
              <div className="mb-3 flex items-center gap-2">
                <h2 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">{sec.label}</h2>
                <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-bold text-muted-foreground">
                  {sec.items.length}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {sec.items.map((o) => (
                  <OrderCard
                    key={o.dbId ?? o.id}
                    order={o}
                    // só pedidos em aberto mostram "há X min": os concluídos
                    // não re-renderizam a cada tique do relógio
                    now={o.status === "entregue" || o.status === "cancelado" ? 0 : now}
                    onOpen={onOpen}
                    onEdit={onEdit}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* paginação real: próxima página só quando pedida */}
      {feed.hasMore && (
        <div className="mt-8 flex justify-center">
          <button
            type="button"
            onClick={() => void loadMoreOrders()}
            disabled={feed.loadingMore}
            className="h-11 rounded-lg border border-border px-6 text-sm font-bold text-foreground hover:bg-secondary disabled:opacity-60"
          >
            {feed.loadingMore ? "Carregando…" : "Carregar mais pedidos"}
          </button>
        </div>
      )}
      {!feed.hasMore && orders.length > 0 && !feed.loading && (
        <p className="mt-8 text-center text-xs text-muted-foreground">
          {filter.period === "hoje" ? "Esses são os pedidos de hoje e os que estão em andamento." : "Fim da lista deste período."}
        </p>
      )}

      {open && <OrderDetail order={open} onClose={() => setOpenKey(null)} />}
      {editing && <OrderDetail order={editing} startEditing onClose={() => setEditKey(null)} />}
    </main>
  );
}
