import { supabase, isSupabaseConfigured } from "./supabase";

type Unsub = () => void;
const noop: Unsub = () => {};

function uniqueChannelName(prefix: string): string {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return `${prefix}:${id}`;
}

export function subscribeOrderTracking(
  publicToken: string,
  onChange: () => void
): Unsub {
  if (!isSupabaseConfigured || !supabase || !publicToken) {
    return noop;
  }

  const client = supabase;

  const channel = client
    .channel(`order:${publicToken}`)
    .on("broadcast", { event: "status" }, () => {
      onChange();
    })
    .subscribe();

  return () => {
    try {
      client.removeChannel(channel);
    } catch {
      // ignore
    }
  };
}

/** Evento de pedido vindo do Realtime (já com a linha nova/antiga). */
export interface AdminOrderEvent {
  table: "orders" | "order_status_history";
  type: "INSERT" | "UPDATE" | "DELETE";
  /** linha nova (INSERT/UPDATE) */
  row: Record<string, any> | null;
  /** linha antiga (DELETE traz ao menos o id) */
  old: Record<string, any> | null;
}

type OrderEventListener = (ev: AdminOrderEvent) => void;
const orderListeners = new Set<OrderEventListener>();
let orderChannel: ReturnType<NonNullable<typeof supabase>["channel"]> | null = null;

/**
 * UM canal Realtime de pedidos para o painel inteiro (contagem de referência).
 * Antes, cada tela/hook que usava pedidos abria o próprio canal — com o sino,
 * a Dashboard e a aba Pedidos montados, eram 3+ canais e cada evento disparava
 * 3+ recargas completas do histórico. Agora: um canal, eventos com a linha.
 */
export function subscribeAdminOrderEvents(listener: OrderEventListener): Unsub {
  if (!isSupabaseConfigured || !supabase) {
    return noop;
  }
  const client = supabase;
  orderListeners.add(listener);
  if (!orderChannel) {
    const emit = (table: AdminOrderEvent["table"]) => (payload: any) => {
      const ev: AdminOrderEvent = {
        table,
        type: payload.eventType,
        row: payload.new && Object.keys(payload.new).length ? payload.new : null,
        old: payload.old && Object.keys(payload.old).length ? payload.old : null,
      };
      orderListeners.forEach((l) => {
        try {
          l(ev);
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn("[AVILEZ][realtime]", e);
        }
      });
    };
    orderChannel = client
      .channel(uniqueChannelName("admin-orders"))
      .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, emit("orders"))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "order_status_history" }, emit("order_status_history"))
      .subscribe();
  }
  return () => {
    orderListeners.delete(listener);
    if (orderListeners.size === 0 && orderChannel) {
      try {
        client.removeChannel(orderChannel);
      } catch {
        // ignore
      }
      orderChannel = null;
    }
  };
}

/** Compat: avisa "algo mudou" (sem detalhes) usando o MESMO canal único. */
export function subscribeAdminOrders(onChange: () => void): Unsub {
  return subscribeAdminOrderEvents(() => onChange());
}

export function subscribeStoreStatus(onChange: () => void): Unsub {
  if (!isSupabaseConfigured || !supabase) {
    return noop;
  }

  const client = supabase;

  const channel = client
    .channel(uniqueChannelName("store-status"))
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "app_settings",
      },
      () => onChange()
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        onChange();
      }
    });

  return () => {
    try {
      client.removeChannel(channel);
    } catch {
      // ignore
    }
  };
}

export function subscribeCatalog(onChange: () => void): Unsub {
  if (!isSupabaseConfigured || !supabase) {
    return noop;
  }

  const client = supabase;

  const channel = client
    .channel(uniqueChannelName("catalog"))
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "categories",
      },
      () => onChange()
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "products",
      },
      () => onChange()
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "addon_groups",
      },
      () => onChange()
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "addons",
      },
      () => onChange()
    )
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "product_addon_groups",
      },
      () => onChange()
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        onChange();
      }
    });

  return () => {
    try {
      client.removeChannel(channel);
    } catch {
      // ignore
    }
  };
}

export function subscribeZones(onChange: () => void): Unsub {
  if (!isSupabaseConfigured || !supabase) {
    return noop;
  }

  const client = supabase;

  const channel = client
    .channel(uniqueChannelName("zones"))
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "delivery_zones",
      },
      () => onChange()
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") {
        onChange();
      }
    });

  return () => {
    try {
      client.removeChannel(channel);
    } catch {
      // ignore
    }
  };
}