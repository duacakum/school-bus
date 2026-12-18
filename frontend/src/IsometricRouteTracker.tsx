import { useEffect, useMemo, useRef } from "react";
import type { Direction, Leg, Phase, StopView } from "./api";
import "./tracker.css";

/* Геометрия. Шаг между плитками (±100, 50) = ровно 2:1 — настоящая изометрия:
   цепочка идёт «змейкой» вниз: вправо-вниз по одной оси, влево-вниз по другой. */
const W = 40, A = W / 2, H = 14;
const VB_W = 400, CX = 200, DX = 50, DY = 50, TOP = 86, BOTTOM = 66, HOVER = 30;

const pad = (n: number) => String(n).padStart(2, "0");
const at = (i: number) => ({ x: CX + (i % 2 === 0 ? -DX : DX), y: TOP + i * DY });

type Cls = [string, string, string];

/** Объёмная плита: верхняя грань + две боковые (как cube() в tokburger-трекере). */
function Block({ w, h, cls }: { w: number; h: number; cls: Cls }) {
  const a = w / 2;
  return (
    <>
      <polygon className={cls[0]} points={`0,${-a} ${w},0 0,${a} ${-w},0`} />
      <polygon className={cls[1]} points={`${-w},0 0,${a} 0,${a + h} ${-w},${h}`} />
      <polygon className={cls[2]} points={`0,${a} ${w},0 ${w},${h} 0,${a + h}`} />
    </>
  );
}

interface Props {
  stops: StopView[];
  direction: Direction;
  phase: Phase;
  name: string;
  leg: Leg | null;       // перегон: автобус в пути между остановками
  received: number;      // performance.now() получения состояния, от него идёт таймер
}

export default function IsometricRouteTracker({ stops, direction, phase, name, leg, received }: Props) {
  const n = stops.length;
  const pts = useMemo(() => stops.map((_, i) => at(i)), [n]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = stops.findIndex((s) => s.status === "en_route" || s.status === "arrived");
  const idle = phase === "waiting";
  const target = phase === "completed" ? n - 1 : cur >= 0 ? cur : 0;
  const arrived = cur >= 0 && stops[cur].status === "arrived";
  const ci = idle ? -1 : phase === "completed" ? n : cur; // сегменты < ci пройдены, == ci активный

  const svgRef = useRef<SVGSVGElement>(null);
  const pkRef = useRef<SVGGElement>(null);
  const shRef = useRef<SVGGElement>(null);
  const trailRef = useRef<SVGPathElement>(null);
  const trailGRef = useRef<SVGPathElement>(null);
  const posRef = useRef(0);
  const live = useRef({ target, pts, arrived, leg, received });
  live.current = { target, pts, arrived, leg, received };
  const first = useRef(true);

  /* Кубик-заказ: плавно едет к текущей остановке, прыгает по дуге, покачивается */
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { target: t0, pts: p, arrived: arr, leg: lg, received: rcv } = live.current;
      // В перегоне цель кубика: точка на дорожке. Доля пути = прошедшее время / длительность перегона.
      // Максимум 90%: последние метры автобус «доезжает» только по кнопке «Я на месте».
      const t = lg
        ? lg.from + (lg.to - lg.from) * Math.min(0.9, Math.max(0, (lg.elapsed + (now - rcv) / 1000) / lg.seconds))
        : t0;
      posRef.current += (t - posRef.current) * (1 - Math.exp(-dt * 2.4));
      if (Math.abs(t - posRef.current) < 0.001) posRef.current = t;
      const pos = posRef.current;
      const i = Math.max(0, Math.min(p.length - 2, Math.floor(pos)));
      const f = p.length > 1 ? pos - i : 0;
      const a = p[i], b = p[Math.min(i + 1, p.length - 1)];
      const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      const bob = reduce ? 0 : Math.sin(now / 320) * (arr ? 4.5 : 2.6);
      // дуга прыжка только при быстром переезде; в медленном перегоне кубик скользит ровно
      const hop = Math.sin(Math.PI * f) * 20 * Math.min(1, Math.abs(t - pos) * 4);
      pkRef.current?.setAttribute("transform", `translate(${x} ${y - HOVER - bob - hop})`);
      const k = Math.max(0.55, 1 - (bob + hop) / 60);
      shRef.current?.setAttribute("transform", `translate(${x} ${y + 2}) scale(${k} ${k})`);
      // яркий след от точки отправления до кубика
      let d = "";
      if (lg) {
        d = `M${p[lg.from].x} ${p[lg.from].y}`;
        for (let k = lg.from + 1; k <= Math.floor(pos) && k < p.length; k++) d += `L${p[k].x} ${p[k].y}`;
        d += `L${x} ${y}`;
      }
      trailRef.current?.setAttribute("d", d);
      trailGRef.current?.setAttribute("d", d);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  /* Плавный автоскролл к активной плитке */
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const id = window.setTimeout(() => {
      const behavior = first.current ? "auto" : "smooth";
      const sc = svg.closest(".scroll") as HTMLElement | null;
      const r = svg.getBoundingClientRect();
      if (sc) {                                   // экран приложения скроллится сам (в т.ч. внутри рамки iPhone)
        const rc = sc.getBoundingClientRect();
        const k = rc.width / sc.offsetWidth || 1; // масштаб рамки телефона
        const y = (r.top - rc.top) / k + sc.scrollTop + pts[target].y * (r.width / k / VB_W);
        sc.scrollTo({ top: y - sc.clientHeight * 0.55, behavior });
      } else {
        window.scrollTo({ top: r.top + window.scrollY + pts[target].y * (r.width / VB_W) - window.innerHeight * 0.5, behavior });
      }
      first.current = false;
    }, first.current ? 350 : 60);
    return () => clearTimeout(id);
  }, [target, phase, pts]);

  const vbH = TOP + (n - 1) * DY + BOTTOM;
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join("");
  const p0 = pts[0];

  return (
    <svg ref={svgRef} className="iso" viewBox={`0 0 ${VB_W} ${vbH}`} role="img"
         aria-label={`Маршрут автобуса: ${n} остановок`}>
      <defs>
        <linearGradient id="gSheen" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".22" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="gHalo">
          <stop offset="0" stopColor="#ff5c00" stopOpacity=".6" />
          <stop offset="1" stopColor="#ff5c00" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="gShadow">
          <stop offset="0" stopColor="#000" stopOpacity=".65" />
          <stop offset="1" stopColor="#000" stopOpacity="0" />
        </radialGradient>
        <filter id="fGlow" x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="3.2" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>

      {/* лента */}
      <path className="belt-a" d={d} />
      <path className="belt-b" d={d} />
      {pts.slice(0, -1).map((a, i) => {
        const b = pts[i + 1];
        const sd = `M${a.x} ${a.y}L${b.x} ${b.y}`;
        const from = leg ? leg.from : ci;
        const k = i < from ? "done" : leg && i < ci ? "active" : "todo";
        return (
          <g key={i}>
            {k !== "todo" && <path className="seg-glow" d={sd} />}
            <path className={`seg ${k}`} d={sd} />
          </g>
        );
      })}

      <path ref={trailGRef} className="trail-glow" d="" />
      <path ref={trailRef} className="trail" d="" />

      {/* станции */}
      {stops.map((s, i) => {
        const { x, y } = pts[i];
        const left = i % 2 === 0;
        const now = s.status === "en_route" || s.status === "arrived";
        const state = now ? "now" : s.status;
        const transit = now && !!leg && leg.to === s.position;
        const final = s.kind === "final";
        const caption = final ? (direction === "morning" ? "ШКОЛА" : "ВСЕ ДОМА")
          : s.mine ? "ВАШ ДОМ" : `ОСТАНОВКА ${i + 1}`;
        const dim = s.status === "skipped" || s.status === "missed";
        // «глубина резкости»: далеко позади пройденные плитки мягко гаснут, фокус остаётся на текущей
        const behind = cur >= 0 ? cur - i : 0;
        const fade = behind > 3 ? Math.max(0.38, 1 - (behind - 3) * 0.1) : 1;
        return (
          <g key={s.position} transform={`translate(${x} ${y})`}>
            <g className={`st ${state}${s.status === "arrived" ? " arrived" : ""}${transit ? " transit" : ""}${s.mine ? " mine" : ""}${final ? " final" : ""}`}
               style={{ "--i": Math.min(i, 8), "--fade": fade } as React.CSSProperties}
               aria-label={`${pad(i + 1)} ${caption}${s.mine ? " · " + name : ""}`}>
              <ellipse className="ground" cx="0" cy={A + H - 2} rx={W * 1.35} ry={A * 1.15} />
              {now && <ellipse className="halo" cx="0" cy="6" rx="86" ry="46" />}

              <g className="lift">
                <Block w={W} h={H} cls={["tp", "lf", "rt"]} />
                <polygon className="sheen" points={`0,${-A} ${W},0 0,${A} ${-W},0`} />

                {s.status === "done" && <path className="gl ok" d="M-8 0L-3 5L8 -6" transform="scale(1 .8)" />}
                {dim && <path className="gl no" d="M-7 -5L7 5M7 -5L-7 5" transform="scale(1 .8)" />}
                {now && (<><ellipse className="ring" rx="12" ry="6" /><ellipse className="dot" rx="3" ry="1.6" /></>)}
                {s.status === "pending" && !final && <ellipse className="dot idle" rx="2.4" ry="1.3" />}
                {s.mine && !dim && s.status !== "done" && <ellipse className="mine-ring" rx="27" ry="13.5" />}

                {final && (
                  <g transform="translate(0 -3)">
                    <Block w={15} h={15} cls={["ptp", "plf", "prt"]} />
                  </g>
                )}
                {now && s.status === "arrived" && (
                  <>
                    <ellipse className="ripple" rx="26" ry="13" />
                    <ellipse className="ripple r2" rx="26" ry="13" />
                  </>
                )}
                {s.mine && (
                  <g transform="translate(0 7)"><g className="pin">
                    <polygon points="-6,-52 6,-52 0,-38" />
                    <circle cx="0" cy="-54" r="10" />
                    <path className="house" d="M-5 -53L0 -58.5L5 -53V-48.5H-5Z" />
                  </g></g>
                )}
              </g>

              <g className={`lbl${dim ? " dim" : ""}`} textAnchor={left ? "end" : "start"}
                 transform={`translate(${left ? -(W + 18) : W + 18} ${s.mine ? -6 : 0})`}>
                <text className="num" y="0">{pad(i + 1)}</text>
                <text className="cap" y="14">{caption}</text>
                {s.mine && <text className="nm" y="28">{name.toUpperCase().slice(0, 15)}</text>}
              </g>
            </g>
          </g>
        );
      })}

      {/* кубик-заказ над текущей плиткой */}
      <g ref={shRef} transform={`translate(${p0.x} ${p0.y + 2})`}>
        <ellipse className="pk-shadow" rx="17" ry="8" />
      </g>
      <g ref={pkRef} transform={`translate(${p0.x} ${p0.y - HOVER})`}
         className={`pk${arrived ? " arrived" : ""}${idle ? " idle" : ""}`} filter="url(#fGlow)">
        <g className="pk-in"><Block w={11} h={11} cls={["ctp", "clf", "crt"]} /></g>
      </g>
    </svg>
  );
}
