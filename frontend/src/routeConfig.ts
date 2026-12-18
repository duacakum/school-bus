import type { LatLngBoundsLiteral, LatLngTuple } from "leaflet";

/** true — тап по карте пишет [lat, lng] в консоль и показывает тост. В бою выключите. */
export const DEBUG_COORDS = true;
/** true — режим расстановки точек на карте (кнопка с меткой слева внизу). В бою выключите. */
export const ROUTE_BUILDER_MODE = true;

/**
 * Токен Mapbox (публичный, pk.…). Берётся из VITE_MAPBOX_TOKEN в файле .env и вшивается в сайт при `npm run build`
 * (после смены токена сайт нужно пересобрать). В кабинете Mapbox ограничьте токен вашим доменом.
 */
export const MAPBOX_TOKEN: string = ((import.meta.env.VITE_MAPBOX_TOKEN as string | undefined) ?? "").trim();

/**
 * Подложка. "mapbox" — официальный тёмный стиль Mapbox dark-v11 (нужен токен). "osm" и "carto" — запасные
 * варианты без Mapbox (OSM с монохромным фильтром; CARTO сейчас требует свой ключ).
 */
export type TileProvider = "mapbox" | "osm" | "carto";
export const TILE_PROVIDER: TileProvider = "mapbox";
const TILE_PRESETS = {
  mapbox: {
    // 512-px тайлы (резче на retina): zoomOffset -1, как в официальном примере Mapbox для Leaflet
    url: `https://api.mapbox.com/styles/v1/mapbox/dark-v11/tiles/{z}/{x}/{y}?access_token=${MAPBOX_TOKEN}`,
    subdomains: "", tileSize: 512, zoomOffset: -1,
    filter: "brightness(1.1) contrast(1.08)",   // лёгкая настройка: фон остаётся глубоким тёмным, без инверсий
    attribution: "© Mapbox © OpenStreetMap",
  },
  osm: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    subdomains: "abc", tileSize: 256, zoomOffset: 0,
    filter: "grayscale(1) invert(1) brightness(0.45) contrast(0.75) opacity(0.78)",
    attribution: "© OpenStreetMap",
  },
  carto: {
    url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
    subdomains: "abcd", tileSize: 256, zoomOffset: 0,
    filter: "grayscale(1) brightness(1.05) contrast(1.08)",
    attribution: "© OpenStreetMap © CARTO",
  },
} as const;
export const TILE = TILE_PRESETS[TILE_PROVIDER];
export const TILE_URL: string = TILE.url;
export const TILE_SUBDOMAINS: string = TILE.subdomains;
export const TILE_FILTER: string = TILE.filter;
export const TILE_ATTRIBUTION: string = TILE.attribution;
/** true — выбран Mapbox, а токена нет: карта покажет понятное сообщение вместо тайлов. */
export const NEEDS_TOKEN: boolean = (TILE_PROVIDER as TileProvider) === "mapbox" && !MAPBOX_TOKEN;

/** Точный полигон участка обслуживания, [lat, lng]. Остановки можно ставить только внутри него. */
export const SERVICE_AREA_POLYGON: [number, number][] = [
  [43.420, 76.785], // Северо-запад
  [43.420, 76.895], // Северо-восток
  [43.332, 76.895], // Юго-восток
  [43.332, 76.785], // Юго-запад
];

/** Жёсткие границы карты: габариты полигона + небольшой запас, чтобы граница участка была видна целиком. */
const PAD = 0.01;
const lats = SERVICE_AREA_POLYGON.map((p) => p[0]), lngs = SERVICE_AREA_POLYGON.map((p) => p[1]);
export const ROUTE_BOUNDS: LatLngBoundsLiteral = [
  [Math.min(...lats) - PAD, Math.min(...lngs) - PAD],
  [Math.max(...lats) + PAD, Math.max(...lngs) + PAD],
];
export const MIN_ZOOM = 11;
export const MAX_ZOOM = 18;

/** Ориентир «Школа №40» на карте. null — не показывать. */
export const SCHOOL_40: LatLngTuple | null = null;

/**
 * Точки, расставленные в режиме расстановки (кнопка «Копировать»):
 * SCHOOL_COORD — точка 01 (ШКОЛА, финиш), STOP_COORDS — остановки 02, 03, … в порядке расстановки (в порядке объезда).
 * Пока пусто — на карте нет ни остановок, ни линии, ни автобуса.
 */
export const SCHOOL_COORD: LatLngTuple | null = [43.372410, 76.847527]; // 01 — База / старт // 01 — База / старт
export const STOP_COORDS: LatLngTuple[] = [
  [43.372315, 76.847373], // 02
  [43.371372, 76.842715], // 03
  [43.371493, 76.838124], // 04
  [43.373600, 76.835800], // 05
  [43.375800, 76.835800], // 06
  [43.378000, 76.835800], // 07
  [43.380200, 76.835800], // 08
  [43.382400, 76.835800], // 09
  [43.384600, 76.835800], // 10
]

/**
 * Линия маршрута по улицам. Пока пусто — линия НЕ рисуется (никаких выдуманных путей),
 * а автобус движется напрямую между остановками.
 */
export const ROUTE_COORDS: LatLngTuple[] = [
  [43.372352, 76.847536],
  [43.372309, 76.847376],
  [43.372259, 76.847186],
  [43.372085, 76.846517],
  [43.371995, 76.846101],
  [43.371917, 76.845896],
  [43.372246, 76.845783],
  [43.372278, 76.845730],
  [43.372402, 76.844022],
  [43.372490, 76.842861],
  [43.371371, 76.842739],
  [43.371339, 76.842736],
  [43.371536, 76.841873],
  [43.371619, 76.841515],
  [43.371641, 76.841414],
  [43.371703, 76.841134],
  [43.371709, 76.840910],
  [43.371677, 76.840685],
  [43.371623, 76.840421],
  [43.371464, 76.839675],
  [43.371430, 76.839539],
  [43.371426, 76.839404],
  [43.371453, 76.839313],
  [43.371493, 76.839266],
  [43.371470, 76.838125],
  [43.371435, 76.836448],
  [43.371452, 76.836311],
  [43.371502, 76.836228],
  [43.371580, 76.836192],
  [43.372293, 76.836137],
  [43.373116, 76.836099],
  [43.373608, 76.836071],
  [43.373954, 76.836051],
  [43.374762, 76.836021],
  [43.375612, 76.835965],
  [43.375805, 76.835952],
  [43.376411, 76.835911],
  [43.377233, 76.835873],
  [43.378000, 76.835864],
  [43.378105, 76.835863],
  [43.379055, 76.835713],
  [43.379753, 76.835375],
  [43.379968, 76.835961],
  [43.380148, 76.836452],
  [43.382260, 76.834994],
  [43.382271, 76.835024],
  [43.382520, 76.835718],
  [43.382649, 76.836078],
  [43.383007, 76.837158],
  [43.384685, 76.836041],
];
