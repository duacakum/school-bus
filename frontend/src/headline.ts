import type { TrackState } from "./api";

export type Tone = "idle" | "go" | "now" | "ok" | "warn";

const plural = (n: number) => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "шаг";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "шага";
  return "шагов";
};

export function headline(s: TrackState): { title: string; sub: string; tone: Tone } {
  const name = s.student.name.split(" ")[0];
  const morning = s.direction === "morning";
  const mine = s.stops.find((x) => x.mine);
  const trip = morning ? "Утренний рейс · в школу" : "Вечерний рейс · домой";

  if (!mine) {
    return s.phase === "completed"
      ? { title: "Рейс завершён", sub: trip, tone: "ok" }
      : { title: "Ожидаем выезд автобуса", sub: trip, tone: "idle" };
  }
  if (mine.status === "skipped") return { title: "Сегодня не едем", sub: "Сопровождающий предупреждён", tone: "idle" };
  if (mine.status === "missed") return { title: `Не встретились с ${name}`, sub: "Позвоните сопровождающему", tone: "warn" };

  if (s.phase === "waiting") return { title: "Ожидаем выезд автобуса", sub: trip, tone: "idle" };

  if (s.phase === "completed") {
    return morning
      ? { title: `${name} в школе`, sub: "Дети доставлены", tone: "ok" }
      : { title: `${name} дома`, sub: "Рейс завершён", tone: "ok" };
  }
  if (mine.status === "arrived") return { title: "Автобус у вашего подъезда!", sub: "Можно выходить", tone: "now" };
  if (mine.status === "done") {
    return morning
      ? { title: `${name} в автобусе`, sub: "Едем в школу", tone: "ok" }
      : { title: `${name} дома`, sub: "Вышел(ла) на своей остановке", tone: "ok" };
  }
  if (mine.status === "en_route") return { title: "В пути", sub: "Автобус едет к вашей остановке", tone: "go" };

  const ahead = s.stops.filter((x) => x.position < mine.position &&
    (x.status === "pending" || x.status === "en_route" || x.status === "arrived")).length;
  return { title: "В пути", sub: `До вашей остановки ${ahead} ${plural(ahead)}`, tone: "go" };
}
