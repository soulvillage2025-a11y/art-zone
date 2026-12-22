import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getRequest } from "@tanstack/react-start/server";
import type { Model3DRecord } from "./model3d-types";

/**
 * Dónde viven los modelos 3D:
 * - "supabase": todo en el bucket público "buddha-models" de Supabase Storage
 *   (`<id>/model.json` con los datos + la foto y los mapas). No necesita tablas
 *   ni migraciones: el servidor usa la clave de servicio y crea el bucket si falta.
 * - "local": .models-store.json + carpeta .uploads/ (desarrollo).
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
const MAX_BYTES = 12 * 1024 * 1024;
const MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "application/json"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  if (!v)
    throw new Error(`Falta la variable ${name} en el servidor. Conecta Supabase en Lovable Cloud.`);
  return v;
}

function makeClient(key: string, token?: string): SupabaseClient {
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

/** Cliente con la clave de servicio (solo servidor): lee y escribe el bucket. */
function serviceClient() {
  return makeClient(env("SUPABASE_SERVICE_ROLE_KEY"));
}

let bucketReady: Promise<void> | null = null;

/** Crea el bucket público la primera vez (o le habilita JSON si ya existía). */
function ensureBucket(sb: SupabaseClient) {
  bucketReady ??= (async () => {
    const { data } = await sb.storage.getBucket(BUCKET);
    const options = { public: true, fileSizeLimit: MAX_BYTES, allowedMimeTypes: MIME_TYPES };
    if (!data) {
      const { error } = await sb.storage.createBucket(BUCKET, options);
      if (error && !/already exists/i.test(error.message)) {
        throw new Error(`No se pudo crear el almacenamiento de modelos: ${error.message}`);
      }
      return;
    }
    const allowed = data.allowed_mime_types;
    if (!data.public || (allowed && !allowed.includes("application/json"))) {
      await sb.storage.updateBucket(BUCKET, options);
    }
  })().catch((err) => {
    bucketReady = null;
    throw err;
  });
  return bucketReady;
}

async function readRecord(sb: SupabaseClient, id: string): Promise<Model3DRecord | null> {
  const { data, error } = await sb.storage.from(BUCKET).download(`${id}/model.json`);
  if (error || !data) return null;
  try {
    return JSON.parse(await data.text()) as Model3DRecord;
  } catch {
    return null;
  }
}

export function supabaseStore(sb: SupabaseClient): ModelStore {
  return {
    kind: "supabase",
    async list({ drafts }) {
      await ensureBucket(sb);
      const { data, error } = await sb.storage.from(BUCKET).list("", { limit: 1000 });
      if (error) throw new Error(`No se pudieron leer los modelos: ${error.message}`);
      const ids = (data ?? []).map((o) => o.name).filter((n) => UUID.test(n));
      const records = (await Promise.all(ids.map((id) => readRecord(sb, id)))).filter(
        (m): m is Model3DRecord => Boolean(m) && (drafts || Boolean(m?.published)),
      );
      return records.sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    async get(id) {
      if (!UUID.test(id)) return null;
      await ensureBucket(sb);
      return readRecord(sb, id);
    },
    async upsert(record) {
      await ensureBucket(sb);
      const body = new Blob([JSON.stringify(record)], { type: "application/json" });
      const { error } = await sb.storage.from(BUCKET).upload(`${record.id}/model.json`, body, {
        contentType: "application/json",
        cacheControl: "0",
        upsert: true,
      });
      if (error) throw new Error(`No se pudo guardar el modelo: ${error.message}`);
      return record;
    },
    async remove(id) {
      if (!UUID.test(id)) return;
      const { data: objects } = await sb.storage.from(BUCKET).list(id);
      if (objects?.length) {
        const { error } = await sb.storage
          .from(BUCKET)
          .remove(objects.map((o) => `${id}/${o.name}`));
        if (error) throw new Error(`No se pudo eliminar: ${error.message}`);
      }
    },
    async saveFile(id, kind, dataUrl) {
      await ensureBucket(sb);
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

/** Lectura pública: solo se exponen modelos publicados (catálogo, ficha, pedidos). */
export async function publicModelStore(): Promise<ModelStore> {
  if (storageKind() === "local") return localStore();
  const store = supabaseStore(serviceClient());
  return { ...store, list: () => store.list({ drafts: false }) };
}

/** Prefijo que el admin usa para saber que debe pedir el código del taller. */
export const CODE_REQUIRED = "CODIGO_TALLER:";

async function hasWorkshopSession(token: string) {
  if (token.split(".").length !== 3) return false;
  const sb = makeClient(env("SUPABASE_PUBLISHABLE_KEY"), token);
  const { data: claims, error } = await sb.auth.getClaims(token);
  const userId = claims?.claims?.sub;
  if (error || !userId) return false;
  const [admin, operador] = await Promise.all([
    sb.rpc("has_role", { _user_id: userId, _role: "admin" }),
    sb.rpc("has_role", { _user_id: userId, _role: "operador" }),
  ]);
  return Boolean(admin.data || operador.data);
}

/**
 * Escritura del taller (subir, editar, publicar, borrar). Se permite con:
 * - una sesión de Supabase con rol admin u operador, o
 * - el código del taller (variable TALLER_ACCESS_CODE) enviado por el admin.
 * Si TALLER_ACCESS_CODE no está configurado, el acceso directo del taller basta,
 * igual que en el resto del panel.
 */
export async function adminModelStore(): Promise<ModelStore> {
  if (storageKind() === "local") return localStore();

  const headers = getRequest().headers;
  const auth = headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const expected = process.env["TALLER_ACCESS_CODE"];

  if (expected) {
    const sent = headers.get("x-taller-code") ?? "";
    const ok = sent === expected || (token ? await hasWorkshopSession(token) : false);
    if (!ok) {
      throw new Error(
        `${CODE_REQUIRED} Escribe el código del taller para gestionar los modelos 3D.`,
      );
    }
  }
  return supabaseStore(serviceClient());
}
