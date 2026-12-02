/** Caixa: abertura, sangria/suprimento, resumo, fechamento, reabertura. */
import { useEffect, useState, type ReactNode } from "react";
import { Lock, LogOut, Printer, RotateCcw } from "lucide-react";

import { cn } from "@/lib/utils";
import {
  addCashMovement,
  cancelCashMovement,
  cashHistory,
  closeCash,
  getOpenSession,
  listCashMovements,
  openCash,
  reopenCash,
  type CashClosure,
  type CashMovement,
  type CashSummary,
} from "./pdv-db";
import { printCashClosure, printCashSummary } from "./pdv-print";
import { Btn, ErrorBox, Field, MoneyInput, PdvModal, PinInput, inputCls, money, parseMoney, toast } from "./ui";

const dt = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Pede motivo (+ PIN do admin quando o usuário é operador) e executa. */
export function AuthorizeDialog({
  open,
  title,
  description,
  isAdmin,
  confirmLabel,
  extra,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description?: string;
  isAdmin: boolean;
  confirmLabel: string;
  extra?: ReactNode;
  onClose: () => void;
  onConfirm: (reason: string, pin: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [pin, setPin] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setReason("");
      setPin("");
      setErr(null);
    }
  }, [open]);
  async function go() {
    if (!reason.trim()) return setErr("Informe o motivo.");
    if (!isAdmin && !pin) return setErr("Informe o PIN do administrador.");
    setBusy(true);
    setErr(null);
    try {
      await onConfirm(reason.trim(), pin);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <PdvModal open={open} onClose={() => !busy && onClose()} size="sm" title={title} description={description}
      footer={<Btn variant="danger" disabled={busy} onClick={() => void go()} className="w-full">{busy ? "Aguarde…" : confirmLabel}</Btn>}>
      <ErrorBox>{err}</ErrorBox>
      <Field label="Motivo (obrigatório)">
        <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} autoFocus />
      </Field>
      {extra}
      {!isAdmin && (
        <Field label="Autorização do administrador" hint="Ação administrativa: um administrador precisa digitar o PIN.">
          <PinInput value={pin} onChange={setPin} />
        </Field>
      )}
    </PdvModal>
  );
}

export function OpenCashScreen({ name, isAdmin, onOpened, onExit }: { name: string; isAdmin: boolean; onOpened: (s: CashSummary) => void; onExit: () => void }) {
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<{ id: string; closed_at: string | null; closed_by_name: string | null; status: string } | null>(null);
  const [reopen, setReopen] = useState(false);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 30000);
    if (isAdmin) void cashHistory(1).then((h) => setLast(h[0] ?? null)).catch(() => {});
    return () => window.clearInterval(t);
  }, [isAdmin]);

  async function submit() {
    const v = parseMoney(amount || "0");
    if (!Number.isFinite(v) || v < 0) return setErr("Informe o valor inicial em dinheiro (pode ser 0).");
    setBusy(true);
    setErr(null);
    try {
      const s = await openCash(v, notes);
      toast("Caixa aberto");
      onOpened(s);
    } catch (e) {
      const m = (e as Error).message;
      // outro aparelho já abriu: entra no caixa aberto
      if (/já existe um caixa aberto/i.test(m)) {
        const s = await getOpenSession().catch(() => null);
        if (s) return onOpened(s);
      }
      setErr(m);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-4">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6">
        <div className="mb-1 flex items-center gap-2 text-primary">
          <Lock className="size-5" />
          <span className="text-xs font-bold uppercase tracking-wider">Caixa fechado</span>
        </div>
        <h1 className="mb-4 font-condensed text-4xl uppercase">Abrir caixa</h1>
        <ErrorBox>{err}</ErrorBox>
        <Field label="Valor inicial em dinheiro (troco)">
          <MoneyInput value={amount} onChange={setAmount} autoFocus ariaLabel="Valor inicial" />
        </Field>
        <div className="mb-3 grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-lg bg-secondary px-3 py-2">
            <div className="text-xs font-bold uppercase text-muted-foreground">Responsável</div>
            <div className="font-bold">{name}</div>
          </div>
          <div className="rounded-lg bg-secondary px-3 py-2">
            <div className="text-xs font-bold uppercase text-muted-foreground">Data e hora</div>
            <div className="font-bold">{now.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</div>
          </div>
        </div>
        <Field label="Observação (opcional)">
          <input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
        </Field>
        <Btn variant="primary" disabled={busy} onClick={() => void submit()} className="h-14 w-full text-base uppercase">
          {busy ? "Abrindo…" : "Abrir caixa"}
        </Btn>
        <div className="mt-4 flex items-center justify-between">
          <Btn variant="ghost" onClick={onExit}>
            <LogOut className="size-4" /> {isAdmin ? "Voltar ao Admin" : "Sair"}
          </Btn>
          {last && last.status === "fechado" && (
            <Btn variant="ghost" onClick={() => setReopen(true)}>
              <RotateCcw className="size-4" /> Reabrir último caixa
            </Btn>
          )}
        </div>
      </div>
      {last && (
        <AuthorizeDialog
          open={reopen}
          isAdmin={isAdmin}
          title="Reabrir caixa"
          description={`Fechado em ${last.closed_at ? dt(last.closed_at) : "—"} por ${last.closed_by_name ?? "—"}. O fechamento salvo NÃO é apagado.`}
          confirmLabel="Reabrir caixa"
          onClose={() => setReopen(false)}
          onConfirm={async (reason, pin) => {
            const s = await reopenCash(last.id, reason, pin);
            toast("Caixa reaberto");
            onOpened(s);
          }}
        />
      )}
    </div>
  );
}

export function MovementDialog({ type, onClose, onDone }: { type: "sangria" | "suprimento" | null; onClose: () => void; onDone: (s: CashSummary) => void }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setAmount("");
    setReason("");
    setErr(null);
  }, [type]);
  if (!type) return null;
  async function go() {
    const v = parseMoney(amount);
    if (!Number.isFinite(v) || v <= 0) return setErr("Informe o valor.");
    if (!reason.trim()) return setErr("Informe o motivo.");
    setBusy(true);
    try {
      const s = await addCashMovement(type!, v, reason.trim());
      toast(type === "sangria" ? `Sangria de ${money(v)} registrada` : `Suprimento de ${money(v)} registrado`);
      onDone(s);
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <PdvModal open onClose={() => !busy && onClose()} size="sm"
      title={type === "sangria" ? "Sangria" : "Suprimento"}
      description={type === "sangria" ? "Retirada de dinheiro do caixa" : "Entrada de dinheiro no caixa"}
      footer={<Btn variant="primary" disabled={busy} onClick={() => void go()} className="w-full">{busy ? "Registrando…" : "Registrar"}</Btn>}>
      <ErrorBox>{err}</ErrorBox>
      <Field label="Valor">
        <MoneyInput value={amount} onChange={setAmount} autoFocus ariaLabel="Valor da movimentação" />
      </Field>
      <Field label="Motivo (obrigatório)">
        <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} placeholder={type === "sangria" ? "Ex.: depósito no banco" : "Ex.: troco adicional"} />
      </Field>
      <p className="text-xs text-muted-foreground">Operador, data e horário são registrados automaticamente.</p>
    </PdvModal>
  );
}

function Line({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "pos" | "neg" }) {
  return (
    <div className={cn("flex justify-between py-1 text-sm", strong && "text-base font-extrabold")}>
      <span className={strong ? "" : "text-muted-foreground"}>{label}</span>
      <span className={cn("font-display font-bold", tone === "neg" && "text-red-300", tone === "pos" && "text-emerald-300")}>{value}</span>
    </div>
  );
}

export function SummaryBlock({ s }: { s: CashSummary }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="rounded-xl border border-border p-3">
        <div className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Dinheiro na gaveta</div>
        <Line label="Valor inicial" value={money(s.opening_amount)} />
        <Line label="Vendas em dinheiro" value={money(s.cash_sales)} />
        <Line label={`Suprimentos (${s.suprimentos_count})`} value={money(s.suprimentos)} tone="pos" />
        <Line label={`Sangrias (${s.sangrias_count})`} value={`- ${money(s.sangrias)}`} tone="neg" />
        <div className="mt-1 border-t border-border pt-1">
          <Line label="Saldo esperado" value={money(s.expected_cash)} strong />
        </div>
      </div>
      <div className="rounded-xl border border-border p-3">
        <div className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Movimento</div>
        <Line label="Total vendido" value={money(s.sales_total)} strong />
        <Line label="Quantidade de vendas" value={String(s.sales_count)} />
        <Line label="PIX" value={money(s.pix_sales)} />
        <Line label="Cartões" value={money(s.card_sales)} />
        {s.other_sales > 0 && <Line label="Outras formas" value={money(s.other_sales)} />}
        <Line label="Descontos" value={money(s.discount_total)} />
        <Line label={`Cancelamentos (${s.cancelled_count})`} value={money(s.cancelled_total)} />
      </div>
    </div>
  );
}

export function CashDialog({ open, isAdmin, onClose, onClosed, onSummary }: { open: boolean; isAdmin: boolean; onClose: () => void; onClosed: (c: CashClosure) => void; onSummary: (s: CashSummary) => void }) {
  const [s, setS] = useState<CashSummary | null>(null);
  const [movs, setMovs] = useState<CashMovement[]>([]);
  const [counted, setCounted] = useState("");
  const [notes, setNotes] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [cancelMov, setCancelMov] = useState<CashMovement | null>(null);

  async function refresh() {
    try {
      const x = await getOpenSession();
      setS(x);
      if (x) {
        onSummary(x);
        setMovs(await listCashMovements(x.session_id));
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  }
  useEffect(() => {
    if (!open) return;
    setClosing(false);
    setCounted("");
    setNotes("");
    setErr(null);
    void refresh();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const c = parseMoney(counted);
  const diff = s && Number.isFinite(c) ? Math.round((c - s.expected_cash) * 100) / 100 : null;

  async function close() {
    if (!s) return;
    if (!Number.isFinite(c) || c < 0) return setErr("Informe o valor contado em dinheiro.");
    setBusy(true);
    setErr(null);
    try {
      const cl = await closeCash(c, notes);
      toast("Caixa fechado");
      onClosed(cl);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <PdvModal open={open} onClose={() => !busy && onClose()} size="xl" title="Caixa"
      description={s ? `Aberto em ${dt(s.opened_at)} por ${s.opened_by_name}` : "Carregando…"}
      footer={s && (closing ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Btn onClick={() => setClosing(false)} className="sm:w-40">Voltar</Btn>
          <Btn variant="danger" disabled={busy} onClick={() => void close()} className="flex-1 uppercase">{busy ? "Fechando…" : "Confirmar fechamento"}</Btn>
        </div>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
          <Btn onClick={() => printCashSummary(s)}><Printer className="size-4" /> Imprimir resumo</Btn>
          <Btn variant="danger" onClick={() => setClosing(true)} className="uppercase">Fechar caixa</Btn>
        </div>
      ))}>
      <ErrorBox>{err}</ErrorBox>
      {!s ? (
        <p className="py-8 text-center text-muted-foreground">Carregando…</p>
      ) : closing ? (
        <div className="grid gap-4 md:grid-cols-[1fr_320px]">
          <SummaryBlock s={s} />
          <div className="rounded-xl border border-primary/40 p-3">
            <Field label="Dinheiro contado na gaveta">
              <MoneyInput value={counted} onChange={setCounted} autoFocus ariaLabel="Dinheiro contado" />
            </Field>
            <Line label="Esperado" value={money(s.expected_cash)} />
            <Line label="Contado" value={Number.isFinite(c) ? money(c) : "—"} />
            <Line label="Diferença" value={diff == null ? "—" : money(diff)} strong tone={diff == null || diff === 0 ? undefined : diff > 0 ? "pos" : "neg"} />
            <Field label="Observação do fechamento">
              <input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} />
            </Field>
            <p className="text-xs text-muted-foreground">O fechamento é salvo como registro histórico e não pode ser alterado depois.</p>
          </div>
        </div>
      ) : (
        <>
          <SummaryBlock s={s} />
          <h3 className="mb-2 mt-5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Sangrias e suprimentos</h3>
          {movs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma movimentação.</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {movs.map((m) => (
                <li key={m.id} className={cn("flex items-center justify-between gap-3 px-3 py-2 text-sm", m.cancelled_at && "opacity-50")}>
                  <div className="min-w-0">
                    <div className="font-bold">
                      {m.type === "sangria" ? "Sangria" : "Suprimento"} · {money(m.amount)}
                      {m.cancelled_at && <span className="ml-2 text-xs font-bold uppercase text-red-300">cancelada</span>}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {m.reason} — {m.created_by_name}, {dt(m.created_at)}
                      {m.cancelled_at && ` · cancelada por ${m.cancelled_by_name}: ${m.cancel_reason}`}
                    </div>
                  </div>
                  {!m.cancelled_at && (
                    <button type="button" onClick={() => setCancelMov(m)} className="shrink-0 rounded-md px-2 py-1 text-xs font-bold text-muted-foreground hover:bg-red-500/10 hover:text-red-300">
                      Corrigir
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <AuthorizeDialog
        open={!!cancelMov}
        isAdmin={isAdmin}
        title="Cancelar movimentação"
        description={cancelMov ? `${cancelMov.type === "sangria" ? "Sangria" : "Suprimento"} de ${money(cancelMov.amount)} — o registro é mantido como cancelado.` : ""}
        confirmLabel="Cancelar movimentação"
        onClose={() => setCancelMov(null)}
        onConfirm={async (reason, pin) => {
          const x = await cancelCashMovement(cancelMov!.id, reason, pin);
          setS(x);
          onSummary(x);
          setMovs(await listCashMovements(x.session_id));
          toast("Movimentação cancelada");
        }}
      />
    </PdvModal>
  );
}

export function ClosureDialog({ closure, onClose }: { closure: CashClosure | null; onClose: () => void }) {
  if (!closure) return null;
  return (
    <PdvModal open onClose={onClose} size="lg" title="Caixa fechado" description={`${dt(closure.closed_at)} — ${closure.closed_by_name}`}
      footer={<div className="flex gap-2"><Btn onClick={() => printCashClosure(closure)} className="flex-1"><Printer className="size-4" /> Imprimir relatório</Btn><Btn variant="primary" onClick={onClose} className="flex-1">Concluir</Btn></div>}>
      <SummaryBlock s={closure.summary} />
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg bg-secondary p-2"><div className="text-xs text-muted-foreground">Esperado</div><div className="font-display text-lg font-extrabold">{money(closure.expected_cash)}</div></div>
        <div className="rounded-lg bg-secondary p-2"><div className="text-xs text-muted-foreground">Contado</div><div className="font-display text-lg font-extrabold">{money(closure.counted_cash)}</div></div>
        <div className="rounded-lg bg-secondary p-2"><div className="text-xs text-muted-foreground">Diferença</div><div className={cn("font-display text-lg font-extrabold", closure.difference < 0 ? "text-red-300" : closure.difference > 0 ? "text-emerald-300" : "")}>{money(closure.difference)}</div></div>
      </div>
      {closure.notes && <p className="mt-3 text-sm text-muted-foreground">Obs.: {closure.notes}</p>}
    </PdvModal>
  );
}
