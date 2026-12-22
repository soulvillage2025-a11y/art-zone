import fs from "node:fs";
import path from "node:path";
import type { Model3DRecord } from "./model3d-types";

// Mismo esquema que los pedidos: un índice JSON local y una carpeta por modelo
// con la foto, el mapa de profundidad y el mapa de capas.
const STORE_FILE = path.resolve(process.cwd(), ".models-store.json");
const UPLOADS_DIR = path.resolve(process.cwd(), ".uploads", "models");

const SAFE_ID = /^[a-zA-Z0-9-]{8,64}$/;
const SAFE_FILE = /^(image\.(jpg|png|webp)|depth\.png|zones\.png)$/;

export function getStoredModels(): Model3DRecord[] {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_FILE, "utf-8"));
      if (Array.isArray(parsed)) return parsed as Model3DRecord[];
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

const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Guarda un data URL como archivo del modelo y devuelve el nombre de archivo. */
export function saveModelFile(id: string, baseName: "image" | "depth" | "zones", dataUrl: string) {
  if (!SAFE_ID.test(id)) throw new Error("Identificador de modelo inválido");
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) throw new Error(`Archivo ${baseName} inválido`);
  const ext = MIME_EXT[match[1]!];
  if (!ext) throw new Error(`Archivo ${baseName} inválido`);
  if (baseName !== "image" && ext !== "png") throw new Error(`El mapa ${baseName} debe ser PNG`);
  const buffer = Buffer.from(match[2]!, "base64");
  if (buffer.byteLength > 12 * 1024 * 1024) throw new Error("La imagen supera 12 MB");

  const dir = path.join(UPLOADS_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  if (baseName === "image") {
    for (const old of ["image.jpg", "image.png", "image.webp"]) {
      fs.rmSync(path.join(dir, old), { force: true });
    }
  }
  const fileName = `${baseName}.${ext}`;
  fs.writeFileSync(path.join(dir, fileName), buffer);
  return fileName;
}

export function readModelFile(id: string, file: string) {
  if (!SAFE_ID.test(id) || !SAFE_FILE.test(file)) return null;
  const full = path.join(UPLOADS_DIR, id, file);
  if (!fs.existsSync(full)) return null;
  const ext = path.extname(file).slice(1);
  const type = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  return { body: fs.readFileSync(full), type };
}
