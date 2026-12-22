import type { Finish } from "./telopinto";

/** Una capa (zona pintable) detectada sobre la imagen del Buda. */
export type Model3DZone = {
  zone_key: string;
  zone_name: string;
  /** Valor guardado en el canal R del mapa de capas (0..MAX_ZONES-1). */
  index: number;
  /** Color promedio de la capa en la foto (estado "sin pintar"). */
  default_hex: string;
  /** Color sugerido por el taller para el botón "colores de taller". */
  original_hex: string;
  original_color_name: string;
  original_finish: Finish;
};

export type Model3DFiles = {
  image: string;
  depth: string;
  zones: string;
};

export type Model3DRecord = {
  id: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  base_price: number;
  production_days: number;
  published: boolean;
  /** Tamaño en px de los mapas de profundidad y capas. */
  map_width: number;
  map_height: number;
  /** Relieve del modelo respecto al ancho (0.1 – 0.8). */
  depth_scale: number;
  zones: Model3DZone[];
  files: Model3DFiles;
  created_at: string;
  updated_at: string;
};

/** Datos que el visor 3D necesita para construir la malla. */
export type Model3DAssets = {
  imageUrl: string;
  depthUrl: string;
  zonesUrl: string;
  mapWidth: number;
  mapHeight: number;
  depthScale: number;
  zones: Array<Pick<Model3DZone, "zone_key" | "index" | "default_hex">>;
};

export const MAX_ZONES = 12;
/** Valor del canal R que marca "fuera de la figura" en el mapa de capas. */
export const BACKGROUND_LABEL = 255;

export function modelFileUrl(id: string, file: string, version?: string) {
  const base = `/api/modelos/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;
  return version ? `${base}?v=${encodeURIComponent(version)}` : base;
}

export function toModelAssets(m: Model3DRecord): Model3DAssets {
  const v = m.updated_at;
  return {
    imageUrl: modelFileUrl(m.id, m.files.image, v),
    depthUrl: modelFileUrl(m.id, m.files.depth, v),
    zonesUrl: modelFileUrl(m.id, m.files.zones, v),
    mapWidth: m.map_width,
    mapHeight: m.map_height,
    depthScale: m.depth_scale,
    zones: m.zones.map((z) => ({
      zone_key: z.zone_key,
      index: z.index,
      default_hex: z.default_hex,
    })),
  };
}
