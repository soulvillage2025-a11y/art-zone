import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { MAX_ZONES, type Model3DRecord } from "./model3d-types";

const finishEnum = z.enum(["Original", "Mate", "Brillante", "Metálico"]);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const zoneSchema = z.object({
  zone_key: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  zone_name: z.string().trim().min(1).max(80),
  index: z
    .number()
    .int()
    .min(0)
    .max(MAX_ZONES - 1),
  default_hex: hex,
  original_hex: hex,
  original_color_name: z.string().trim().max(80),
  original_finish: finishEnum,
});

const dataUrl = z.string().max(16 * 1024 * 1024);

const saveSchema = z.object({
  id: z
    .string()
    .regex(/^[a-zA-Z0-9-]{8,64}$/)
    .optional(),
  name: z.string().trim().min(2).max(100),
  category: z.string().trim().min(1).max(60).default("Figuras"),
  description: z.string().trim().max(1000).default(""),
  base_price: z.number().int().min(0).max(100_000_000),
  production_days: z.number().int().min(1).max(120),
  published: z.boolean(),
  map_width: z.number().int().min(16).max(2048),
  map_height: z.number().int().min(16).max(2048),
  depth_scale: z.number().min(0.05).max(1),
  zones: z.array(zoneSchema).min(1).max(MAX_ZONES),
  // Solo se envían cuando cambian (al crear siempre).
  image: dataUrl.optional(),
  depth: dataUrl.optional(),
  zonesMap: dataUrl.optional(),
});

/** Clave de localStorage donde el admin guarda el código del taller. */
export const TALLER_CODE_KEY = "telopinto_taller_code";

// Envía el código del taller (si el admin lo escribió) en las operaciones de escritura.
const attachTallerCode = createMiddleware({ type: "function" }).client(async ({ next }) => {
  const code = typeof window !== "undefined" ? localStorage.getItem(TALLER_CODE_KEY) : null;
  return next({ headers: code ? { "x-taller-code": code } : {} });
});

function slugify(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
}

/** Modo de almacenamiento, para que el admin sepa si necesita sesión de Supabase. */
export const getModels3DMode = createServerFn({ method: "GET" }).handler(async () => {
  const { storageKind } = await import("./model3d-backend.server");
  return { storage: storageKind() };
});

/** Modelos publicados (lectura pública), para la ficha de pedidos del panel. */
export const listPublishedModels3D = createServerFn({ method: "GET" }).handler(async () => {
  const { publicModelStore } = await import("./model3d-backend.server");
  const store = await publicModelStore();
  return store.list({ drafts: false });
});

/** Todos los modelos, incluidos borradores (solo taller). */
export const listModels3D = createServerFn({ method: "POST" })
  .middleware([attachTallerCode])
  .handler(async () => {
    const { adminModelStore } = await import("./model3d-backend.server");
    const store = await adminModelStore();
    return store.list({ drafts: true });
  });

export const saveModel3D = createServerFn({ method: "POST" })
  .middleware([attachTallerCode])
  .inputValidator((input: unknown) => saveSchema.parse(input))
  .handler(async ({ data }) => {
    const { adminModelStore } = await import("./model3d-backend.server");
    const store = await adminModelStore();
    const existing = data.id ? await store.get(data.id) : null;
    if (data.id && !existing) throw new Error("El modelo ya no existe");
    if (!existing && (!data.image || !data.depth || !data.zonesMap)) {
      throw new Error("Falta la imagen o los mapas generados del modelo");
    }

    const keys = new Set(data.zones.map((z) => z.zone_key));
    const indexes = new Set(data.zones.map((z) => z.index));
    if (keys.size !== data.zones.length || indexes.size !== data.zones.length) {
      throw new Error("Hay capas repetidas");
    }

    const id = existing?.id ?? crypto.randomUUID();
    const files = { ...(existing?.files ?? { image: "", depth: "", zones: "" }) };
    if (data.image) files.image = await store.saveFile(id, "image", data.image);
    if (data.depth) files.depth = await store.saveFile(id, "depth", data.depth);
    if (data.zonesMap) files.zones = await store.saveFile(id, "zones", data.zonesMap);

    const now = new Date().toISOString();
    const record: Model3DRecord = {
      id,
      slug: existing?.slug ?? `${slugify(data.name) || "buda"}-${id.slice(0, 6)}`,
      name: data.name,
      category: data.category,
      description: data.description,
      base_price: data.base_price,
      production_days: data.production_days,
      published: data.published,
      map_width: data.map_width,
      map_height: data.map_height,
      depth_scale: data.depth_scale,
      zones: [...data.zones].sort((a, b) => a.index - b.index),
      files,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };
    return store.upsert(record);
  });

export const setModel3DPublished = createServerFn({ method: "POST" })
  .middleware([attachTallerCode])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string(), published: z.boolean() }).parse(input),
  )
  .handler(async ({ data }) => {
    const { adminModelStore } = await import("./model3d-backend.server");
    const store = await adminModelStore();
    const model = await store.get(data.id);
    if (!model) throw new Error("Modelo no encontrado");
    return store.upsert({
      ...model,
      published: data.published,
      updated_at: new Date().toISOString(),
    });
  });

export const deleteModel3D = createServerFn({ method: "POST" })
  .middleware([attachTallerCode])
  .inputValidator((input: unknown) => z.object({ id: z.string() }).parse(input))
  .handler(async ({ data }) => {
    const { adminModelStore } = await import("./model3d-backend.server");
    const store = await adminModelStore();
    await store.remove(data.id);
    return { ok: true };
  });
