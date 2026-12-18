import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { AttributionControl, MapContainer, Marker, Polygon, Polyline, TileLayer, useMap, useMapEvents } from "react-leaflet";
import type { TrackState } from "./api";
import { GPS_FRESH_MS, gpsFeed } from "./gps";
import { bearingBetween, buildMapStops, busFallback, createRoute, inArea, metersBetween, type BusCtx, type MapStop } from "./mapModel";
import * as C from "./routeConfig";
import "./map.css";

type LL = [number, number];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as Record<string, string>)[c]);
const CHECK = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SCHOOL = '<svg viewBox="0 0 24 24"><path d="M3 10l9-6 9 6v1H3zM5 12h3v7H5zm5.5 0h3v7h-3zM16 12h3v7h-3zM3 20h18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const BUS = '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="15" rx="3.5" fill="none" stroke="#000" stroke-width="2"/><path d="M4 11h16" stroke="#000" stroke-width="2"/><circle cx="8.5" cy="21" r="1.7" fill="#000"/><circle cx="15.5" cy="21" r="1.7" fill="#000"/></svg>';
const DRAFT_KEY = "bus.routeBuilder";
interface Draft { school: LL | null; stops: LL[] }

/* ---------- иконки (кэшируем, чтобы Leaflet не пересоздавал маркеры) ---------- */
const cache = new Map<string, L.DivIcon>();
function stopIcon(s: MapStop, child: string, tier: number): L.DivIcon {
  const key = `${tier}|${s.status}|${s.isUserStop ? child : ""}|${s.kind}|${s.order}|${s.title}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let size = [18, 22, 26][tier], html = `<div class="mk t${tier} ${s.status}">${s.status === "done" ? CHECK : s.order}</div>`;
  if (s.kind === "final") {
    size = [34, 40, 44][tier];
    html = `<div class="mk t${tier} fin ${s.status}">${SCHOOL}<b class="pl">${esc(s.title.toUpperCase())}</b></div>`;
  } else if (s.isUserStop) {
    size = [28, 32, 36][tier];
    html = `<div class="mk t${tier} me ${s.status}"><span>${s.order}</span><b class="pl">ВАШ ДОМ · ${esc(child.toUpperCase())}</b></div>`;
  }
  const ic = L.divIcon({ className: "stop-ic", html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
  cache.set(key, ic);
  return ic;
}
/** Иконки режима расстановки: 0 — «01 — ШКОЛА», дальше 02, 03, … */
function builderIcon(index: number, tier: number): L.DivIcon {
  const key = `b|${index}|${tier}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const num = String(index + 1).padStart(2, "0");
  const size = index === 0 ? [34, 40, 44][tier] : [20, 24, 28][tier];
  const html = index === 0
    ? `<div class="mk t${tier} fin">${SCHOOL}<b class="pl">${num} — ШКОЛА</b></div>`
    : `<div class="mk t${tier} bld">${num}</div>`;
  const ic = L.divIcon({ className: "stop-ic", html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
  cache.set(key, ic);
  return ic;
}
const landmarkIcon = L.divIcon({ className: "lm-ic", html: '<div class="lm"><i></i>Школа №40</div>', iconSize: [90, 14], iconAnchor: [5, 7] });

/* ---------- автобус: плавное движение, поворот, бейдж ---------- */
interface Live { ctx: BusCtx; follow: boolean; hide: boolean; onD: (d: number) => void }

function BusLayer({ live }: { live: React.MutableRefObject<Live> }) {
  const map = useMap();
  useEffect(() => {
    const icon = L.divIcon({
      className: "bus-ic", iconSize: [46, 46], iconAnchor: [23, 23],
      html: `<div class="bus-in"><div class="bus-dir"><svg viewBox="0 0 46 46"><path d="M23 -2 L30 9 L16 9 Z" fill="#ff7a00"/></svg></div><div class="bus-body">${BUS}</div><div class="bus-badge"></div></div>`,
    });
    const c0 = map.getCenter();
    const mk = L.marker(c0, { icon, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
    const root = mk.getElement() as HTMLElement;
    const dirEl = root.querySelector(".bus-dir") as HTMLElement;
    const badge = root.querySelector(".bus-badge") as HTMLElement;

    let disp = { lat: c0.lat, lng: c0.lng }, first = true, heading = 0, txt = "", visible = true;   // true — чтобы первый кадр скрыл автобус, пока остановок нет
    let hs = disp, last = performance.now(), tCheck = 0, tHead = 0, raf = 0;

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const L_ = live.current, dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const ready = !L_.hide && L_.ctx.route.len > 0 && L_.ctx.stops.length > 0;   // нет остановок или идёт расстановка — автобуса нет
      if (ready !== visible) { visible = ready; root.style.display = ready ? "" : "none"; first = true; }
      if (!ready) return;

      const fb = busFallback(L_.ctx, now);
      const g = gpsFeed.latest();
      const fresh = !!g && now - g.ts < GPS_FRESH_MS;   // свежий GPS приоритетнее, иначе — таймер State Machine
      const tgt = fresh ? { lat: g!.lat, lng: g!.lng } : { lat: fb.lat, lng: fb.lng };
      if (first) { disp = tgt; hs = tgt; first = false; }
      const k = 1 - Math.exp(-dt * (fresh ? 4 : 9));
      disp = { lat: disp.lat + (tgt.lat - disp.lat) * k, lng: disp.lng + (tgt.lng - disp.lng) * k };
      mk.setLatLng([disp.lat, disp.lng]);

      if (now - tHead > 300) {                          // направление
        tHead = now;
        let want = heading;
        if (fresh) { if (metersBetween(hs, disp) > 1.5) { want = bearingBetween(hs, disp); hs = disp; } }
        else want = fb.bearing;
        const diff = ((want - heading + 540) % 360) - 180;
        heading = (heading + diff * 0.6 + 360) % 360;
        dirEl.style.transform = `rotate(${heading}deg)`;
      }
      if (fb.label !== txt) { txt = fb.label; badge.textContent = txt; badge.style.display = txt ? "" : "none"; }

      if (now - tCheck > 700) {                         // прогресс по линии + автоследование
        tCheck = now;
        L_.onD(L_.ctx.route.project([disp.lat, disp.lng]));
        if (L_.follow && !map.getBounds().pad(-0.3).contains([disp.lat, disp.lng])) {
          map.panTo([disp.lat, disp.lng], { animate: true, duration: 0.9, easeLinearity: 0.4 });
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); mk.remove(); };
  }, [map, live]);
  return null;
}

/* ---------- камера: fitBounds, пауза автоследования, клики ---------- */
type Fit = (kind: "init" | "leg", animate: boolean) => void;

function Controller(p: { stops: MapStop[]; ctx: React.MutableRefObject<BusCtx>; follow: boolean; fit: React.MutableRefObject<Fit | undefined>;
  placing: boolean; onPlace: (ll: L.LatLng) => void; onUserMove: () => void; onDebug: (ll: L.LatLng) => void; onZoom: (z: number) => void }) {
  const map = useMap();
  useMapEvents({
    dragstart: p.onUserMove,
    zoomend: () => p.onZoom(map.getZoom()),
    click: (e) => { if (p.placing) p.onPlace(e.latlng); else if (C.DEBUG_COORDS) p.onDebug(e.latlng); },
  });
  const stopsRef = useRef(p.stops); stopsRef.current = p.stops;
  const cur = p.stops.findIndex((s) => s.status === "transit" || s.status === "arrived");

  useEffect(() => {
    p.fit.current = (kind, animate) => {
      const st = stopsRef.current, ctx = p.ctx.current;
      const area = L.latLngBounds(C.SERVICE_AREA_POLYGON);
      if (!st.length || ctx.route.len === 0) { map.fitBounds(area, { padding: [40, 40], animate }); return; }   // остановок нет — показываем участок целиком
      const b = busFallback(ctx, performance.now());
      const pts: LL[] = [[b.lat, b.lng]];
      const mine = st.find((s) => s.isUserStop), fin = st[st.length - 1];
      const target = st.find((s) => s.status === "transit" || s.status === "arrived");
      if (kind === "init") { if (mine) pts.push([mine.lat, mine.lng]); if (fin) pts.push([fin.lat, fin.lng]); }
      else if (target) pts.push([target.lat, target.lng]);
      map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 17, animate });
    };
    p.fit.current("init", false);                       // при открытии: отступ 40px, чтобы крайняя метка не липла к краю
    p.onZoom(map.getZoom());
  }, [map]); // eslint-disable-line react-hooks/exhaustive-deps

  const seen = useRef(true);
  useEffect(() => {                                     // автобус перешёл к новой цели — камера следует
    if (seen.current) { seen.current = false; return; }
    if (p.follow) p.fit.current?.("leg", true);
  }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/* ---------- экран карты ---------- */
/** Аккуратное сообщение вместо карты: нет токена Mapbox или стиль не загрузился. */
function MapNotice({ kind, onScheme, onRetry }: { kind: "token" | "tiles"; onScheme: () => void; onRetry: () => void }) {
  return (
    <div className="mnote" role="alert">
      <div className="mn-ic">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 4L3 6.5v13L9 17m0-13v13m0-13l6 2.5m-6 10.5l6 2.5m0-13v13m0-13l6-2.5v13L15 20" />
        </svg>
      </div>
      <b>{kind === "token" ? "Нужен токен Mapbox" : "Карта Mapbox не загрузилась"}</b>
      <p>{kind === "token"
        ? "Добавьте VITE_MAPBOX_TOKEN в файл .env и пересоберите сайт (npm run build)."
        : "Проверьте токен и доступ к api.mapbox.com. Пока можно смотреть маршрут на схеме."}</p>
      <div className="mn-btns">
        <button onClick={onScheme}>Показать схему</button>
        {kind === "tiles" && <button className="pc" onClick={onRetry}>Повторить</button>}
      </div>
    </div>
  );
}

export default function MapView({ state, onFail }: { state: TrackState; onFail: () => void }) {
  const n = state.stops.length;
  const child = state.student.name.split(" ")[0];
  const [map, setMap] = useState<L.Map | null>(null);
  const [follow, setFollow] = useState(true);
  const [splitD, setSplitD] = useState(0);
  const [toast, setToast] = useState("");
  const [zoom, setZoom] = useState(15);
  const [placing, setPlacing] = useState(false);
  const [bump, setBump] = useState(0);
  const [mapError, setMapError] = useState<null | "tiles">(null);
  const [retry, setRetry] = useState(0);
  const tier = zoom < 15.5 ? 0 : zoom < 16.5 ? 1 : 2;
  const wrap = useRef<HTMLDivElement>(null);
  const fit = useRef<Fit>();

  // Точки: черновик режима расстановки (localStorage) либо SCHOOL_COORD + STOP_COORDS из конфига
  const [draft, setDraft] = useState<Draft | null>(() => {
    if (!C.ROUTE_BUILDER_MODE) return null;
    try { const v = localStorage.getItem(DRAFT_KEY); return v ? (JSON.parse(v) as Draft) : null; } catch { return null; }
  });
  const base: Draft = draft ?? { school: (C.SCHOOL_COORD as LL | null), stops: C.STOP_COORDS as LL[] };
  const saveDraft = (next: Draft) => {
    setDraft(next);
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(next)); } catch { /* приватный режим */ }
  };
  const builderPts: LL[] = [...(base.school ? [base.school] : []), ...base.stops];   // в порядке расстановки: 01 — школа, 02, 03…
  // для карты школа — последняя остановка; учитываем её, только когда расставлены все остановки до неё
  const coords: LL[] = useMemo(
    () => (base.school && base.stops.length === n - 1 ? [...base.stops, base.school] : base.stops),
    [base.school, base.stops, n]);

  const hasLine = C.ROUTE_COORDS.length >= 2 || coords.length >= 2;       // линию рисуем только по настоящей трассе, без выдуманных путей
  const route = useMemo(() => createRoute(hasLine ? (C.ROUTE_COORDS as LL[]) : coords), [hasLine, coords]);
  const stops = useMemo(() => buildMapStops(state, coords, route), [state, coords, route]);

  const ctx = useRef<BusCtx>({ stops, leg: state.leg, received: state.received, phase: state.phase, route });
  ctx.current = { stops, leg: state.leg, received: state.received, phase: state.phase, route };
  const live = useRef<Live>({ ctx: ctx.current, follow, hide: false, onD: () => undefined });
  live.current = { ctx: ctx.current, follow, hide: placing, onD: (d) => setSplitD((o) => (Math.abs(o - d) > 1 ? d : o)) };

  // нет тайлов / нет сети → родитель переключит экран на «Схему»
  const loaded = useRef(0), errors = useRef(0);
  useEffect(() => {
    if (!navigator.onLine) onFail();
    window.addEventListener("offline", onFail);
    return () => window.removeEventListener("offline", onFail);
  }, [onFail]);

  useEffect(() => {                                     // фильтр тайлов (тёмная тема) из routeConfig
    const pane = map?.getPane("tilePane");
    if (pane) pane.style.filter = C.TILE_FILTER;
  }, [map]);

  useEffect(() => {                                     // размер карты меняется вместе с шапкой
    if (!map || !wrap.current) return;
    const ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [map]);

  const showToast = (t: string) => { setToast(t); window.setTimeout(() => setToast(""), 3500); };
  const onDebug = (ll: L.LatLng) => {
    const t = `[${ll.lat.toFixed(6)}, ${ll.lng.toFixed(6)}]`;
    console.log(t);
    showToast(t);
  };

  /* ---------- режим расстановки: 01 — ШКОЛА, затем 02, 03, … ---------- */
  const place = (ll: L.LatLng) => {
    if (builderPts.length >= n) return showToast("Все точки уже расставлены");
    if (!inArea(ll.lat, ll.lng)) return showToast("Точка вне участка");
    const p: LL = [ll.lat, ll.lng];
    saveDraft(base.school ? { ...base, stops: [...base.stops, p] } : { school: p, stops: base.stops });
  };
  const move = (i: number, ll: L.LatLng) => {
    if (!inArea(ll.lat, ll.lng)) { showToast("Точка вне участка"); setBump((b) => b + 1); return; }
    const p: LL = [ll.lat, ll.lng];
    saveDraft(i === 0 && base.school ? { ...base, school: p } : { ...base, stops: base.stops.map((c, k) => (k === i - 1 ? p : c)) });
  };
  const undo = () => saveDraft(base.stops.length ? { ...base, stops: base.stops.slice(0, -1) } : { school: null, stops: [] });
  const copy = () => {
    const f = (c: LL) => `[${c[0].toFixed(6)}, ${c[1].toFixed(6)}]`;
    const text = `export const SCHOOL_COORD: LatLngTuple | null = ${base.school ? f(base.school) : "null"}; // 01 — ШКОЛА\n`
      + `export const STOP_COORDS: LatLngTuple[] = [ // 02, 03, …\n${base.stops.map((c) => `  ${f(c)},`).join("\n")}\n];`;
    console.log(text);
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => showToast("Координаты скопированы"), () => showToast("Не вышло скопировать — текст в консоли"));
    else showToast("Буфер недоступен — текст в консоли");
  };

  const cur = stops.find((s) => s.status === "transit" || s.status === "arrived");
  const from = state.leg ? stops[state.leg.from]?.d ?? 0 : 0;
  const rest = useMemo(() => (hasLine ? route.slice(splitD, route.len) : []), [hasLine, route, splitD]);
  const done = useMemo(() => (hasLine ? route.slice(0, splitD) : []), [hasLine, route, splitD]);
  const legLine = useMemo(() => (hasLine && state.leg && cur ? route.slice(from, cur.d) : []), [hasLine, route, state.leg, cur, from]);

  const [b0, b1] = C.ROUTE_BOUNDS, ext = 0.3;
  const outside: LL[] = [[b0[0] - ext, b0[1] - ext], [b0[0] - ext, b1[1] + ext], [b1[0] + ext, b1[1] + ext], [b1[0] + ext, b0[1] - ext]];
  const center: LL = [(b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2];

  if (C.NEEDS_TOKEN || mapError) {
    return (
      <div className="mapwrap" ref={wrap}>
        <MapNotice kind={C.NEEDS_TOKEN ? "token" : "tiles"} onScheme={onFail}
          onRetry={() => { loaded.current = 0; errors.current = 0; setMapError(null); setRetry((r) => r + 1); }} />
      </div>
    );
  }

  return (
    <div className={`mapwrap${placing ? " placing" : ""}`} ref={wrap}>
      <MapContainer ref={setMap} center={center} zoom={15} minZoom={C.MIN_ZOOM} maxZoom={C.MAX_ZOOM}
        maxBounds={C.ROUTE_BOUNDS} maxBoundsViscosity={1.0} zoomControl={false} attributionControl={false}
        zoomSnap={0.5} style={{ height: "100%", width: "100%" }}>
        <TileLayer key={retry} url={C.TILE_URL} subdomains={C.TILE_SUBDOMAINS} tileSize={C.TILE.tileSize} zoomOffset={C.TILE.zoomOffset}
          maxZoom={19} attribution={C.TILE_ATTRIBUTION}
          eventHandlers={{
            tileload: () => { loaded.current++; },
            tileerror: () => {
              errors.current++;
              if (loaded.current === 0 && errors.current >= 4) { if (C.TILE_PROVIDER === "mapbox") setMapError("tiles"); else onFail(); }
            },
          }} />
        <AttributionControl position="topright" prefix={false} />

        {/* участок — «подсвеченный остров»: снаружи плотная чёрная маска, граница едва заметна */}
        <Polygon positions={[outside, C.SERVICE_AREA_POLYGON as LL[]]} interactive={false} pathOptions={{ stroke: false, fillColor: "#000000", fillOpacity: 0.35 }} />
        <Polygon positions={C.SERVICE_AREA_POLYGON as LL[]} interactive={false} pathOptions={{ color: "#FF6A00", weight: 1, opacity: 0.25, fill: false }} />

        {hasLine && <>
          <Polyline positions={rest} interactive={false} pathOptions={{ color: "#FF7A00", weight: 5, opacity: 1, lineCap: "round", lineJoin: "round" }} />
          <Polyline positions={done} interactive={false} pathOptions={{ color: "#FF7A00", weight: 4, opacity: 0.28, lineCap: "round", lineJoin: "round" }} />
          <Polyline positions={legLine} interactive={false} pathOptions={{ color: "#fff", weight: 2, opacity: 0.9, dashArray: "2 10", className: "rt-flow" }} />
        </>}

        {C.SCHOOL_40 && <Marker position={C.SCHOOL_40} icon={landmarkIcon} interactive={false} keyboard={false} />}
        {placing
          ? builderPts.map((p, i) => (
              <Marker key={`b${i}-${bump}`} position={p} icon={builderIcon(i, tier)} keyboard={false} interactive draggable
                eventHandlers={{ dragend: (e) => move(i, (e.target as L.Marker).getLatLng()) }} zIndexOffset={i === 0 ? 400 : 0} />
            ))
          : stops.map((s) => (
              <Marker key={s.id} position={[s.lat, s.lng]} icon={stopIcon(s, child, tier)} interactive={false} keyboard={false}
                zIndexOffset={s.isUserStop ? 500 : s.kind === "final" ? 400 : s.status === "arrived" ? 300 : 0} />
            ))}

        <BusLayer live={live} />
        <Controller stops={stops} ctx={ctx} follow={follow} fit={fit} placing={placing} onPlace={place}
          onUserMove={() => setFollow(false)} onDebug={onDebug} onZoom={setZoom} />
      </MapContainer>

      {placing && (
        <div className="pbar">
          <div className="pt">
            <b>{builderPts.length >= n ? "Все точки расставлены" : builderPts.length === 0 ? "Точка 01 — ШКОЛА" : `Остановка ${String(builderPts.length + 1).padStart(2, "0")} из ${n}`}</b>
            <span>{builderPts.length >= n ? "Нажмите «Копировать» и вставьте в routeConfig.ts"
              : builderPts.length === 0 ? "Тапните по карте там, где школа (финиш)." : "Тапните по карте. Точки можно перетаскивать."}</span>
          </div>
          <div className="pb">
            <button disabled={!builderPts.length} onClick={undo}>Отменить</button>
            <button disabled={!builderPts.length} onClick={() => saveDraft({ school: null, stops: [] })}>Сбросить</button>
            <button className="pc" disabled={!builderPts.length} onClick={copy}>Копировать</button>
          </div>
        </div>
      )}

      <div className="mctl">
        <button className="mb" aria-label="Приблизить" onClick={() => map?.zoomIn()}>+</button>
        <button className="mb" aria-label="Отдалить" onClick={() => map?.zoomOut()}>−</button>
        <button className={`mb${follow ? " on" : ""}`} aria-label="Вернуться к автобусу" aria-pressed={follow}
          onClick={() => { setFollow(true); fit.current?.("leg", true); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="12" cy="12" r="6" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /><circle cx="12" cy="12" r="1.5" fill="currentColor" />
          </svg>
        </button>
        {C.ROUTE_BUILDER_MODE && (
          <button className={`mb${placing ? " on" : ""}`} aria-label="Расставить остановки" aria-pressed={placing}
            onClick={() => { setPlacing((v) => !v); setFollow(false); }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0113 0c0 5.4-6.5 11-6.5 11z" /><circle cx="12" cy="10" r="2.3" />
            </svg>
          </button>
        )}
      </div>
      {toast && <div className={`mtoast${placing ? " low" : ""}`} role="status">{toast}</div>}
    </div>
  );
}
