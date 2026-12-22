import fs from "node:fs";
import path from "node:path";
import type { Model3DRecord } from "./model3d-types";

// Mismo esquema que los pedidos: un índice JSON local y una carpeta por modelo
// con la foto, el mapa de profundidad y el mapa de capas.
const STORE_FILE = path.resolve(process.cwd(), ".models-store.json");
const UPLOADS_DIR = path.resolve(process.cwd(), ".uploads", "models");

const SAFE_ID = /^[a-zA-Z0-9-]{8,64}$/;
const SAFE_FILE = /^(image\.(jpg|png|webp)|depth\.png|zones\.png)$/;

function localUrl(id: string, file: string) {
  return `/api/modelos/${encodeURIComponent(id)}/${encodeURIComponent(file)}`;
}

export function getStoredModels(): Model3DRecord[] {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf-8"));
      if (Array.isArray(parsed)) {
        // Registros antiguos guardaban solo el nombre de archivo.
        return (parsed as Model3DRecord[]).map((m) => {
          const files = { ...m.files };
          for (const k of ["image", "depth", "zones"] as const) {
            if (files[k] && !files[k].startsWith("/") && !files[k].startsWith("http")) {
              files[k] = localUrl(m.id, files[k]);
            }
          }
          return { ...m, files };
        });
      }
    }
  } catch (err) {
    console.warn("[ModelsStorage] Read error:", err);
  }
  return [];
}

function writeModels(list: Model3DRecord[]) {
  fs.writeFileSync(STORE_FILE, JSON.stringify(list, null, 2), "utf-8");
}

export function upsertStoredModel(model: Model3DRecord) {
  const list = getStoredModels();
  const idx = list.findIndex((m) => m.id === model.id);
  if (idx >= 0) list[idx] = model;
  else list.unshift(model);
  writeModels(list);
  return model;
}

export function deleteStoredModel(id: string) {
  if (!SAFE_ID.test(id)) return false;
  const list = getStoredModels();
  const next = list.filter((m) => m.id !== id);
  writeModels(next);
  fs.rmSync(path.join(UPLOADS_DIR, id), { recursive: true, force: true });
  return next.length !== list.length;
}

/** Guarda el archivo ya decodificado y devuelve su URL local. */
export function saveModelFile(
  id: string,
  baseName: "image" | "depth" | "zones",
  file: { bytes: Uint8Array; fileName: string },
) {
  if (!SAFE_ID.test(id)) throw new Error("Identificador de modelo inválido");
  const dir = path.join(UPLOADS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  if (baseName === "image") {
    for (const old of ["image.jpg", "image.png", "image.webp"]) {
      fs.rmSync(path.join(dir, old), { force: true });
    }
  }
  fs.writeFileSync(path.join(dir, file.fileName), file.bytes);
  return localUrl(id, file.fileName);
}

export function readModelFile(id: string, file: string) {
  if (!SAFE_ID.test(id) || !SAFE_FILE.test(file)) return null;
  const full = path.join(UPLOADS_DIR, id, file);
  if (!fs.existsSync(full)) return null;
  const ext = path.extname(file).slice(1);
  const type = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  return { body: fs.readFileSync(full), type };
}
