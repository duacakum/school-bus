import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { AttributionControl, MapContainer, Marker, Polyline, TileLayer, useMap, useMapEvents } from "react-leaflet";
import type { TrackState } from "./api";
import { GPS_FRESH_MS, gpsFeed } from "./gps";
import { bearingBetween, buildMapStops, busFallback, metersBetween, pointAt, project, ROUTE_LEN, slice, type BusCtx, type MapStop } from "./mapModel";
import * as C from "./routeConfig";
import "./map.css";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as Record<string, string>)[c]);
const CHECK = '<svg viewBox="0 0 24 24" width="14" height="14"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SCHOOL = '<svg viewBox="0 0 24 24"><path d="M3 10l9-6 9 6v1H3zM5 12h3v7H5zm5.5 0h3v7h-3zM16 12h3v7h-3zM3 20h18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
const BUS = '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="15" rx="3.5" fill="none" stroke="#000" stroke-width="2"/><path d="M4 11h16" stroke="#000" stroke-width="2"/><circle cx="8.5" cy="21" r="1.7" fill="#000"/><circle cx="15.5" cy="21" r="1.7" fill="#000"/></svg>';

/* ---------- иконки (кэшируем, чтобы Leaflet не пересоздавал маркеры) ---------- */
const cache = new Map<string, L.DivIcon>();
function stopIcon(s: MapStop, child: string, tier: number): L.DivIcon {
  const key = `${tier}|${s.status}|${s.isUserStop ? child : ""}|${s.kind}|${s.order}|${s.title}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // чем мельче масштаб, тем компактнее маркеры, чтобы соседние остановки не слипались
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
const landmarkIcon = L.divIcon({ className: "lm-ic", html: '<div class="lm"><i></i>Школа №40</div>', iconSize: [90, 14], iconAnchor: [5, 7] });

/* ---------- автобус: плавное движение, поворот, бейдж ---------- */
interface Live { ctx: BusCtx; follow: boolean; onD: (d: number) => void }

function BusLayer({ live }: { live: React.MutableRefObject<Live> }) {
  const map = useMap();
  useEffect(() => {
    const start = pointAt(0);
    const icon = L.divIcon({
      className: "bus-ic", iconSize: [46, 46], iconAnchor: [23, 23],
      html: `<div class="bus-in"><div class="bus-dir"><svg viewBox="0 0 46 46"><path d="M23 -2 L30 9 L16 9 Z" fill="#ff7a00"/></svg></div><div class="bus-body">${BUS}</div><div class="bus-badge"></div></div>`,
    });
    const mk = L.marker([start.lat, start.lng], { icon, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(map);
    const root = mk.getElement() as HTMLElement;
    const dirEl = root.querySelector(".bus-dir") as HTMLElement;
    const badge = root.querySelector(".bus-badge") as HTMLElement;

    let disp = { lat: start.lat, lng: start.lng }, first = true, heading = 0, txt = "";
    let hs = { lat: start.lat, lng: start.lng }, last = performance.now(), tCheck = 0, tHead = 0, raf = 0;

    const tick = (now: number) => {
      const L_ = live.current, dt = Math.min(0.05, (now - last) / 1000);
      last = now;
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
        L_.onD(project([disp.lat, disp.lng]));
        if (L_.follow && !map.getBounds().pad(-0.3).contains([disp.lat, disp.lng])) {
          map.panTo([disp.lat, disp.lng], { animate: true, duration: 0.9, easeLinearity: 0.4 });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); mk.remove(); };
  }, [map, live]);
  return null;
}

/* ---------- камера: fitBounds, пауза автоследования, отладка координат ---------- */
type Fit = (kind: "init" | "leg", animate: boolean) => void;

function Controller(p: { stops: MapStop[]; ctx: React.MutableRefObject<BusCtx>; follow: boolean; fit: React.MutableRefObject<Fit | undefined>;
  onUserMove: () => void; onDebug: (ll: L.LatLng) => void; onZoom: (z: number) => void }) {
  const map = useMap();
  useMapEvents({ dragstart: p.onUserMove, zoomend: () => p.onZoom(map.getZoom()), click: (e) => { if (C.DEBUG_COORDS) p.onDebug(e.latlng); } });
  const stopsRef = useRef(p.stops); stopsRef.current = p.stops;
  const cur = p.stops.findIndex((s) => s.status === "transit" || s.status === "arrived");

  useEffect(() => {
    p.fit.current = (kind, animate) => {
      const st = stopsRef.current, b = busFallback(p.ctx.current, performance.now());
      const pts: [number, number][] = [[b.lat, b.lng]];
      const mine = st.find((s) => s.isUserStop), fin = st[st.length - 1];
      const target = st.find((s) => s.status === "transit" || s.status === "arrived");
      if (kind === "init") { if (mine) pts.push([mine.lat, mine.lng]); if (fin) pts.push([fin.lat, fin.lng]); }
      else if (target) pts.push([target.lat, target.lng]);
      map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 17, animate });
    };
    p.fit.current("init", false);
    p.onZoom(map.getZoom());                            // при открытии: отступ 40px, чтобы крайняя метка не липла к краю
  }, [map]); // eslint-disable-line react-hooks/exhaustive-deps

  const seen = useRef(true);
  useEffect(() => {                                     // автобус перешёл к новой цели — камера следует
    if (seen.current) { seen.current = false; return; }
    if (p.follow) p.fit.current?.("leg", true);
  }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/* ---------- экран карты ---------- */
export default function MapView({ state, onFail }: { state: TrackState; onFail: () => void }) {
  const stops = useMemo(() => buildMapStops(state), [state]);
  const child = state.student.name.split(" ")[0];
  const [map, setMap] = useState<L.Map | null>(null);
  const [follow, setFollow] = useState(true);
  const [splitD, setSplitD] = useState(0);
  const [toast, setToast] = useState("");
  const [zoom, setZoom] = useState(15);
  const tier = zoom < 15.5 ? 0 : zoom < 16.5 ? 1 : 2;
  const wrap = useRef<HTMLDivElement>(null);
  const fit = useRef<Fit>();
  const ctx = useRef<BusCtx>({ stops, leg: state.leg, received: state.received, phase: state.phase });
  ctx.current = { stops, leg: state.leg, received: state.received, phase: state.phase };
  const live = useRef<Live>({ ctx: ctx.current, follow, onD: () => undefined });
  live.current = { ctx: ctx.current, follow, onD: (d) => setSplitD((o) => (Math.abs(o - d) > 1 ? d : o)) };

  // нет тайлов / нет сети → родитель переключит экран на «Схему»
  const loaded = useRef(0), errors = useRef(0);
  useEffect(() => {
    if (!navigator.onLine) onFail();
    window.addEventListener("offline", onFail);
    return () => window.removeEventListener("offline", onFail);
  }, [onFail]);

  useEffect(() => {                                     // размер карты меняется вместе с шапкой
    if (!map || !wrap.current) return;
    const ro = new ResizeObserver(() => map.invalidateSize({ animate: false }));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [map]);

  const showToast = (t: string) => { setToast(t); window.setTimeout(() => setToast(""), 3500); };
  const onDebug = (ll: L.LatLng) => {
    const t = `[${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}]`;
    console.log(t);
    showToast(t);
  };

  const cur = stops.find((s) => s.status === "transit" || s.status === "arrived");
  const from = state.leg ? stops[state.leg.from]?.d ?? 0 : 0;
  const rest = useMemo(() => slice(splitD, ROUTE_LEN), [splitD]);
  const done = useMemo(() => slice(0, splitD), [splitD]);
  const leg = useMemo(() => (state.leg && cur ? slice(Math.max(from, 0), cur.d) : []), [state.leg, cur, from]);
  const center: [number, number] = [(C.ROUTE_BOUNDS[0][0] + C.ROUTE_BOUNDS[1][0]) / 2, (C.ROUTE_BOUNDS[0][1] + C.ROUTE_BOUNDS[1][1]) / 2];

  return (
    <div className="mapwrap" ref={wrap}>
      <MapContainer ref={setMap} center={center} zoom={15} minZoom={C.MIN_ZOOM} maxZoom={C.MAX_ZOOM}
        maxBounds={C.ROUTE_BOUNDS} maxBoundsViscosity={1.0} zoomControl={false} attributionControl={false}
        zoomSnap={0.5} style={{ height: "100%", width: "100%" }}>
        <TileLayer url={C.TILE_URL} subdomains="abcd" maxZoom={20} className="dark-tiles" attribution={C.TILE_ATTRIBUTION}
          eventHandlers={{
            tileload: () => { loaded.current++; },
            tileerror: () => { errors.current++; if (loaded.current === 0 && errors.current >= 4) onFail(); },
          }} />
        <AttributionControl position="topright" prefix={false} />

        <Polyline positions={rest} interactive={false} pathOptions={{ color: "#FF7A00", weight: 5, opacity: 1, lineCap: "round", lineJoin: "round" }} />
        <Polyline positions={done} interactive={false} pathOptions={{ color: "#FF7A00", weight: 4, opacity: 0.28, lineCap: "round", lineJoin: "round" }} />
        <Polyline positions={leg} interactive={false} pathOptions={{ color: "#fff", weight: 2, opacity: 0.9, dashArray: "2 10", className: "rt-flow" }} />

        <Marker position={C.SCHOOL_40} icon={landmarkIcon} interactive={false} keyboard={false} />
        {stops.map((s) => (
          <Marker key={s.id} position={[s.lat, s.lng]} icon={stopIcon(s, child, tier)} interactive={false} keyboard={false}
            zIndexOffset={s.isUserStop ? 500 : s.kind === "final" ? 400 : s.status === "arrived" ? 300 : 0} />
        ))}

        <BusLayer live={live} />
        <Controller stops={stops} ctx={ctx} follow={follow} fit={fit} onUserMove={() => setFollow(false)} onDebug={onDebug} onZoom={setZoom} />
      </MapContainer>

      <div className="mctl">
        <button className="mb" aria-label="Приблизить" onClick={() => map?.zoomIn()}>+</button>
        <button className="mb" aria-label="Отдалить" onClick={() => map?.zoomOut()}>−</button>
        <button className={`mb${follow ? " on" : ""}`} aria-label="Вернуться к автобусу" aria-pressed={follow}
          onClick={() => { setFollow(true); fit.current?.("leg", true); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="12" cy="12" r="6" /><path d="M12 2v4M12 18v4M2 12h4M18 12h4" /><circle cx="12" cy="12" r="1.5" fill="currentColor" />
          </svg>
        </button>
      </div>
      {toast && <div className="mtoast" role="status">{toast}</div>}
    </div>
  );
}
