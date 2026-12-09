import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronLeft, MessageCircle, Loader2 } from "lucide-react";

import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetBody,
  SheetFooter,
} from "@/components/ui";
import { cn } from "@/lib/utils";
import { formatCurrency } from "@/utils/format";
import { buildOrderItems } from "@/services/cart-items";
import { toRemoteItems } from "@/services/order-items";
import { OrderItemList } from "@/components/order/OrderItemList";
import {
  type CustomerData,
  type PaymentMethod,
  type Order,
  type OrderItem,
  generateOrderId,
  trackingUrl,
  saveOrder,
  whatsappUrl,
  placeRemoteOrder,
  type RemoteOrderPayload,
} from "@/services/orders";
import { clientUsesBackend, emergencyMode } from "@/lib/supabase";
import { useShop } from "@/store/shop-context";
import { useNeighborhoods, useSettings } from "@/hooks";
import { ClubCheckout, ClubPlacedNote, type ClubUse } from "@/components/club/ClubCheckout";
import { invalidateClubPortal, useClubInfo } from "@/hooks/use-club";
import { clearStoredRef, clubErrorMessage, getClubToken, getStoredRef, setClubToken, setPendingReward } from "@/services/club";
import { enterClub } from "@/services/club-db";

const EMPTY: CustomerData = {
  name: "",
  phone: "",
  street: "",
  number: "",
  complement: "",
  neighborhood: "",
  reference: "",
  cep: "",
};

const PAYMENTS: PaymentMethod[] = ["PIX", "Dinheiro", "Cartão na Entrega"];

type Errors = Partial<Record<keyof CustomerData, string>>;

/**
 * CheckoutSheet — checkout em bottom sheet quase tela cheia, 4 passos:
 *   1) Dados do cliente  2) Endereço  3) Pagamento  4) Resumo
 * A taxa de entrega vem do BAIRRO escolhido (Select). Ao confirmar: gera ID +
 * link de rastreio, salva o pedido, abre o WhatsApp com a mensagem pronta e
 * mostra a tela de sucesso. Nunca troca de página.
 */
export function CheckoutSheet() {
  const {
    checkoutOpen,
    closeCheckout,
    cart,
    subtotal,
    fee,
    feeReady,
    discount,
    total,
    coupon,
    applyCoupon,
    neighborhoodId,
    setNeighborhoodId,
    customer,
    saveCustomer,
    clear,
  } = useShop();

  const neighborhoods = useNeighborhoods();
  const { storeOpen } = useSettings();

  const [step, setStep] = useState(1);
  const wasOpenRef = useRef(false); // detecta a abertura real (fechado→aberto) p/ resetar só então
  const [form, setForm] = useState<CustomerData>(customer ?? EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [payment, setPayment] = useState<PaymentMethod>("PIX");
  const [changeFor, setChangeFor] = useState("");
  const [notes, setNotes] = useState("");
  const [couponCode, setCouponCode] = useState(coupon ?? "");
  const [couponNotice, setCouponNotice] = useState<{ ok: boolean; msg: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [placed, setPlaced] = useState<Order | null>(null);
  const [placedCode, setPlacedCode] = useState<string | null>(null); // link de indicação após o pedido
  const { info: clubInfo } = useClubInfo();
  const [orderError, setOrderError] = useState<string | null>(null);
  // Clube Avilez: recompensa usada neste pedido (prévia; o servidor confirma)
  const [clubUse, setClubUse] = useState<ClubUse | null>(null);

  // ao abrir: passo 1, recarrega dados salvos e tenta casar o bairro salvo
  useEffect(() => {
    // Reseta o formulário SOMENTE numa abertura real do checkout (transição
    // fechado→aberto). Não reseta quando muda customer/coupon/subtotal/total —
    // isso fechava/voltava o checkout para a etapa 1 sem motivo.
    if (!checkoutOpen) { wasOpenRef.current = false; return; }
    if (wasOpenRef.current) return; // já estava aberto: mudança de dado, não reabrir
    wasOpenRef.current = true;
    setStep(1);
    setForm(customer ?? EMPTY);
    setErrors({});
    setPlaced(null);
    setOrderError(null);
    setSubmitting(false);
    setCouponCode(coupon ?? "");
    setCouponNotice(null);
    setClubUse(null);
    if (customer?.neighborhood) {
      const match = neighborhoods.find(
        (n) => n.name.toLowerCase() === customer.neighborhood.toLowerCase()
      );
      if (match) setNeighborhoodId(match.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkoutOpen]);

  const set = (k: keyof CustomerData, v: string) =>
    setForm((f) => ({ ...f, [k]: v }));

  function selectNeighborhood(id: string) {
    setNeighborhoodId(id || null);
    const n = neighborhoods.find((x) => x.id === id);
    setForm((f) => ({ ...f, neighborhood: n?.name ?? "" }));
    setErrors((e) => ({ ...e, neighborhood: undefined }));
  }

  function validateStep1(): boolean {
    const e: Errors = {};
    if (!form.name.trim()) e.name = "Informe seu nome";
    const digits = form.phone.replace(/\D/g, "");
    if (!form.phone.trim()) e.phone = "Informe seu WhatsApp";
    else if (digits.length < 10) e.phone = "Número incompleto";
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  const selectedHoodEarly = neighborhoods.find((n) => n.id === neighborhoodId) ?? null;
  // "Retirada no local" é um bairro de taxa 0 — detectado pelo nome.
  const isPickupSelected = !!selectedHoodEarly && /retirada/i.test(selectedHoodEarly.name);

  function validateStep2(): boolean {
    const e: Errors = {};
    if (!neighborhoodId || !feeReady) e.neighborhood = "Selecione um bairro";
    // Retirada no local: não exige endereço de entrega.
    if (!isPickupSelected) {
      if (!form.street.trim()) e.street = "Informe a rua";
      if (!form.number.trim()) e.number = "Nº";
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  const selectedHood = selectedHoodEarly;

  // Estrutura ÚNICA (order-items): a mesma lista alimenta o resumo, o payload
  // do banco e a mensagem do WhatsApp — cada unidade com base + adicionais.
  const orderItems: OrderItem[] = useMemo(() => buildOrderItems(cart), [cart]);

  function handleCoupon() {
    if (!couponCode.trim()) return;
    const ok = applyCoupon(couponCode);
    setCouponNotice(
      ok
        ? { ok: true, msg: "Cupom aplicado com sucesso." }
        : { ok: false, msg: "Cupom incorreto ou indisponível." }
    );
    window.setTimeout(() => setCouponNotice(null), 3000);
  }

  // Recompensa do Clube não acumula com cupom: com ela, vale só o desconto do Clube.
  const shownDiscount = clubUse ? clubUse.discount : discount;
  const shownTotal = clubUse ? Math.max(0, subtotal + fee - clubUse.discount) : total;

  function onClubChange(v: ClubUse | null) {
    if (v && coupon) { applyCoupon(""); setCouponCode(""); setCouponNotice(null); }
    setClubUse(v);
  }

  const canConfirm = feeReady && cart.length > 0 && !submitting && storeOpen;

  async function confirm() {
    if (!canConfirm) return;

    // Abre a aba do WhatsApp AINDA no gesto do clique (antes de qualquer await).
    // Sem isso, Safari/iPhone e Chrome Android bloqueiam o window.open que
    // acontece depois do await do create_order (popup bloqueado).
    let waWindow: Window | null = null;
    try {
      waWindow = window.open("", "_blank");
    } catch {
      waWindow = null;
    }

    setSubmitting(true);
    setOrderError(null);

    const localId = generateOrderId();
    let orderId = localId;
    let tracking = trackingUrl(localId);
    let finalItems: OrderItem[] = orderItems;
    let finalTotals = { subtotal, fee, discount: shownDiscount, total: shownTotal };
    const clubToken = getClubToken();

    try {
      // Com backend ativo: o pedido é SALVO NO BANCO antes de abrir o WhatsApp.
      // O servidor calcula taxa/desconto e devolve order_number + public_token.
      // Em MODO EMERGÊNCIA (clientUsesBackend=false) este bloco é PULADO: o
      // pedido é montado localmente e enviado direto pelo WhatsApp, sem tocar
      // na Supabase (nem RPC, nem Auth, nem Storage).
      if (clientUsesBackend) {
        const payload: RemoteOrderPayload = {
          customer: { name: form.name, phone: form.phone },
          address: {
            street: form.street, number: form.number, complement: form.complement,
            reference: form.reference, cep: form.cep,
          },
          delivery_zone_id: neighborhoodId ?? "",
          payment_method: payment,
          change_for: payment === "Dinheiro" && changeFor ? changeFor.replace(",", ".") : null,
          coupon_code: clubUse ? null : coupon,
          customer_notes: notes.trim(),
          items: toRemoteItems(orderItems),
          // Clube Avilez (opcionais; o banco valida tudo)
          referral_code: getStoredRef(),
          club_reward: clubUse && clubToken
            ? { reward_id: clubUse.rewardId, product_id: clubUse.productId, token: clubToken }
            : null,
        };
        const res = await placeRemoteOrder(payload); // lança erro se falhar
        orderId = res.orderNumber;
        tracking = trackingUrl(res.publicToken);
        // O WhatsApp sai com EXATAMENTE o que o banco gravou (itens e totais
        // revalidados no servidor) — Admin, comanda e WhatsApp não divergem.
        if (res.items) finalItems = res.items;
        if (res.subtotal != null) finalTotals = {
          subtotal: res.subtotal,
          fee: res.fee ?? fee,
          discount: res.discount ?? discount,
          total: res.total ?? total,
        };
      }

      const order: Order = {
        id: orderId,
        createdAt: new Date().toISOString(),
        status: "Aguardando envio",
        customer: form,
        payment,
        changeFor: payment === "Dinheiro" && changeFor ? changeFor : null,
        items: finalItems,
        subtotal: finalTotals.subtotal,
        fee: finalTotals.fee,
        discount: finalTotals.discount,
        coupon: finalTotals.discount > 0 && !clubUse ? coupon : null,
        discountLabel: clubUse && finalTotals.discount > 0 ? `Clube Avilez — ${clubUse.label}` : undefined,
        total: finalTotals.total,
        notes: notes.trim() || undefined,
        trackingUrl: tracking,
      };
      saveCustomer(form);
      saveOrder(order); // mantém uma cópia local (o admin vê no mesmo dispositivo)

      // Monta a URL do WhatsApp SEMPRE nova (a partir deste pedido).
      const wa = whatsappUrl(order);
      clear(); // limpa o carrinho SÓ após o pedido ter sido criado com sucesso
      if (clientUsesBackend) {
        // código de indicação vale só no 1º pedido; recompensa usada sai da fila
        clearStoredRef();
        if (clubUse) setPendingReward(null);
        invalidateClubPortal();
        // entra no Clube com o mesmo nome/WhatsApp do pedido → link de indicação na tela de sucesso
        setPlacedCode(null);
        if (clubInfo) {
          enterClub(form.name, form.phone)
            .then((r) => { if (r.ok) { setClubToken(r.token); setPlacedCode(r.code || null); invalidateClubPortal(); } })
            .catch(() => { /* silencioso: o pedido já foi feito */ });
        }
      }
      setPlaced(order);
      setStep(5);

      // Abre o WhatsApp: usa a aba já aberta no clique; se foi bloqueada,
      // navega na própria aba (garantido no mobile, sem popup).
      if (waWindow && !waWindow.closed) {
        waWindow.location.href = wa;
      } else {
        window.location.href = wa;
      }
    } catch (e) {
      // Falhou salvar no Supabase: NÃO abrir WhatsApp, avisar pela UI existente.
      if (waWindow && !waWindow.closed) {
        try { waWindow.close(); } catch { /* ignore */ }
      }
      const msg = e instanceof Error ? e.message : String(e ?? "");
      setOrderError(/CLUBE_/.test(msg)
        ? clubErrorMessage(msg)
        : "Não foi possível registrar seu pedido agora. Verifique sua conexão e tente novamente.");
    } finally {
      setSubmitting(false);
    }
  }

  const success = step === 5 && placed;
  const feeLabel = feeReady ? (fee > 0 ? formatCurrency(fee) : "Grátis") : "A calcular";
  const stepTitles = ["Seus dados", "Endereço", "Pagamento", "Resumo"];

  return (
    <Sheet open={checkoutOpen} onOpenChange={(o: boolean) => !o && closeCheckout()}>
      <SheetContent side="bottom" className="h-[95dvh]">
        <SheetHeader className="flex-row items-center gap-3 pb-2 pr-12">
          {step > 1 && step < 5 && (
            <button
              type="button"
              aria-label="Voltar"
              onClick={() => setStep((s) => s - 1)}
              className="flex size-8 items-center justify-center rounded-full bg-secondary text-foreground transition-colors hover:bg-accent active:scale-95"
            >
              <ChevronLeft className="size-5" />
            </button>
          )}
          <SheetTitle>{success ? "Quase lá!" : stepTitles[step - 1]}</SheetTitle>
        </SheetHeader>

        {!success && (
          <div className="px-6 pb-3">
            <div className="flex gap-1.5">
              {[1, 2, 3, 4].map((s) => (
                <span
                  key={s}
                  className={cn(
                    "h-1 flex-1 rounded-full transition-colors duration-hover",
                    s <= step ? "bg-primary" : "bg-secondary"
                  )}
                />
              ))}
            </div>
            <div className="mt-1.5 text-[0.72rem] font-semibold uppercase tracking-wider text-muted-foreground">
              Passo {step} de 4
            </div>
          </div>
        )}

        <SheetBody className="overflow-x-hidden">
          {/* PASSO 1 — Dados do cliente */}
          {step === 1 && (
            <div className="flex flex-col gap-4">
              {emergencyMode && (
                <p className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5 text-[0.82rem] text-muted-foreground">
                  Pedidos online funcionando normalmente pelo WhatsApp.
                </p>
              )}
              <Field label="Nome" error={errors.name}>
                <input
                  className={inputCls(errors.name)}
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  placeholder="Seu nome completo"
                  autoComplete="name"
                />
              </Field>
              <Field label="Telefone (WhatsApp)" error={errors.phone}>
                <input
                  className={inputCls(errors.phone)}
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                  placeholder="(21) 99999-9999"
                  inputMode="tel"
                  autoComplete="tel"
                />
              </Field>
            </div>
          )}

          {/* PASSO 2 — Endereço */}
          {step === 2 && (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-[1fr_5.5rem] gap-3">
                <Field label="Rua" error={errors.street}>
                  <input className={inputCls(errors.street)} value={form.street} onChange={(e) => set("street", e.target.value)} placeholder="Rua / Avenida" autoComplete="address-line1" />
                </Field>
                <Field label="Número" error={errors.number}>
                  <input className={inputCls(errors.number)} value={form.number} onChange={(e) => set("number", e.target.value)} placeholder="123" inputMode="numeric" />
                </Field>
              </div>
              <Field label="Complemento (opcional)">
                <input className={inputCls()} value={form.complement} onChange={(e) => set("complement", e.target.value)} placeholder="Apto, bloco, casa..." />
              </Field>

              <Field label="Bairro" error={errors.neighborhood}>
                <div className="relative">
                  <select
                    className={cn(selectCls(errors.neighborhood), "appearance-none pr-10")}
                    value={neighborhoodId ?? ""}
                    onChange={(e) => selectNeighborhood(e.target.value)}
                  >
                    <option value="" disabled>
                      Selecione seu bairro
                    </option>
                    {neighborhoods.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} · {n.fee > 0 ? formatCurrency(n.fee) : "Grátis"}
                      </option>
                    ))}
                  </select>
                  <ChevronLeft className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 -rotate-90 text-muted-foreground" />
                </div>
                {selectedHood && (
                  <p className="mt-1.5 text-[0.8rem] text-muted-foreground">
                    Taxa {selectedHood.fee > 0 ? formatCurrency(selectedHood.fee) : "grátis"} · entrega em {selectedHood.avgTime}
                  </p>
                )}
              </Field>

              <Field label="Ponto de referência (opcional)">
                <input className={inputCls()} value={form.reference} onChange={(e) => set("reference", e.target.value)} placeholder="Perto de..." />
              </Field>
              <Field label="CEP (opcional)">
                <input className={inputCls()} value={form.cep} onChange={(e) => set("cep", e.target.value)} placeholder="00000-000" inputMode="numeric" autoComplete="postal-code" />
              </Field>
            </div>
          )}

          {/* PASSO 3 — Pagamento */}
          {step === 3 && (
            <div className="flex flex-col gap-2.5">
              <div className="mb-1 text-[0.78rem] font-bold uppercase tracking-wider text-muted-foreground">
                Forma de pagamento
              </div>
              {PAYMENTS.map((p) => {
                const on = payment === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPayment(p)}
                    className={cn(
                      "flex items-center justify-between rounded-lg border bg-secondary px-4 py-3.5 text-left transition-colors active:scale-[0.99]",
                      on ? "border-primary" : "border-border hover:bg-accent"
                    )}
                  >
                    <span className="font-semibold">{p}</span>
                    <span
                      className={cn(
                        "flex size-5 items-center justify-center rounded-full border-2 transition-colors",
                        on ? "border-primary bg-primary" : "border-border"
                      )}
                    >
                      <Check className={cn("size-3 text-primary-foreground", on ? "opacity-100" : "opacity-0")} strokeWidth={3} />
                    </span>
                  </button>
                );
              })}

              {payment === "Dinheiro" && (
                <div className="mt-2">
                  <label className="mb-1.5 block text-[0.85rem] font-semibold">Troco para quanto?</label>
                  <input
                    className={inputCls()}
                    value={changeFor}
                    onChange={(e) => setChangeFor(e.target.value)}
                    placeholder="Ex.: 100,00 (deixe vazio se não precisa)"
                    inputMode="decimal"
                  />
                </div>
              )}
              {payment === "PIX" && (
                <p className="mt-2 rounded-md bg-secondary px-3.5 py-2.5 text-[0.82rem] text-muted-foreground">
                  A chave PIX será enviada na confirmação pelo WhatsApp.
                </p>
              )}

              <div className="mt-3">
                <label className="mb-1.5 block text-[0.85rem] font-semibold">Observações (opcional)</label>
                <textarea
                  className={cn(inputCls(), "h-24 resize-none py-2.5")}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Alguma observação para a cozinha ou a entrega?"
                />
              </div>
            </div>
          )}

          {/* PASSO 4 — Resumo */}
          {step === 4 && (
            <div className="flex flex-col gap-3">
              <OrderItemList items={orderItems} />

              {emergencyMode ? (
                <p className="mt-1 rounded-md border border-border bg-secondary px-3 py-2.5 text-[0.8rem] text-muted-foreground">
                  Cupons temporariamente indisponíveis.
                </p>
              ) : (
                <>
              <div className="mt-1 flex gap-2">
                <input
                  value={couponCode}
                  onChange={(e) => setCouponCode(e.target.value)}
                  disabled={!!clubUse}
                  placeholder={clubUse ? "Recompensa do Clube aplicada" : "Cupom de desconto"}
                  className={cn(inputCls(), "uppercase placeholder:normal-case")}
                />
                <button
                  type="button"
                  onClick={handleCoupon}
                  disabled={!couponCode.trim() || !!clubUse}
                  className="h-12 shrink-0 rounded-md border border-border bg-secondary px-4 text-[0.85rem] font-bold text-foreground transition-colors hover:bg-accent active:scale-[0.98] disabled:opacity-50"
                >
                  Aplicar
                </button>
              </div>
              {couponNotice && (
                <p className={cn("text-xs font-medium", couponNotice.ok ? "text-emerald-400" : "text-red-400")}>
                  {couponNotice.msg}
                </p>
              )}
                </>
              )}

              {!emergencyMode && (
                <ClubCheckout subtotal={subtotal} value={clubUse} onChange={onClubChange} />
              )}

              <div className="mt-2 flex flex-col gap-2">
                <Row label="Subtotal" value={formatCurrency(subtotal)} muted />
                <Row label="Taxa de entrega" value={feeLabel} muted />
                {shownDiscount > 0 && (
                  <Row
                    label={clubUse ? `Clube Avilez (${clubUse.label})` : `Desconto (${coupon})`}
                    value={`− ${formatCurrency(shownDiscount)}`}
                    className="text-emerald-400"
                  />
                )}
                <div className="mt-1 flex items-center justify-between border-t border-border pt-2 font-display text-xl font-extrabold">
                  <span>Total</span>
                  <span>{formatCurrency(shownTotal)}</span>
                </div>
              </div>

              <p className="mt-1 text-[0.8rem] text-muted-foreground">
                Pagamento: <span className="text-foreground">{payment}</span>
                {payment === "Dinheiro" && changeFor ? ` (troco p/ ${changeFor})` : ""}
                {selectedHood ? ` · Entrega em ${selectedHood.avgTime}` : ""}
              </p>
            </div>
          )}

          {/* PASSO 5 — Sucesso */}
          {success && placed && (
            <div className="flex flex-col items-center gap-4 py-6 text-center">
              <span className="flex size-16 animate-scale-in items-center justify-center rounded-full bg-primary">
                <MessageCircle className="size-8 text-primary-foreground" />
              </span>
              <div>
                <h3 className="font-display text-xl font-bold">Seu pedido foi preparado.</h3>
                <p className="mt-1.5 max-w-[28ch] text-[0.95rem] text-muted-foreground">
                  Agora basta enviá-lo pelo WhatsApp para a Avilez Burguer.
                </p>
              </div>
              <div className="w-full rounded-lg border border-border bg-secondary p-4 text-left">
                <div className="text-[0.78rem] font-bold uppercase tracking-wider text-muted-foreground">Pedido</div>
                <div className="font-display text-lg font-extrabold">{placed.id}</div>
                {!emergencyMode && (
                  <>
                    <div className="mt-2 text-[0.78rem] font-bold uppercase tracking-wider text-muted-foreground">
                      Acompanhar
                    </div>
                    <a href={placed.trackingUrl} className="break-all text-[0.82rem] text-primary underline">
                      {placed.trackingUrl}
                    </a>
                  </>
                )}
              </div>
              {!emergencyMode && <ClubPlacedNote productsValue={placed.subtotal - placed.discount} code={placedCode} />}
            </div>
          )}
        </SheetBody>

        <SheetFooter>
          {step === 1 && (
            <button type="button" onClick={() => validateStep1() && setStep(2)} className={ctaCls}>
              Continuar
            </button>
          )}
          {step === 2 && (
            <button type="button" onClick={() => validateStep2() && setStep(3)} className={ctaCls}>
              Continuar
            </button>
          )}
          {step === 3 && (
            <button type="button" onClick={() => setStep(4)} className={ctaCls}>
              Revisar pedido
            </button>
          )}
          {step === 4 && !storeOpen && (
            <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-center text-sm font-semibold text-red-300">
              Loja fechada no momento — não é possível finalizar agora.
            </p>
          )}
          {step === 4 && orderError && (
            <p className="mb-2 rounded-md bg-red-500/10 px-3 py-2 text-center text-sm font-semibold text-red-300">
              {orderError}
            </p>
          )}
          {step === 4 && (
            <button
              type="button"
              onClick={confirm}
              disabled={!canConfirm}
              className={cn(ctaCls, "gap-2 disabled:opacity-60")}
            >
              {submitting ? (
                <>
                  <Loader2 className="size-5 animate-spin" /> Enviando...
                </>
              ) : (
                <>Confirmar Pedido · {formatCurrency(shownTotal)}</>
              )}
            </button>
          )}
          {success && placed && (
            <div className="grid grid-cols-1 gap-2.5">
              <button
                type="button"
                onClick={() => window.open(whatsappUrl(placed), "_blank")}
                className={cn(ctaCls, "gap-2")}
              >
                <MessageCircle className="size-5" /> Abrir WhatsApp novamente
              </button>
              <button
                type="button"
                onClick={closeCheckout}
                className="h-12 rounded-lg border-[1.5px] border-border font-bold text-foreground transition-colors hover:bg-secondary active:scale-[0.99]"
              >
                Voltar ao início
              </button>
            </div>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ---------- helpers de UI ----------
const ctaCls =
  "flex h-14 w-full items-center justify-center rounded-lg bg-primary font-bold text-primary-foreground transition-[background-color,transform] duration-hover ease-brand hover:bg-brand-yellow-soft active:scale-[0.99] disabled:pointer-events-none";

/** Inputs com fonte 16px (text-base) para não disparar zoom no iOS. */
function inputCls(error?: string) {
  return cn(
    "h-12 w-full rounded-md border bg-secondary px-3.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25",
    error ? "border-red-500/70" : "border-border focus-visible:border-primary"
  );
}
function selectCls(error?: string) {
  return cn(
    "h-12 w-full rounded-md border bg-secondary px-3.5 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25",
    error ? "border-red-500/70" : "border-border focus-visible:border-primary"
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <label className="mb-1.5 block text-[0.85rem] font-semibold text-foreground">{label}</label>
      {children}
      {error && <p className="mt-1 text-[0.78rem] text-red-400">{error}</p>}
    </div>
  );
}

function Row({
  label,
  value,
  muted,
  className,
}: {
  label: string;
  value: string;
  muted?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between text-[0.92rem]",
        muted && "text-muted-foreground",
        className
      )}
    >
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}
