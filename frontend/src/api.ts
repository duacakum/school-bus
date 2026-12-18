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
