import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { getNeighborhood } from "@/services/neighborhoods-store";
import { validateCoupon } from "@/services/coupons-store";
import type { CustomerData } from "@/services/orders";
import {
  cartItemDetail,
  isPerUnitProduct,
  newUid,
  sanitizeAddons,
  type CartAddonSel,
  type CartItem,
} from "@/services/cart-items";

export type { CartItem, CartAddonSel } from "@/services/cart-items";

const STORAGE_KEY = "avilez_cart";

/** Personalização de UMA linha/unidade (o que o ProductSheet produz). */
export interface ItemCustomization {
  addons: CartAddonSel[];
  obs: string;
  combo?: boolean;
}

// ---------- reducer ----------
type CartAction =
  | { type: "add"; items: CartItem[] }
  | { type: "update"; uid: string; patch: Partial<Omit<CartItem, "uid" | "id">> }
  | { type: "setQty"; uid: string; qty: number }
  | { type: "remove"; uid: string }
  | { type: "clear" };

function signature(i: Pick<CartItem, "id" | "addons" | "obs" | "combo">) {
  const adds = [...i.addons].sort((a, b) => a.id.localeCompare(b.id)).map((a) => `${a.id}*${a.qty}`).join(",");
  return i.id + "|" + adds + "|" + i.obs.trim() + "|" + (i.combo ? "combo" : "");
}

function cartReducer(state: CartItem[], action: CartAction): CartItem[] {
  switch (action.type) {
    case "add": {
      let next = state.slice();
      for (const item of action.items) {
        // Hambúrgueres/combos: cada unidade é uma linha própria (nunca junta).
        // Demais produtos: junta com a linha idêntica (mesma personalização).
        if (!isPerUnitProduct(item.id)) {
          const sig = signature(item);
          const idx = next.findIndex((i) => signature(i) === sig);
          if (idx >= 0) {
            next[idx] = { ...next[idx], qty: next[idx].qty + item.qty };
            continue;
          }
        }
        next = [...next, item];
      }
      return next;
    }
    case "update": {
      const idx = state.findIndex((i) => i.uid === action.uid);
      if (idx < 0) return state;
      const next = state.slice();
      next[idx] = {
        ...next[idx],
        ...action.patch,
        addons: action.patch.addons ? sanitizeAddons(action.patch.addons) : next[idx].addons,
        obs: (action.patch.obs ?? next[idx].obs).trim(),
      };
      if (next[idx].qty <= 0) next.splice(idx, 1);
      return next;
    }
    case "setQty": {
      const idx = state.findIndex((i) => i.uid === action.uid);
      if (idx < 0) return state;
      const next = state.slice();
      if (action.qty <= 0) {
        next.splice(idx, 1);
        return next;
      }
      next[idx] = { ...next[idx], qty: Math.floor(action.qty) };
      return next;
    }
    case "remove":
      return state.filter((i) => i.uid !== action.uid);
    case "clear":
      return [];
    default:
      return state;
  }
}

function loadCart(): CartItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    // Sanitiza item a item: ignora só os inválidos (dados antigos/incompatíveis),
    // sem descartar o carrinho inteiro nem deixar a app quebrar. Carrinho do
    // formato antigo (addons: string[], sem uid) é convertido aqui.
    return raw
      .filter((it) => it && typeof it === "object" && typeof it.id === "string" && it.id)
      .map((it) => ({
        uid: typeof it.uid === "string" && it.uid ? it.uid : newUid(),
        id: String(it.id),
        qty: Number.isFinite(Number(it.qty)) && Number(it.qty) > 0 ? Math.floor(Number(it.qty)) : 1,
        addons: sanitizeAddons(it.addons),
        obs: typeof it.obs === "string" ? it.obs : "",
        combo: it.combo === true,
      }));
  } catch {
    return [];
  }
}

// ---------- contexto ----------
interface ShopValue {
  cart: CartItem[];
  /** Adiciona linhas. Hambúrguer/combo: passe UMA personalização por unidade. */
  addItems: (productId: string, units: (ItemCustomization & { qty?: number })[]) => void;
  /** Altera a personalização (e/ou qtd) de uma linha específica do carrinho. */
  updateItem: (uid: string, patch: Partial<ItemCustomization> & { qty?: number }) => void;
  setQty: (uid: string, qty: number) => void;
  remove: (uid: string) => void;
  clear: () => void;
  // cálculos
  count: number;
  unitPrice: (item: CartItem) => number;
  subtotal: number;
  /** Taxa de entrega do bairro selecionado (0 enquanto não há bairro). */
  fee: number;
  /** true quando um bairro ativo foi escolhido (senão a taxa é "A calcular"). */
  feeReady: boolean;
  discount: number;
  total: number;
  /** Bairro de entrega selecionado (id do neighborhoods-store). */
  neighborhoodId: string | null;
  setNeighborhoodId: (id: string | null) => void;
  // cupom
  coupon: string | null;
  applyCoupon: (code: string) => boolean;
  // UI dos sheets
  categoriesOpen: boolean;
  openCategories: () => void;
  closeCategories: () => void;
  productId: string | null;
  /** uid da linha do carrinho em edição (null = adicionando novas unidades). */
  editingUid: string | null;
  openProduct: (id: string) => void;
  /** Abre o produto para editar UMA linha/unidade do carrinho. */
  editItem: (uid: string) => void;
  closeProduct: () => void;
  cartOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
  // checkout
  checkoutOpen: boolean;
  openCheckout: () => void;
  closeCheckout: () => void;
  customer: CustomerData | null;
  saveCustomer: (data: CustomerData) => void;
}

const ShopContext = createContext<ShopValue | null>(null);

export function ShopProvider({ children }: { children: ReactNode }) {
  const [cart, dispatch] = useReducer(cartReducer, [], loadCart);
  const [coupon, setCoupon] = useState<string | null>(null);
  const [neighborhoodId, setNeighborhoodId] = useState<string | null>(null);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [productId, setProductId] = useState<string | null>(null);
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const openingCheckoutRef = useRef(false); // trava anti clique-duplo na transição carrinho→checkout
  const [customer, setCustomer] = useState<CustomerData | null>(() => {
    try {
      const raw = localStorage.getItem("avilez_customer");
      return raw ? (JSON.parse(raw) as CustomerData) : null;
    } catch {
      return null;
    }
  });

  // persiste o carrinho no navegador
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
    } catch {
      /* ignore */
    }
  }, [cart]);

  // Preço de UMA unidade da linha = base + adicionais (qtd × preço) + combo.
  // Mesma conta usada no resumo, WhatsApp e payload (cart-items.ts).
  const unitPrice = (item: CartItem) => cartItemDetail(item).unitPrice;

  /** Transição segura entre sheets (fecha um, espera o render, abre o outro). */
  const nextFrame = (cb: () => void) => {
    const raf = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (fn: FrameRequestCallback) => window.setTimeout(() => fn(0), 16);
    raf(() => raf(cb));
  };

  const value = useMemo<ShopValue>(() => {
    const count = cart.reduce((s, i) => s + i.qty, 0);
    const subtotal = cart.reduce((s, i) => s + unitPrice(i) * i.qty, 0);
    // Taxa só existe depois que o cliente escolhe um bairro ATIVO.
    const nb = getNeighborhood(neighborhoodId);
    const feeReady = !!nb && nb.active;
    const fee = feeReady ? nb!.fee : 0;
    const c = coupon ? validateCoupon(coupon, subtotal) : null;
    const discount = c ? (c.type === "pct" ? (subtotal * c.value) / 100 : c.value) : 0;
    const total = Math.max(0, subtotal + fee - discount);

    return {
      cart,
      addItems: (productId, units) =>
        dispatch({
          type: "add",
          items: units.map((u) => ({
            uid: newUid(),
            id: productId,
            qty: Math.max(1, Math.floor(u.qty ?? 1)),
            addons: sanitizeAddons(u.addons),
            obs: u.obs.trim(),
            combo: u.combo === true,
          })),
        }),
      updateItem: (uid, patch) => dispatch({ type: "update", uid, patch }),
      setQty: (uid, qty) => dispatch({ type: "setQty", uid, qty }),
      remove: (uid) => dispatch({ type: "remove", uid }),
      clear: () => {
        dispatch({ type: "clear" });
        setNeighborhoodId(null);
      },
      count,
      unitPrice,
      subtotal,
      fee,
      feeReady,
      discount,
      total,
      neighborhoodId,
      setNeighborhoodId,
      coupon,
      applyCoupon: (code) => {
        const sub = cart.reduce((s, i) => s + unitPrice(i) * i.qty, 0);
        const valid = validateCoupon(code, sub);
        if (valid) {
          setCoupon(valid.code.toUpperCase());
          return true;
        }
        setCoupon(null);
        return false;
      },
      categoriesOpen,
      openCategories: () => setCategoriesOpen(true),
      closeCategories: () => setCategoriesOpen(false),
      productId,
      editingUid,
      openProduct: (id) => {
        setEditingUid(null);
        setProductId(id);
      },
      editItem: (uid) => {
        const item = cart.find((i) => i.uid === uid);
        if (!item) return;
        setCartOpen(false);
        nextFrame(() => {
          setEditingUid(uid);
          setProductId(item.id);
        });
      },
      closeProduct: () => {
        setProductId(null);
        setEditingUid(null);
      },
      cartOpen,
      openCart: () => setCartOpen(true),
      closeCart: () => setCartOpen(false),
      checkoutOpen,
      openCheckout: () => {
        // Transição segura carrinho → checkout (corrige bug mobile).
        // 1) trava contra clique duplo; 2) fecha o carrinho; 3) espera o
        // fechamento/render acontecer (duplo requestAnimationFrame, estável em
        // Safari/iPhone e Chrome Android); 4) só então abre o checkout — assim o
        // toque que fechou o carrinho não é lido como "clique fora" do checkout.
        if (openingCheckoutRef.current) return;
        openingCheckoutRef.current = true;
        setCartOpen(false);
        nextFrame(() => {
          setCheckoutOpen(true);
          openingCheckoutRef.current = false;
        });
      },
      closeCheckout: () => setCheckoutOpen(false),
      customer,
      saveCustomer: (data) => {
        setCustomer(data);
        try {
          localStorage.setItem("avilez_customer", JSON.stringify(data));
        } catch {
          /* ignore */
        }
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, coupon, neighborhoodId, categoriesOpen, productId, editingUid, cartOpen, checkoutOpen, customer]);

  return <ShopContext.Provider value={value}>{children}</ShopContext.Provider>;
}

export function useShop(): ShopValue {
  const ctx = useContext(ShopContext);
  if (!ctx) throw new Error("useShop precisa estar dentro de <ShopProvider>");
  return ctx;
}
