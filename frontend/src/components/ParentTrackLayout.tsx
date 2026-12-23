import React from "react";

interface ParentTrackLayoutProps {
  children?: React.ReactNode;
  mapNode: React.ReactNode;
  kicker?: string;
  title?: string;
  liveText?: string;
  live?: boolean;
  etaText: string;
  nextStopText: string;
  isFullscreen?: boolean;
  onToggleFullscreen: () => void;
  onSkipTrip: () => void;
  skipLabel?: string;
  skipDanger?: boolean;
  skipDisabled?: boolean;
  onCallEscort?: () => void;
}

export function ParentTrackLayout({
  children,
  mapNode,
  kicker = "Утро · в школу",
  title = "Аня в автобусе",
  liveText = "онлайн",
  live = true,
  etaText,
  nextStopText,
  isFullscreen = false,
  onToggleFullscreen,
  onSkipTrip,
  skipLabel = "Сегодня не едем",
  skipDanger = false,
  skipDisabled = false,
  onCallEscort,
}: ParentTrackLayoutProps) {
  return (
    <div className={`track-screen ${isFullscreen ? "is-map-fullscreen" : ""}`}>
      <header className="track-header">
        <div>
          <div className="track-kicker">{kicker}</div>
          <h1 className="track-title">{title}</h1>
        </div>
        <span className={`track-live ${live ? "on" : ""}`}>● {liveText}</span>
      </header>

      <section className="track-map-wrap">
        {mapNode}
        <button
          type="button"
          className="map-expand-btn"
          onClick={onToggleFullscreen}
          aria-label={isFullscreen ? "Свернуть карту" : "Развернуть карту"}
        >
          {isFullscreen ? "✕" : "⛶"}
        </button>
      </section>

      <section className="track-sheet">
        <div className="track-eta-row">
          {etaText && etaText !== "—" && etaText !== "-" ? (
            <div className="eta-ring">{etaText}</div>
          ) : (
            <div className="eta-ring is-empty">🚌</div>
          )}
          <div className="eta-meta">
            <span className="eta-label">АВТОБУС В ПУТИ</span>
            <strong className="eta-value">{nextStopText}</strong>
          </div>
        </div>

        <div className="track-actions">
          <button
            type="button"
            className={`track-btn ghost${skipDanger ? " danger" : ""}`}
            disabled={skipDisabled}
            onClick={onSkipTrip}
          >
            {skipLabel}
          </button>
          {onCallEscort && (
            <button type="button" className="track-btn primary" onClick={onCallEscort}>
              Позвонить
            </button>
          )}
        </div>

        {children && <div className="track-extra">{children}</div>}
      </section>
    </div>
  );
}
