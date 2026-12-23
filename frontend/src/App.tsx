import { OrderCheckout } from "./OrderCheckout";
import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, Component, ReactNode } from "react";
import { ApiError, getState, setSkip, type TrackState } from "./api";
import { headline } from "./headline";
import IsometricRouteTracker from "./IsometricRouteTracker";
import IPhoneMockup from "./IPhoneMockup";
import MapView from "./MapView";
import { ParentTrackLayout } from "./components/ParentTrackLayout";
import TransitTimer from "./TransitTimer";
import { handleGpsMessage } from "./gps";
import { enablePush, pushSupported, syncPush } from "./push";

function useTracker(token: string) {
  const [state, setState] = useState<TrackState | null>(null);
  const [error, setError] = useState<"notfound" | "network" | null>(null);
  const [live, setLive] = useState(false);
  const hasState = useRef(false);

  const load = useCallback(async () => {
    try {
      const s = await getState(token);
      hasState.current = true;
      setState(s);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setError("notfound");
      else if (!hasState.current) setError("network");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let ws: WebSocket | null = null, closed = false, retry = 0, ping = 0, timer = 0;
    const open = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws/${token}`);
      ws.onopen = () => {
        retry = 0; setLive(true); load();
        ping = window.setInterval(() => ws?.readyState === 1 && ws.send("ping"), 25000);
      };
      ws.onmessage = (e) => { if (e.data === "update") load(); else handleGpsMessage(e.data); };
      ws.onclose = () => {
        setLive(false); clearInterval(ping);
        if (!closed) timer = window.setTimeout(open, Math.min(10000, 800 * 2 ** retry++));
      };
    };
    load(); open();
    const vis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", vis);
    const poll = window.setInterval(load, 30000);           // страховка, если сокет молчит
    return () => {
      closed = true; ws?.close(); clearInterval(ping); clearTimeout(timer); clearInterval(poll);
      document.removeEventListener("visibilitychange", vis);
    };
  }, [token, load]);

  return { state, setState, error, live };
}

function Notify({ token, vapid }: { token: string; vapid: string }) {
  const [perm, setPerm] = useState<NotificationPermission | "none">(
    pushSupported() ? Notification.permission : "none");
  useEffect(() => { syncPush(token, vapid); }, [token, vapid]);

  if (perm === "none") return <p className="hint">Для уведомлений добавьте сайт на экран «Домой»</p>;
  if (perm === "granted") return <p className="hint on">🔔 Уведомления включены</p>;
  if (perm === "denied") return <p className="hint">Уведомления выключены в настройках браузера</p>;
  return (
    <button className="btn solid" disabled={!vapid}
            onClick={async () => setPerm(await enablePush(token, vapid).catch(() => Notification.permission))}>
      🔔 Включить уведомления
    </button>
  );
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Рейка прогресса для длинных маршрутов: один сегмент на остановку, метка «ваша». */
function RouteProgress({ state }: { state: TrackState }) {
  const { stops, phase, direction } = state;
  if (stops.length < 8) return null;
  const students = stops.filter((s) => s.kind === "student").length;
  const cur = stops.findIndex((s) => s.status === "en_route" || s.status === "arrived");
  const mine = stops.find((s) => s.mine);
  const left = phase === "completed" ? (direction === "morning" ? "Рейс завершён" : "Все дома")
    : phase === "waiting" ? `${students} остановок`
    : cur < 0 ? "" : stops[cur].kind === "final" ? "Финиш" : `Остановка ${pad2(cur + 1)} / ${students}`;
  return (
    <div className="rail" aria-label={left}>
      <div className="rail-top"><span>{left}</span>{mine && <span className="rail-me">Ваша · {pad2(mine.position + 1)}</span>}</div>
      <div className="rail-bar">
        {stops.map((s) => (
          <i key={s.position} className={`rl ${s.status}${s.mine ? " me" : ""}${s.kind === "final" ? " fin" : ""}`} />
        ))}
      </div>
    </div>
  );
}

function Parent({ token, framed }: { token: string; framed: boolean }) {
  const { state, setState, error, live } = useTracker(token);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [mapFullscreen, setMapFullscreen] = useState(false);
  const [toast, setToast] = useState("");
  const scRef = useRef<HTMLDivElement>(null);
  const [off, setOff] = useState<{ dir: "up" | "down"; top: number } | null>(null);

  // Вид экрана: «Карта» по умолчанию; выбор помнится. Нет тайлов/сети → временно «Схема», чтобы экран не был пустым.
  const [pref, setPref] = useState<"map" | "scheme">(() => {
    try { return localStorage.getItem("bus.view") === "scheme" ? "scheme" : "map"; } catch { return "map"; }
  });
  const [failed, setFailed] = useState(false);
  const view = failed ? "scheme" : pref;
  const pick = (v: "map" | "scheme") => {
    setPref(v); setFailed(false);
    try { localStorage.setItem("bus.view", v); } catch { /* приватный режим */ }
  };
  const onMapFail = useCallback(() => {
    setFailed(true); setToast("Карта недоступна — показана схема");
    window.setTimeout(() => setToast(""), 4000);
  }, []);

  // Высоты шапки и нижней панели нужны карте и кнопкам поверх неё (CSS-переменные --hdr, --barh)
  const appRef = useRef<HTMLDivElement>(null);
  const ready = !!state;
  useLayoutEffect(() => {
    const app = appRef.current;
    if (!app) return;
    const top = app.querySelector(".top") as HTMLElement | null, bar = app.querySelector(".bar") as HTMLElement | null;
    const set = () => {
      app.style.setProperty("--hdr", `${top?.offsetHeight ?? 0}px`);
      app.style.setProperty("--barh", `${bar?.offsetHeight ?? 0}px`);
    };
    set();
    const ro = new ResizeObserver(set);
    if (top) ro.observe(top);
    if (bar) ro.observe(bar);
    return () => ro.disconnect();
  }, [ready]);

  const say = (t: string) => { setToast(t); window.setTimeout(() => setToast(""), 3500); };
  const mineStatus = state?.stops.find((s) => s.mine)?.status;
  useEffect(() => { if (mineStatus === "arrived") navigator.vibrate?.([200, 100, 200]); }, [mineStatus]);
  useEffect(() => { if (confirm) { const t = window.setTimeout(() => setConfirm(false), 3500); return () => clearTimeout(t); } }, [confirm]);

  const h = useMemo(() => (state ? headline(state) : null), [state]);

  // Если плитка «ваш дом» ушла за экран — показываем кнопку-«телепорт» к ней
  const stopsLen = state?.stops.length;
  useEffect(() => {
    const sc = scRef.current;
    const el = sc?.querySelector(".st.mine");
    if (!sc || !el) { setOff(null); return; }
    const top = (sc.querySelector(".top") as HTMLElement | null)?.offsetHeight ?? 0;
    const bot = (sc.parentElement?.querySelector(".bar") as HTMLElement | null)?.offsetHeight ?? 0;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) return setOff(null);
      const up = !!e.rootBounds && e.boundingClientRect.top < e.rootBounds.top;
      setOff({ dir: up ? "up" : "down", top: top + 10 });
    }, { root: sc, rootMargin: `-${top}px 0px -${bot}px 0px`, threshold: 0.01 });
    io.observe(el);
    return () => io.disconnect();
  }, [stopsLen, view]);

  function goMine() {
    const sc = scRef.current, el = sc?.querySelector(".st.mine");
    if (!sc || !el) return;
    const top = (sc.querySelector(".top") as HTMLElement | null)?.offsetHeight ?? 0;
    const bot = (sc.parentElement?.querySelector(".bar") as HTMLElement | null)?.offsetHeight ?? 0;
    const rc = sc.getBoundingClientRect(), k = rc.width / sc.offsetWidth || 1, r = el.getBoundingClientRect();
    const mid = rc.top + top * k + (rc.height - (top + bot) * k) / 2;
    sc.scrollBy({ top: (r.top + r.height / 2 - mid) / k, behavior: "smooth" });
  }

  async function toggle(skip: boolean) {
    if (skip && !confirm) return setConfirm(true);
    setConfirm(false); setBusy(true);
    try { setState(await setSkip(token, skip)); }
    catch (e) { say(e instanceof ApiError ? e.message : "Нет связи. Попробуйте ещё раз"); }
    finally { setBusy(false); }
  }

  if (error === "notfound") return <Message title="Ссылка недействительна" text="Попросите в школе новую персональную ссылку." />;
  if (!state || !h) return <Message title={error ? "Нет связи" : "Загружаем маршрут"} text={error ? "Проверьте интернет — мы переподключимся сами." : ""} />;

  const nextStop =
    state.stops.find((s) => s.status === "en_route" || s.status === "arrived") ||
    state.stops.find((s) => s.status === "pending");
  const etaSec = (state as { eta_seconds?: number | null }).eta_seconds;
  const etaText = typeof etaSec === "number" && etaSec >= 0 ? `${Math.max(1, Math.round(etaSec / 60))} мин` : "—";
  const nextStopText = nextStop ? `Остановка ${pad2(nextStop.position + 1)}` : "Маршрут обновляется";
  const activeStage =
    view === "map" ? (
      <MapView state={state} onFail={onMapFail} />
    ) : (
      <main className="stage">
        <IsometricRouteTracker
          stops={state.stops}
          direction={state.direction}
          phase={state.phase}
          name={state.student.name.split(" ")[0]}
          leg={state.leg}
          received={state.received}
        />
      </main>
    );

  return (
    <div
      ref={appRef}
      className={`app${framed ? " framed" : ""}`}
      style={framed ? ({ "--sat": `${PHONE.top}px`, "--sab": `${PHONE.bottom}px` } as React.CSSProperties) : undefined}
    >
      {framed && <StatusBar />}
      <div className="scroll" ref={scRef}>
        <ParentTrackLayout
          kicker={state.direction === "morning" ? "Утро · в школу" : "Вечер · домой"}
          title={h.title}
          live={live}
          liveText={live ? "онлайн" : "переподключение"}
          etaText={etaText}
          nextStopText={nextStopText}
          isFullscreen={mapFullscreen}
          onToggleFullscreen={() => setMapFullscreen((v) => !v)}
          onSkipTrip={() => toggle(state.can_unskip ? !state.stops.some((s) => s.mine && s.status === "skipped") : true)}
          onCallEscort={
            state.staff_phone
              ? () => {
                  window.location.href = `tel:${state.staff_phone}`;
                }
              : undefined
          }
          mapNode={
            <>
              {activeStage}
              <div className="vsw" role="group" aria-label="Вид маршрута">
                <button className={view === "scheme" ? "on" : ""} aria-pressed={view === "scheme"} onClick={() => pick("scheme")}>
                  Схема
                </button>
                <button className={view === "map" ? "on" : ""} aria-pressed={view === "map"} onClick={() => pick("map")}>
                  Карта
                </button>
              </div>
              {off && state.phase !== "completed" && !state.stops.find((s) => s.mine && s.status === "skipped") && (
                <button
                  className="jump"
                  style={{ top: off.dir === "up" ? off.top : "auto", bottom: off.dir === "up" ? "auto" : undefined }}
                  onClick={goMine}
                >
                  {off.dir === "down" ? "↓" : "↑"} Ваш дом · {pad2((state.stops.find((s) => s.mine)?.position ?? 0) + 1)}
                </button>
              )}
            </>
          }
        >
          <RouteProgress state={state} />
          <TransitTimer state={state} />
          <Notify token={token} vapid={state.vapid_public_key} />
          <footer className={`bar${state.staff_phone ? "" : " one"}`}>
            {toast && <div className="toast">{toast}</div>}
            {state.can_unskip ? (
              <button className="btn" disabled={busy} onClick={() => toggle(false)}>
                Вернуть в рейс
              </button>
            ) : (
              <button
                className={`btn${confirm ? " danger" : " ghost"}`}
                disabled={busy || !state.can_skip}
                onClick={() => toggle(true)}
              >
                {confirm ? "Точно не едем? Нажмите ещё раз" : "Сегодня не едем"}
              </button>
            )}
            {state.staff_phone && (
              <a className="btn" href={`tel:${state.staff_phone}`}>
                📞 Позвонить сопровождающему
              </a>
            )}
          </footer>
        </ParentTrackLayout>
      </div>
    </div>
  );
}

function Message({ title, text }: { title: string; text: string }) {
  return <div className="msg"><h1>{title}</h1>{text && <p>{text}</p>}</div>;
}

/* ---------- Рамка iPhone для десктопа ---------- */
const PHONE = { w: 393 + 24, h: 852 + 24, top: 59, bottom: 34 }; // 15 Pro: экран + рамка 12px
const FRAME_QUERY = "(min-width: 700px) and (min-height: 560px) and (hover: hover) and (pointer: fine)";
const frameOff = new URLSearchParams(location.search).get("frame") === "0";

/** На телефоне — приложение на весь экран. На десктопе — внутри iPhone (отключить: ?frame=0). */
function useFramed() {
  const [v, setV] = useState(() => !frameOff && window.matchMedia(FRAME_QUERY).matches);
  useEffect(() => {
    const m = window.matchMedia(FRAME_QUERY);
    const f = () => setV(!frameOff && m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return v;
}

function Framed({ children }: { children: ReactNode }) {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const fit = () => {
      const reserve = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--frame-reserve")) || 0;
      setScale(Math.min(1, (innerHeight - 32 - reserve) / PHONE.h, (innerWidth - 24) / PHONE.w));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  return (
    <div className="desk">
      <div style={{ width: PHONE.w * scale, height: PHONE.h * scale, display: "flex" }}>
        <IPhoneMockup model="15-pro" color="titanium" scale={scale} safeArea={false} shadow="0 30px 80px rgba(0,0,0,.8), 0 0 0 1px rgba(255,255,255,.06)">
          {children}
        </IPhoneMockup>
      </div>
    </div>
  );
}

function StatusBar() {
  return (
    <div className="sbar" aria-hidden>
      <span>9:41</span>
      <svg width="68" height="14" viewBox="0 0 68 14" fill="#fff">
        <rect x="0" y="9" width="3" height="4" rx="1" /><rect x="5" y="6.5" width="3" height="6.5" rx="1" />
        <rect x="10" y="4" width="3" height="9" rx="1" /><rect x="15" y="1" width="3" height="12" rx="1" />
        <path d="M30 4.2a8 8 0 0 1 11 0l-1.3 1.4a6 6 0 0 0-8.4 0zM32.6 7a4.3 4.3 0 0 1 5.8 0L35.5 10z" />
        <rect x="46" y="1.5" width="19" height="11" rx="3.2" fill="none" stroke="#fff" strokeOpacity=".5" />
        <rect x="47.8" y="3.3" width="15.4" height="7.4" rx="1.8" /><rect x="66" y="5" width="1.5" height="4" rx=".7" fillOpacity=".5" />
      </svg>
    </div>
  );
}

type TabKey = "home" | "delivery" | "buses" | "orders";

const TOKEN_STORAGE_KEY = "superapp.bus_token";
const ORDERS_STORAGE_KEY = "superapp.recent_codes";

function readSavedToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}


const clearTokenStorage = () => {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {}
};

function saveToken(token: string) {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {}
}

function readRecentCodes(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ORDERS_STORAGE_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveRecentCode(code: string) {
  const clean = code.trim().toUpperCase();
  if (!clean) return;
  try {
    const next = [clean, ...readRecentCodes().filter((c) => c !== clean)].slice(0, 8);
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

export default function App() {
  const urlToken = /^\/t\/([^/]+)/.exec(location.pathname)?.[1] || "";
  const isOrderPage =
    location.pathname === "/order" ||
    new URLSearchParams(location.search).get("order") === "1";

  const framed = useFramed();
  const [busToken, setBusToken] = useState<string>(() => {
    if (urlToken) {
      saveToken(urlToken);
      return urlToken;
    }
    return readSavedToken();
  });
  const [tokenInput, setTokenInput] = useState<string>(busToken);
  const [codeQuery, setCodeQuery] = useState<string>("");
  const [recentCodes, setRecentCodes] = useState<string[]>(() => readRecentCodes());
  const [tab, setTab] = useState<TabKey>(() => {
    if (urlToken) return "buses";
    if (isOrderPage) return "delivery";
    return "home";
  });

  const activeToken = urlToken || busToken;

  const submitCodeLookup = (rawCode: string) => {
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) return;
    saveRecentCode(normalized);
    setRecentCodes(readRecentCodes());
    setCodeQuery(normalized);
    setTab("orders");
  };

  class TabErrorBoundary extends Component<
  { children: ReactNode; onReset: () => void },
  { error: Error | null; info: string }
> {
  constructor(props: { children: ReactNode; onReset: () => void }) {
    super(props);
    this.state = { error: null, info: "" };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: { componentStack?: string }) {
    console.error("[TabErrorBoundary]", error, info?.componentStack);
    this.setState({ info: info?.componentStack || "" });
  }
  render() {
    if (this.state.error) {
      return (
        <div className="superapp-panel">
          <h2>Ошибка экрана</h2>
          <p className="hint">{this.state.error.name}: {this.state.error.message}</p>
          {this.state.info && (
            <pre style={{ fontSize: 11, whiteSpace: "pre-wrap", opacity: 0.8 }}>
              {this.state.info.slice(0, 600)}
            </pre>
          )}
          <button
            type="button"
            className="btn solid"
            onClick={() => {
              this.setState({ error: null, info: "" });
              this.props.onReset();
            }}
          >
            На главную
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function OrdersTab() {
const [orderQuery, setOrderQuery] = useState<string>("Z-3260");
  const [orderLookup, setOrderLookup] = useState<any>(null);
  const [orderLoading, setOrderLoading] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  const lookupOrder = async (rawCode: string) => {
const clean = rawCode.trim().toUpperCase();
if (!clean) return;
setOrderQuery(clean);
setOrderLoading(true);
setOrderError(null);
try {
  const res = await fetch(`/api/orders/lookup/${encodeURIComponent(clean)}`);
  const data = await res.json();
  if (!res.ok || !data?.ok) {
    setOrderLookup(null);
    setOrderError("Заказ не найден");
    return;
  }
  setOrderLookup(data);
} catch {
  setOrderLookup(null);
  setOrderError("Ошибка сети при запросе заказа");
} finally {
  setOrderLoading(false);
}
  };


return (
<div className="superapp-panel">
  <h2>Заказы и коды Z-XXXX</h2>
  <form
    className="superapp-form"
    onSubmit={(e) => {
      e.preventDefault();
      void lookupOrder(orderQuery);
    }}
  >
    <input
      value={orderQuery}
      onChange={(e) => setOrderQuery(e.target.value)}
      placeholder="Введите код, например Z-3260"
    />
    <button className="btn solid" type="submit" disabled={orderLoading}>
      {orderLoading ? "ПОИСК..." : "НАЙТИ"}
    </button>
  </form>
  <div className="superapp-recents">
    {["Z-3260", "INV-30"].map((code) => (
      <button
        key={code}
        type="button"
        className="superapp-chip"
        onClick={() => void lookupOrder(code)}
      >
        {code}
      </button>
    ))}
  </div>
  {orderError && <div className="hint">{orderError}</div>}
  {orderLookup && (
    <div className="superapp-panel" style={{ marginTop: 12 }}>
      <div><strong>{orderLookup.public_code}</strong> · {orderLookup.invoice}</div>
      <div>Статус: <strong>{orderLookup.status}</strong> ({orderLookup.payment_status})</div>
      <div>Магазин: {orderLookup.shop_name || "—"}</div>
      <div>Сумма: <strong>{orderLookup.total_kzt} KZT</strong></div>
      <div>Адрес: {orderLookup.address || "—"}</div>
      {orderLookup.customer_phone && <div>Телефон: {orderLookup.customer_phone}</div>}
    </div>
  )}
</div>
    );
}

const content = (() => {
    if (tab === "delivery") {
      return <OrderCheckout customerToken={activeToken || undefined} />;
    }
    if (tab === "orders") {
      return <OrdersTab />;
    }

    if (tab === "buses") {
      if (activeToken) {
        return <Parent token={activeToken} framed={false} />;
      }
      return (
        <div className="superapp-panel">
          <h2>Школьная развозка</h2>
          <p>Введите токен или код маршрута из ссылки школы, чтобы открыть карту и таймер.</p>
          <form
            className="superapp-form"
            onSubmit={(e) => {
              e.preventDefault();
              const clean = tokenInput.trim();
              if (!clean) return;
              saveToken(clean);
              setBusToken(clean);
            }}
          >
            <input
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Например: abc123token"
            />
            <button type="submit" className="btn solid">Открыть карту</button>
          </form>
        </div>
      );
    }

  
    return (
      <div className="superapp-home">
        <header className="superapp-hero">
          <span className="superapp-badge">Районный суперапп</span>
          <h1>Всё для дома и садика</h1>
          <p>Доставка из минимаркета и овощной лавки + живой трекинг развозки.</p>
        </header>

        <div className="superapp-grid">
          <button type="button" className="superapp-tile accent" onClick={() => setTab("delivery")}>
            <strong>Доставка продуктов</strong>
            <span>Минимаркет и овощная лавка · код Z-XXXX</span>
          </button>
          <button type="button" className="superapp-tile" onClick={() => setTab("buses")}>
            <strong>Школьная развозка</strong>
            <span>{activeToken ? "Маршрут сохранён · открыть карту" : "Карта автобусов и остановки"}</span>
          </button>
        </div>

        <div className="superapp-card">
          <div>
            <strong>Быстрый статус заказа</strong>
            <div className="hint">Проверьте Z-XXXX или откройте историю</div>
          </div>
          <button type="button" className="btn" onClick={() => setTab("orders")}>
            Открыть
          </button>
        </div>
      </div>
    );
  })();

  const body = (
    <div className="superapp-shell">
      <main className="superapp-main"><TabErrorBoundary key={tab} onReset={() => setTab("home")}>{content}</TabErrorBoundary></main>
      <nav className="superapp-nav" aria-label="Навигация">
        <button type="button" className={tab === "home" ? "active" : ""} onClick={() => setTab("home")}>
          Главная
        </button>
        <button type="button" className={tab === "delivery" ? "active" : ""} onClick={() => setTab("delivery")}>
          Доставка
        </button>
        <button type="button" className={tab === "buses" ? "active" : ""} onClick={() => setTab("buses")}>
          Автобусы
        </button>
        <button type="button" className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}>
          Заказы
        </button>
      </nav>
    </div>
  );

  return framed ? <Framed>{body}</Framed> : body;
}
