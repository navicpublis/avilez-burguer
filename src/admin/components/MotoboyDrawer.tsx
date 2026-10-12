import { useState } from "react";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { sanitizeMoneyInput } from "@/services/pricing";
import { formatWhatsapp, validateMotoboy, type Motoboy, type MotoboyForm } from "@/services/motoboys";
import { createMotoboy, updateMotoboy } from "@/services/motoboys-db";

/** Drawer de cadastro/edição de motoboy (mesmo padrão do CouponDrawer). */
export function MotoboyDrawer({
  motoboy,
  others,
  onClose,
  onSaved,
}: {
  /** null = novo motoboy */
  motoboy: Motoboy | null;
  /** demais motoboys (para barrar duplicidade acidental) */
  others: Motoboy[];
  onClose: () => void;
  onSaved: (m: Motoboy) => void;
}) {
  const editing = motoboy;
  const [form, setForm] = useState<MotoboyForm>(() => ({
    name: editing?.name ?? "",
    whatsapp: editing ? formatWhatsapp(editing.whatsapp) : "",
    dailyRate: editing ? editing.dailyRate.toFixed(2).replace(".", ",") : "",
    active: editing?.active ?? true,
  }));
  const [errors, setErrors] = useState<Partial<Record<keyof MotoboyForm, string>>>({});
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const set = <K extends keyof MotoboyForm>(k: K, v: MotoboyForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
  };

  async function save() {
    if (saving) return; // evita duplo envio (cadastro duplicado acidental)
    setServerError(null);
    const v = validateMotoboy(form, others.filter((o) => o.id !== editing?.id));
    if (!v.ok) { setErrors(v.errors); return; }
    setSaving(true);
    const r = editing ? await updateMotoboy(editing.id, v.value) : await createMotoboy(v.value);
    setSaving(false);
    if (!r.ok) { setServerError(r.error); return; } // mantém os campos digitados
    onSaved(r.data);
  }

  const field = "h-11 w-full rounded-md border bg-secondary px-3 text-sm focus-visible:border-primary focus-visible:outline-none";
  const lbl = "mb-1.5 block text-[0.8rem] font-semibold text-foreground";
  const err = (k: keyof MotoboyForm) => errors[k] && <p className="mt-1 text-xs font-semibold text-red-400">{errors[k]}</p>;

  return (
    <>
      <div className="fixed inset-0 z-[60] bg-black/60" onClick={() => !saving && onClose()} />
      <aside className="fixed inset-y-0 right-0 z-[60] flex w-full max-w-md flex-col border-l border-border bg-card">
        <header className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="font-display text-lg font-bold">{editing ? "Editar motoboy" : "Novo motoboy"}</div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Fechar" className="flex size-9 items-center justify-center rounded-full bg-secondary hover:bg-accent">
            <X className="size-5" />
          </button>
        </header>

        <form
          className="flex flex-1 flex-col overflow-hidden"
          onSubmit={(e) => { e.preventDefault(); void save(); }}
        >
          <div className="flex-1 overflow-y-auto px-5 py-4">
            <div className="flex flex-col gap-4">
              <div>
                <label className={lbl} htmlFor="mb-name">Nome</label>
                <input id="mb-name" className={cn(field, errors.name ? "border-red-500" : "border-border")} value={form.name}
                  onChange={(e) => set("name", e.target.value)} placeholder="Ex.: Luiz Silva" autoComplete="off" maxLength={60} />
                {err("name")}
              </div>
              <div>
                <label className={lbl} htmlFor="mb-wa">WhatsApp</label>
                <input id="mb-wa" className={cn(field, errors.whatsapp ? "border-red-500" : "border-border")} value={form.whatsapp}
                  onChange={(e) => set("whatsapp", e.target.value.replace(/[^\d()+\-\s]/g, ""))}
                  onBlur={() => { const d = form.whatsapp.replace(/\D/g, ""); if (d.length >= 10) set("whatsapp", formatWhatsapp(d.length > 11 && d.startsWith("55") ? d.slice(2) : d)); }}
                  inputMode="tel" placeholder="(21) 99999-1111" autoComplete="off" />
                {err("whatsapp")}
              </div>
              <div>
                <label className={lbl} htmlFor="mb-rate">Valor da diária (R$)</label>
                <input id="mb-rate" className={cn(field, errors.dailyRate ? "border-red-500" : "border-border")} value={form.dailyRate}
                  onChange={(e) => set("dailyRate", sanitizeMoneyInput(e.target.value))}
                  type="text" inputMode="decimal" placeholder="40,00" autoComplete="off" />
                {err("dailyRate")}
                <p className="mt-1 text-xs text-muted-foreground">Cada motoboy tem a sua diária. Alterar aqui não muda dias já fechados.</p>
              </div>

              <button type="button" onClick={() => set("active", !form.active)} className="flex items-center justify-between rounded-md border border-border bg-secondary px-4 py-3">
                <span className="text-sm font-semibold">Status: {form.active ? "Ativo" : "Inativo"}</span>
                <span className={cn("relative h-6 w-11 rounded-full transition-colors", form.active ? "bg-primary" : "bg-neutral-700")}>
                  <span className={cn("absolute top-0.5 size-5 rounded-full bg-white transition-transform", form.active ? "translate-x-[1.4rem]" : "translate-x-0.5")} />
                </span>
              </button>

              {serverError && <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">{serverError}</p>}
            </div>
          </div>

          <div className="border-t border-border p-4">
            <button type="submit" disabled={saving} className="h-12 w-full rounded-lg bg-primary font-bold text-primary-foreground transition-colors hover:bg-brand-yellow-soft active:scale-[0.99] disabled:opacity-60">
              {saving ? "Salvando…" : editing ? "Salvar alterações" : "Cadastrar motoboy"}
            </button>
          </div>
        </form>
      </aside>
    </>
  );
}
