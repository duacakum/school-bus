import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, getState, setSkip, type TrackState } from "./api";
import { headline } from "./headline";
import IsometricRouteTracker from "./IsometricRouteTracker";
import IPhoneMockup from "./IPhoneMockup";
import MapView from "./MapView";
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

  return (
    <div ref={appRef} className={`app${framed ? " framed" : ""}${view === "map" ? " mapmode" : ""}`}
         style={framed ? ({ "--sat": `${PHONE.top}px`, "--sab": `${PHONE.bottom}px` } as React.CSSProperties) : undefined}>
      {framed && <StatusBar />}
      <div className="scroll" ref={scRef}>
        <header className="top">
          <div className="brand">
            <span>{state.direction === "morning" ? "Утро · в школу" : "Вечер · домой"}</span>
            <span className={`live${live ? " on" : ""}`}><i />{live ? "онлайн" : "переподключение"}</span>
          </div>
          <h1 key={h.title} className={`tone-${h.tone}`}>{h.title}</h1>
          <p className="sub" key={h.sub}>{h.sub}</p>
          <RouteProgress state={state} />
          <TransitTimer state={state} />
          <Notify token={token} vapid={state.vapid_public_key} />
        </header>

        {view === "scheme" && (
          <main className="stage">
            <IsometricRouteTracker stops={state.stops} direction={state.direction}
                                   phase={state.phase} name={state.student.name.split(" ")[0]}
                                   leg={state.leg} received={state.received} />
          </main>
        )}
      </div>

      {view === "map" && <MapView state={state} onFail={onMapFail} />}

      <div className="vsw" role="group" aria-label="Вид маршрута">
        <button className={view === "scheme" ? "on" : ""} aria-pressed={view === "scheme"} onClick={() => pick("scheme")}>Схема</button>
        <button className={view === "map" ? "on" : ""} aria-pressed={view === "map"} onClick={() => pick("map")}>Карта</button>
      </div>

      {off && state.phase !== "completed" && !state.stops.find((s) => s.mine && s.status === "skipped") && (
        <button className="jump" style={off.dir === "up" ? { top: off.top, bottom: "auto" } : undefined} onClick={goMine}>
          {off.dir === "down" ? "↓" : "↑"} Ваш дом · {pad2((state.stops.find((s) => s.mine)?.position ?? 0) + 1)}
        </button>
      )}

      <footer className={`bar${state.staff_phone ? "" : " one"}`}>
        {toast && <div className="toast">{toast}</div>}
        {state.can_unskip
          ? <button className="btn" disabled={busy} onClick={() => toggle(false)}>Вернуть в рейс</button>
          : <button className={`btn${confirm ? " danger" : " ghost"}`} disabled={busy || !state.can_skip} onClick={() => toggle(true)}>
              {confirm ? "Точно не едем? Нажмите ещё раз" : "Сегодня не едем"}
            </button>}
        {state.staff_phone && <a className="btn" href={`tel:${state.staff_phone}`}>📞 Позвонить сопровождающему</a>}
      </footer>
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

function Framed({ children }: { children: React.ReactNode }) {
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

export default function App() {
  const token = /^\/t\/([^/]+)/.exec(location.pathname)?.[1];
  const framed = useFramed();
  const body = token ? <Parent token={token} framed={framed} />
    : <Message title="Школьная развозка" text="Откройте персональную ссылку, которую прислала школа." />;
  return framed ? <Framed>{body}</Framed> : body;
}
