export type Direction = "morning" | "evening";
export type Phase = "waiting" | "in_progress" | "completed";
export type StopStatus = "pending" | "en_route" | "arrived" | "done" | "missed" | "skipped";

export interface StopView {
  position: number;
  kind: "student" | "final";
  status: StopStatus;
  mine: boolean;
}

/** Перегон: автобус отъехал от остановки `from` и едет к `to`. elapsed — секунд с момента отправления на момент ответа. */
export interface Leg {
  from: number;
  to: number;
  seconds: number;
  elapsed: number;
}

export interface TrackState {
  student: { name: string; grade: string };
  direction: Direction;
  phase: Phase;
  stops: StopView[];
  can_skip: boolean;
  can_unskip: boolean;
  staff_phone: string;
  vapid_public_key: string;
  leg: Leg | null;
  /** performance.now() на момент получения ответа — от него клиент досчитывает таймер */
  received: number;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = "Ошибка сети";
    try { msg = (await r.json()).detail ?? msg; } catch { /* ignore */ }
    throw new ApiError(r.status, msg);
  }
  const data = await r.json();
  if (data && typeof data === "object" && "stops" in data) data.received = performance.now();
  return data;
}

const post = (url: string, body?: unknown) =>
  call<TrackState>(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });

export const getState = (t: string) => call<TrackState>(`/api/track/${t}`);
export const setSkip = (t: string, skip: boolean) => post(`/api/track/${t}/${skip ? "skip" : "unskip"}`);
export const sendSubscription = (t: string, sub: PushSubscriptionJSON) => post(`/api/track/${t}/subscribe`, sub);

export interface ShopItem {
  id: number;
  slug: string;
  name: string;
  kind: string;
  kaspi_phone: string | null;
  payment_url: string | null;
}

export interface ProductItem {
  id: number;
  name: string;
  unit?: string;
  price_kzt: number;
  in_stock: boolean;
}

export interface CreateOrderPayload {
  shop_id: number;
  customer_token?: string | null;
  customer_phone: string;
  address: string;
  payment_note?: string | null;
  items: { product_id: number; qty: number }[];
}

export interface CreateOrderResponse {
  ok: boolean;
  order_id?: number;
  status?: string;
  payment_status?: string;
  total_kzt?: number;
  payment?: {
    shop_name: string;
    kaspi_phone: string | null;
    payment_url: string | null;
  };
  error?: string;
  id?: string;
}

const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");
const apiUrl = (path: string) => `${API_BASE}${path}`;

export const getShops = async (): Promise<{ shops: ShopItem[] }> => {
  const r = await fetch(apiUrl("/api/shops"));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

export const getShopProducts = async (
  shopId: number
): Promise<{ products: ProductItem[] }> => {
  const r = await fetch(apiUrl(`/api/shops/${shopId}/products`));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

export const createOrder = async (
  payload: CreateOrderPayload
): Promise<CreateOrderResponse> => {
  const r = await fetch(apiUrl("/api/orders"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

export interface OrderStatusResponse {
  ok: boolean;
  order_id: number;
  invoice: string;
  status: string;
  payment_status: string;
  total_kzt: number;
  address: string;
  payment_note?: string | null;
  customer_phone: string;
  shop_name: string;
  kaspi_phone?: string | null;
  payment_url?: string | null;
  error?: string;
}

export const getOrder = async (orderId: number): Promise<OrderStatusResponse> => {
  const r = await fetch(apiUrl(`/api/orders/${orderId}`));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
