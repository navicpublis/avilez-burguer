import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Confirmação do Clube (opcionalmente pede motivo). Mesmo visual do módulo Motoboys. */
export function ClubConfirm({
  title, body, confirmLabel, danger, reason, reasonRequired, busy, error, onCancel, onConfirm,
}: {
  title: string; body: ReactNode; confirmLabel: string; danger?: boolean;
  reason?: { label: string; placeholder?: string }; reasonRequired?: boolean;
  busy?: boolean; error?: string | null; onCancel: () => void; onConfirm: (reason: string) => void;
}) {
  const [text, setText] = useState("");
  const blocked = busy || (reasonRequired && !text.trim());
  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/70 p-4 sm:items-center" onClick={() => !busy && onCancel()}>
      <div role="dialog" aria-modal="true" className="w-full max-w-sm rounded-2xl border border-border bg-card p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-condensed text-2xl uppercase">{title}</h2>
        <div className="mt-2 text-sm text-muted-foreground">{body}</div>
        {reason && (
          <div className="mt-3">
            <label className="mb-1.5 block text-[0.8rem] font-semibold">{reason.label}</label>
            <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={reason.placeholder} maxLength={200}
              onKeyDown={(e) => { if (e.key === "Enter" && !blocked) onConfirm(text.trim()); }}
              className="h-11 w-full rounded-md border border-border bg-secondary px-3 text-sm focus-visible:border-primary focus-visible:outline-none" />
          </div>
        )}
        {error && <p className="mt-3 rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">{error}</p>}
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onCancel} disabled={busy} className="h-11 flex-1 rounded-lg border border-border font-bold text-muted-foreground hover:text-foreground disabled:opacity-60">Cancelar</button>
          <button type="button" disabled={blocked} onClick={() => onConfirm(text.trim())}
            className={cn("h-11 flex-1 rounded-lg font-extrabold transition-colors active:scale-[0.99] disabled:opacity-50",
              danger ? "bg-red-500 text-white hover:bg-red-600" : "bg-primary text-primary-foreground hover:bg-brand-yellow-soft")}>
            {busy ? "Aguarde…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pede confirmação, executa a ação e mostra o erro sem fechar. */
export interface PendingAction {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  reason?: { label: string; placeholder?: string };
  reasonRequired?: boolean;
  run: (reason: string) => Promise<{ ok: true } | { ok: false; error: string }>;
}

export function ClubActionConfirm({ action, onClose, onDone }: { action: PendingAction | null; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!action) return null;
  return (
    <ClubConfirm
      title={action.title} body={action.body} confirmLabel={action.confirmLabel} danger={action.danger}
      reason={action.reason} reasonRequired={action.reasonRequired} busy={busy} error={error}
      onCancel={() => { setError(null); onClose(); }}
      onConfirm={async (reason) => {
        setBusy(true); setError(null);
        const r = await action.run(reason);
        setBusy(false);
        if (!r.ok) { setError(r.error); return; }
        onClose(); onDone();
      }}
    />
  );
}
