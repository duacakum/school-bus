import { useEffect, useState } from "react";
import type { TrackState } from "./api";

const R = 26, C = 2 * Math.PI * R;
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (s: number) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;

/** Таймер перегона: кольцо убывает по часовой, у «головы» дуги светится точка, по кругу — метки минут. */
export default function TransitTimer({ state }: { state: TrackState }) {
  const leg = state.leg;
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!leg) return;
    const id = window.setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(id);
  }, [leg]);
  if (!leg) return null;

  const rem = leg.seconds - (leg.elapsed + (now - state.received) / 1000);
  const over = rem <= 0;
  const late = -rem;                    // сколько секунд просрочено
  const overTxt = late >= 3600 ? `+${Math.floor(late / 3600)}ч` : `+${clock(late)}`;
  const frac = Math.max(0, Math.min(1, rem / leg.seconds));
  const ang = (-90 + 360 * frac) * (Math.PI / 180);
  const ticks = Math.max(2, Math.round(leg.seconds / 60));

  const mine = state.stops[leg.to]?.mine;
  const dest = state.stops[leg.to];
  const morning = state.direction === "morning";
  const where = mine ? "До вашего подъезда"
    : dest?.kind === "final" ? (morning ? "До школы" : "До конца маршрута")
    : `До остановки ${pad(leg.to + 1)}`;

  // ориентир «когда к вам»: остаток перегона + по перегону на каждую следующую не пропущенную остановку до вашей
  const me = state.stops.find((s) => s.mine);
  let eta = "";
  if (!mine && me && me.status === "pending" && me.position > leg.to) {
    const extra = state.stops.filter((s) => s.position > leg.to && s.position <= me.position && s.status !== "skipped").length;
    // на каждую промежуточную остановку: перегон + ~45 с на посадку
    const mins = Math.max(1, Math.ceil((Math.max(0, rem) + extra * (leg.seconds + 45)) / 60));
    eta = `К вам ≈ ${mins < 60 ? `${mins} мин` : `${Math.floor(mins / 60)} ч ${pad(mins % 60)} мин`}`;
  }

  return (
    <div className={`transit${over ? " over" : ""}`} role="timer" aria-label={`${where}: ${over ? "задерживаемся" : clock(Math.ceil(rem))}`}>
      <svg viewBox="0 0 72 72" className="t-ring" aria-hidden>
        {Array.from({ length: ticks }, (_, k) => {
          const a = (-90 + (360 * k) / ticks) * (Math.PI / 180);
          return <line key={k} className="t-tick" x1={36 + 31 * Math.cos(a)} y1={36 + 31 * Math.sin(a)}
                       x2={36 + 34 * Math.cos(a)} y2={36 + 34 * Math.sin(a)} />;
        })}
        <circle className="t-track" cx="36" cy="36" r={R} />
        <circle className="t-arc" cx="36" cy="36" r={R} transform="rotate(-90 36 36)"
                strokeDasharray={C} strokeDashoffset={C * (1 - (over ? 1 : frac))} />
        {!over && <circle className="t-head" cx={36 + R * Math.cos(ang)} cy={36 + R * Math.sin(ang)} r="3" />}
        <text className="t-time" x="36" y="41" textAnchor="middle" style={over && overTxt.length > 5 ? { fontSize: 12 } : undefined}>
          {over ? overTxt : clock(Math.ceil(rem))}
        </text>
      </svg>
      <div className="t-txt">
        <span className="t-cap">{over ? (late > 600 ? "Автобус задерживается" : "Скоро подъедем") : "Автобус в пути"}</span>
        <span className="t-main">{where}</span>
        {eta && <span className="t-eta">{eta}</span>}
      </div>
    </div>
  );
}
