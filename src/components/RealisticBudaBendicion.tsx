import React, { useId, useState } from "react";
import type { Finish } from "@/lib/telopinto";
import type { View } from "./BudaSvg";
import { frontalPaths, lateralPaths } from "./realisticBudaPaths";

export type RealisticBudaProps = {
  view: View;
  colors: Record<string, string>;
  finishes?: Record<string, Finish> | undefined;
  activeZone?: string | null | undefined;
  onZoneClick?: ((zone: string) => void) | undefined;
  className?: string | undefined;
};

// Check if a color is the original white marble tone
function isDefaultMarbleColor(zone: string, hex?: string) {
  if (!hex) return true;
  const h = hex.toLowerCase().trim();
  const defaults: Record<string, string> = {
    manto: "#ede9e3",
    piel: "#f5f3ef",
    rizos: "#dad5ca",
    collar: "#fdfcfb",
    detalles: "#e7e3da",
  };
  return (
    h === defaults[zone]?.toLowerCase() ||
    h === "#ffffff" ||
    h === "#f3f1ec" ||
    h === "#efede7" ||
    h === "#e2ded4"
  );
}

export function RealisticBudaBendicion({
  view,
  colors,
  finishes = {},
  activeZone,
  onZoneClick,
  className,
}: RealisticBudaProps) {
  const interactive = Boolean(onZoneClick);
  const [hoveredZone, setHoveredZone] = useState<string | null>(null);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const clipId = `buda-statue-clip-${view}-${uid}`;
  const glossId = `buda-gloss-shine-${uid}`;
  const metalId = `buda-metal-specular-${uid}`;

  const imageSrc =
    view === "frontal" ? "/images/buda-bendicion-blanco.jpg" : "/images/buda-bendicion-lateral.jpg";

  const activePaths = view === "frontal" ? frontalPaths : lateralPaths;

  // Calibrated hotspots placed precisely over anatomical landmarks
  const hotspots: Record<
    string,
    {
      x: number;
      y: number;
      label: string;
      labelPlacement: "left" | "right";
    }
  > =
    view === "frontal"
      ? {
          rizos: { x: 508, y: 90, label: "Rizos", labelPlacement: "right" },
          detalles: { x: 521, y: 693, label: "Detalles", labelPlacement: "right" },
          collar: { x: 511, y: 400, label: "Collar", labelPlacement: "right" },
          piel: { x: 345, y: 440, label: "Piel", labelPlacement: "left" },
          manto: { x: 665, y: 485, label: "Manto", labelPlacement: "right" },
        }
      : {
          rizos: { x: 550, y: 95, label: "Rizos", labelPlacement: "right" },
          detalles: { x: 441, y: 697, label: "Detalles", labelPlacement: "left" },
          collar: { x: 486, y: 403, label: "Collar", labelPlacement: "left" },
          piel: { x: 420, y: 540, label: "Piel", labelPlacement: "left" },
          manto: { x: 640, y: 480, label: "Manto", labelPlacement: "right" },
        };

  // Calibrated Layer: Pigment & Finishes (clipped strictly to authentic sculpture silhouette)
  const renderZoneColor = (zoneKey: string, pathD: string) => {
    if (!pathD) return null;
    const rawColor = colors[zoneKey];
    const isDefault = isDefaultMarbleColor(zoneKey, rawColor);
    const finish = finishes[zoneKey] ?? "Original";

    if (isDefault) return null;

    const fillColor = rawColor || "#EFEDE7";
    const isDark =
      fillColor.toLowerCase() === "#161616" ||
      fillColor.toLowerCase() === "#12284c" ||
      fillColor.toLowerCase() === "#281b18" ||
      fillColor.toLowerCase() === "#1f2937";

    return (
      <g key={`color-${zoneKey}`} pointerEvents="none">
        {/* Color tint: 'color' blend mode preserves marble luminance, relief shadows & engravings */}
        <path
          d={pathD}
          fillRule="evenodd"
          fill={fillColor}
          style={{ mixBlendMode: isDark ? "multiply" : "color" }}
          opacity={isDark ? 0.88 : 0.85}
          className="transition-all duration-300"
        />

        {/* Gloss finish specular overlay */}
        {finish === "Brillante" && (
          <path
            d={pathD}
            fillRule="evenodd"
            fill={`url(#${glossId})`}
            style={{ mixBlendMode: "screen" }}
            opacity={0.32}
          />
        )}

        {/* Metallic finish overlay */}
        {finish === "Metálico" && (
          <path
            d={pathD}
            fillRule="evenodd"
            fill={`url(#${metalId})`}
            style={{ mixBlendMode: "overlay" }}
            opacity={0.42}
          />
        )}
      </g>
    );
  };

  // Transparent Interactive Hit Target: allows clicking on the sculpture to select the zone
  const renderZoneInteraction = (zoneKey: string, pathD: string) => {
    if (!pathD) return null;

    return (
      <path
        key={`interactive-${zoneKey}`}
        d={pathD}
        fillRule="evenodd"
        fill="transparent"
        pointerEvents="all"
        className={interactive ? "cursor-pointer" : undefined}
        onClick={interactive ? () => onZoneClick?.(zoneKey) : undefined}
        onMouseEnter={interactive ? () => setHoveredZone(zoneKey) : undefined}
        onMouseLeave={interactive ? () => setHoveredZone(null) : undefined}
      />
    );
  };

  return (
    <svg
      viewBox="0 0 1024 1024"
      className={className}
      role="img"
      aria-label="Buda de la Bendición personalizado"
    >
      <defs>
        {/* Sculpture silhouette clip path to prevent any pixel leakage outside marble stone */}
        <clipPath id={clipId}>
          <path d={activePaths.silhouette} clipRule="evenodd" />
        </clipPath>

        {/* Radial highlight for glossy lacquer */}
        <radialGradient id={glossId} cx="0.45" cy="0.35" r="0.75">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="45%" stopColor="#ffffff" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0.25" />
        </radialGradient>

        {/* Specular gradient for metallic effect */}
        <linearGradient id={metalId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="25%" stopColor="#ffffff" stopOpacity="0.05" />
          <stop offset="60%" stopColor="#000000" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.65" />
        </linearGradient>
      </defs>

      {/* 1. Base High-Definition Sculpture Photograph */}
      <image
        href={imageSrc}
        x="0"
        y="0"
        width="1024"
        height="1024"
        preserveAspectRatio="xMidYMid meet"
      />

      {/* 2. Clipped Color & Finish Overlays (anatomically bounded inside statue silhouette) */}
      <g clipPath={`url(#${clipId})`}>
        {renderZoneColor("manto", activePaths.manto)}
        {renderZoneColor("piel", activePaths.piel)}
        {renderZoneColor("collar", activePaths.collar)}
        {renderZoneColor("rizos", activePaths.rizos)}
        {renderZoneColor("detalles", activePaths.detalles)}
      </g>

      {/* 3. Transparent Interactive Hit Areas (clean interaction without outlines or shading) */}
      <g clipPath={`url(#${clipId})`}>
        {renderZoneInteraction("manto", activePaths.manto)}
        {renderZoneInteraction("piel", activePaths.piel)}
        {renderZoneInteraction("collar", activePaths.collar)}
        {renderZoneInteraction("rizos", activePaths.rizos)}
        {renderZoneInteraction("detalles", activePaths.detalles)}
      </g>

      {/* 4. Interactive Minimalist Hotpoints: glowing bright green when selected */}
      {interactive && (
        <g className="select-none">
          {Object.entries(hotspots).map(([zoneKey, spot]) => {
            const isActive = activeZone === zoneKey;
            const isHovered = hoveredZone === zoneKey;
            const showLabel = isActive || isHovered;
            const rawColor = colors[zoneKey];
            const currentColor = rawColor || "#EFEDE7";
            const labelWidth = spot.label.length * 8 + 18;

            return (
              <g
                key={zoneKey}
                role="button"
                tabIndex={0}
                aria-label={`Seleccionar zona ${spot.label}`}
                aria-pressed={isActive}
                className="cursor-pointer outline-none transition-all duration-200"
                onClick={(e) => {
                  e.stopPropagation();
                  onZoneClick?.(zoneKey);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onZoneClick?.(zoneKey);
                  }
                }}
                onFocus={() => setHoveredZone(zoneKey)}
                onBlur={() => setHoveredZone(null)}
                onMouseEnter={() => setHoveredZone(zoneKey)}
                onMouseLeave={() => setHoveredZone(null)}
              >
                {/* Outer badge ring: turns radiant bright green when selected */}
                <circle
                  cx={spot.x}
                  cy={spot.y}
                  r={isActive ? 13 : 10.5}
                  fill={isActive ? "#22C55E" : "#FFFFFF"}
                  stroke={isActive ? "#FFFFFF" : isHovered ? "#22C55E" : "rgba(0,0,0,0.22)"}
                  strokeWidth={isActive ? 2.5 : 1.5}
                  filter={
                    isActive
                      ? "drop-shadow(0 0 10px rgba(34, 197, 94, 0.85)) drop-shadow(0 2px 4px rgba(0,0,0,0.3))"
                      : "drop-shadow(0 2px 5px rgba(0,0,0,0.28))"
                  }
                  className="transition-all duration-200"
                />

                {/* Center dot inside badge: white core dot when active, color swatch when inactive */}
                <circle
                  cx={spot.x}
                  cy={spot.y}
                  r={isActive ? 5 : 6}
                  fill={isActive ? "#FFFFFF" : currentColor}
                  stroke={isActive ? "none" : "rgba(0,0,0,0.18)"}
                  strokeWidth={1}
                  className="transition-all duration-200"
                />

                {/* Floating pill label: displayed on active or hover */}
                {showLabel && (
                  <g
                    transform={
                      spot.labelPlacement === "left"
                        ? `translate(${spot.x - labelWidth - 14}, ${spot.y - 12})`
                        : `translate(${spot.x + 16}, ${spot.y - 12})`
                    }
                    className="transition-opacity duration-200 pointer-events-none"
                  >
                    <rect
                      rx={6}
                      ry={6}
                      width={labelWidth}
                      height={24}
                      fill={isActive ? "#0F172A" : "rgba(255,255,255,0.96)"}
                      stroke={isActive ? "#22C55E" : "rgba(0,0,0,0.18)"}
                      strokeWidth={2}
                      filter="drop-shadow(0 2px 6px rgba(0,0,0,0.2))"
                    />
                    <text
                      x={9}
                      y={16}
                      fontSize={11}
                      fontWeight={isActive ? "700" : "600"}
                      fill={isActive ? "#4ADE80" : "#1E293B"}
                      fontFamily="system-ui, sans-serif"
                      letterSpacing="0.2px"
                    >
                      {spot.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>
      )}
    </svg>
  );
}
