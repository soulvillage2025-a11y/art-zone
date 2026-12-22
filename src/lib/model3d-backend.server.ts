import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRequest } from "@tanstack/react-start/server";
import type { Model3DRecord } from "./model3d-types";

/**
 * Dónde viven los modelos 3D:
 * - "supabase": tabla public.buddha_models + bucket público "buddha-models" (producción).
 * - "local": .models-store.json + carpeta .uploads/ (desarrollo sin cuenta de Supabase).
 * Se fuerza con MODELS3D_STORAGE; por defecto local en `vite dev` y Supabase en el build.
 */
export type StorageKind = "local" | "supabase";

export function storageKind(): StorageKind {
  const forced = process.env["MODELS3D_STORAGE"];
  if (forced === "local" || forced === "supabase") return forced;
  // En Cloudflare Workers no hay disco: siempre Supabase, aunque el build sea de desarrollo.
  const onWorkers =
    typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
  if (onWorkers) return "supabase";
  return import.meta.env.DEV ? "local" : "supabase";
}

export type FileKind = "image" | "depth" | "zones";

export type ModelStore = {
  kind: StorageKind;
  list(opts: { drafts: boolean }): Promise<Model3DRecord[]>;
  get(id: string): Promise<Model3DRecord | null>;
  upsert(record: Model3DRecord): Promise<Model3DRecord>;
  remove(id: string): Promise<void>;
  /** Guarda un data URL y devuelve la URL pública del archivo. */
  saveFile(id: string, kind: FileKind, dataUrl: string): Promise<string>;
};

const BUCKET = "buddha-models";
const TABLE = "buddha_models";
const MAX_BYTES = 12 * 1024 * 1024;

export function decodeDataUrl(kind: FileKind, dataUrl: string) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) throw new Error(`Archivo ${kind} inválido`);
  const mime = match[1]!;
  const ext = mime === "image/jpeg" ? "jpg" : mime.slice(6);
  if (kind !== "image" && ext !== "png") throw new Error(`El mapa ${kind} debe ser PNG`);
  const binary = atob(match[2]!);
  if (binary.length > MAX_BYTES) throw new Error("La imagen supera 12 MB");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, mime, ext, fileName: `${kind}.${ext}` };
}

// ------------------------------------------------------------------ Supabase

function env(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable ${name}. Conecta Supabase en Lovable Cloud.`);
  return v;
}

/** Cliente con la clave pública; si hay token, actúa como ese usuario (aplica RLS). */
function supabaseClient(token?: string): SupabaseClient {
  const key = env("SUPABASE_PUBLISHABLE_KEY");
  return createClient(env("SUPABASE_URL"), key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (token) h.set("Authorization", `Bearer ${token}`);
        else if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`)
          h.delete("Authorization");
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

function rowToRecord(row: Record<string, unknown>): Model3DRecord {
  return {
    id: String(row["id"]),
    slug: String(row["slug"]),
    name: String(row["name"]),
    category: String(row["category"]),
    description: String(row["description"] ?? ""),
    base_price: Number(row["base_price"]),
    production_days: Number(row["production_days"]),
    published: Boolean(row["published"]),
    map_width: Number(row["map_width"]),
    map_height: Number(row["map_height"]),
    depth_scale: Number(row["depth_scale"]),
    zones: (row["zones"] ?? []) as Model3DRecord["zones"],
    files: (row["files"] ?? { image: "", depth: "", zones: "" }) as Model3DRecord["files"],
    created_at: String(row["created_at"]),
    updated_at: String(row["updated_at"]),
  };
}

function supabaseStore(sb: SupabaseClient): ModelStore {
  return {
    kind: "supabase",
    async list({ drafts }) {
      let q = sb.from(TABLE).select("*").order("created_at", { ascending: false });
      if (!drafts) q = q.eq("published", true);
      const { data, error } = await q;
      if (error) throw new Error(`No se pudieron leer los modelos: ${error.message}`);
      return (data ?? []).map(rowToRecord);
    },
    async get(id) {
      const { data, error } = await sb.from(TABLE).select("*").eq("id", id).maybeSingle();
      if (error) throw new Error(error.message);
      return data ? rowToRecord(data) : null;
    },
    async upsert(record) {
      const { data, error } = await sb.from(TABLE).upsert(record).select("*").single();
      if (error) throw new Error(`No se pudo guardar el modelo: ${error.message}`);
      return rowToRecord(data);
    },
    async remove(id) {
      const { data: objects } = await sb.storage.from(BUCKET).list(id);
      if (objects?.length) {
        await sb.storage.from(BUCKET).remove(objects.map((o) => `${id}/${o.name}`));
      }
      const { error } = await sb.from(TABLE).delete().eq("id", id);
      if (error) throw new Error(`No se pudo eliminar: ${error.message}`);
    },
    async saveFile(id, kind, dataUrl) {
      const file = decodeDataUrl(kind, dataUrl);
      const path = `${id}/${file.fileName}`;
      if (kind === "image") {
        const others = ["image.jpg", "image.png", "image.webp"].filter((f) => f !== file.fileName);
        await sb.storage.from(BUCKET).remove(others.map((f) => `${id}/${f}`));
      }
      const { error } = await sb.storage.from(BUCKET).upload(path, file.bytes, {
        contentType: file.mime,
        cacheControl: "31536000",
        upsert: true,
      });
      if (error) throw new Error(`No se pudo subir ${kind}: ${error.message}`);
      return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
    },
  };
}

// ------------------------------------------------------------------ local

async function localStore(): Promise<ModelStore> {
  const local = await import("./model3d-storage.server");
  return {
    kind: "local",
    async list({ drafts }) {
      const all = local.getStoredModels();
      return drafts ? all : all.filter((m) => m.published);
    },
    async get(id) {
      return local.getStoredModels().find((m) => m.id === id) ?? null;
    },
    async upsert(record) {
      return local.upsertStoredModel(record);
    },
    async remove(id) {
      local.deleteStoredModel(id);
    },
    async saveFile(id, kind, dataUrl) {
      return local.saveModelFile(id, kind, decodeDataUrl(kind, dataUrl));
    },
  };
}

// ------------------------------------------------------------------ acceso

/** Lectura pública: solo modelos publicados (catálogo, ficha, pedidos). */
export async function publicModelStore(): Promise<ModelStore> {
  return storageKind() === "local" ? localStore() : supabaseStore(supabaseClient());
}

export const NOT_AUTHORIZED =
  "Inicia sesión con una cuenta del taller (rol admin u operador) para gestionar los modelos 3D.";

/**
 * Escritura del taller. En Supabase exige la sesión del usuario y rol admin u
 * operador; además las políticas RLS de la tabla y del bucket lo vuelven a exigir.
 */
export async function adminModelStore(): Promise<ModelStore> {
  if (storageKind() === "local") return localStore();

  const auth = getRequest().headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (token.split(".").length !== 3) throw new Error(NOT_AUTHORIZED);

  const sb = supabaseClient(token);
  const { data: claims, error } = await sb.auth.getClaims(token);
  const userId = claims?.claims?.sub;
  if (error || !userId) throw new Error(NOT_AUTHORIZED);

  const [admin, operador] = await Promise.all([
    sb.rpc("has_role", { _user_id: userId, _role: "admin" }),
    sb.rpc("has_role", { _user_id: userId, _role: "operador" }),
  ]);
  if (!admin.data && !operador.data) throw new Error(NOT_AUTHORIZED);
  return supabaseStore(sb);
}
