/**
 * Generador de modelos 3D a partir de una foto (corre en el navegador del admin).
 *
 * 1. Recorta la figura del fondo (alfa del PNG, o color de fondo detectado en los bordes).
 * 2. Construye un mapa de profundidad "inflando" la silueta (transformada de distancia)
 *    y sumando el relieve fino de la talla a partir de la luminosidad.
 * 3. Separa la figura en capas pintables agrupando colores (k-means en espacio Lab),
 *    limpia el ruido y fusiona islas pequeñas con su vecina.
 *
 * El visor 3D convierte el mapa de profundidad en una malla cerrada (frente + espalda)
 * y usa el mapa de capas para saber qué zona se pinta o se selecciona con el clic.
 */
import { BACKGROUND_LABEL, MAX_ZONES } from "./model3d-types";

export type ModelData = {
  /** Foto a mostrar sobre la malla. */
  image: HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  /** Profundidad 0..1 por píxel del mapa (0 fuera de la figura). */
  depth: Float32Array;
  /** Índice de capa por píxel, BACKGROUND_LABEL fuera de la figura. */
  labels: Uint8Array;
  depthScale: number;
};

export type GenerateOptions = {
  /** Sensibilidad para separar figura y fondo (5–60). */
  threshold: number;
  /** Cantidad de capas a detectar (2–MAX_ZONES). */
  zoneCount: number;
  /** Intensidad del relieve fino de la talla (0–1). */
  detail: number;
  /** Lado máximo de los mapas en píxeles. */
  mapSize?: number;
};

export type GenerateResult = {
  width: number;
  height: number;
  depth: Float32Array;
  labels: Uint8Array;
  /** Color promedio (hex) de cada índice de capa presente. */
  zoneColors: Map<number, string>;
  coverage: number;
};

// ---------------------------------------------------------------- utilidades

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("No se pudo leer la imagen"));
    img.src = src;
  });
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("No se pudo leer el archivo"));
    reader.readAsDataURL(file);
  });
}

function sourceSize(img: HTMLImageElement | HTMLCanvasElement) {
  return img instanceof HTMLImageElement
    ? { w: img.naturalWidth, h: img.naturalHeight }
    : { w: img.width, h: img.height };
}

export function drawScaled(img: HTMLImageElement | HTMLCanvasElement, maxSide: number) {
  const { w, h } = sourceSize(img);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, cw, ch);
  return { canvas, ctx, width: cw, height: ch };
}

/** Foto final que se guarda (JPEG, máx. 1600 px). */
export function encodeDisplayImage(img: HTMLImageElement | HTMLCanvasElement) {
  const { canvas, ctx, width, height } = drawScaled(img, 1600);
  // Fondo blanco por si el PNG trae transparencia (el JPEG no la admite).
  const copy = document.createElement("canvas");
  copy.width = width;
  copy.height = height;
  const c2 = copy.getContext("2d")!;
  c2.fillStyle = "#ffffff";
  c2.fillRect(0, 0, width, height);
  c2.drawImage(canvas, 0, 0);
  void ctx;
  return copy.toDataURL("image/jpeg", 0.9);
}

export function hexFromRgb(r: number, g: number, b: number) {
  const h = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function srgbToLinear(c: number) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = srgbToLinear(r);
  const G = srgbToLinear(g);
  const B = srgbToLinear(b);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// ---------------------------------------------------------------- máscara

function borderMedian(data: Uint8ClampedArray, w: number, h: number) {
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const push = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    rs.push(data[i]!);
    gs.push(data[i + 1]!);
    bs.push(data[i + 2]!);
  };
  const band = Math.max(1, Math.round(Math.min(w, h) * 0.02));
  for (let x = 0; x < w; x++)
    for (let k = 0; k < band; k++) {
      push(x, k);
      push(x, h - 1 - k);
    }
  for (let y = 0; y < h; y++)
    for (let k = 0; k < band; k++) {
      push(k, y);
      push(w - 1 - k, y);
    }
  const med = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1] ?? 0;
  return [med(rs), med(gs), med(bs)] as const;
}

function morph(mask: Uint8Array, w: number, h: number, dilate: boolean) {
  // dilatar: 1 si algún vecino es 1. erosionar: 0 si algún vecino es 0 (o borde).
  const target = dilate ? 1 : 0;
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let hit = false;
      search: for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          const m = yy < 0 || yy >= h || xx < 0 || xx >= w ? 0 : mask[yy * w + xx]!;
          if (m === target) {
            hit = true;
            break search;
          }
        }
      }
      out[y * w + x] = hit ? target : 1 - target;
    }
  }
  return out;
}

function largestComponent(mask: Uint8Array, w: number, h: number) {
  const comp = new Int32Array(mask.length).fill(-1);
  const stack: number[] = [];
  let best = -1;
  let bestSize = 0;
  let id = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]! || comp[i] !== -1) continue;
    let size = 0;
    stack.push(i);
    comp[i] = id;
    while (stack.length) {
      const p = stack.pop()!;
      size++;
      const x = p % w;
      const y = (p - x) / w;
      const nb = [
        x > 0 ? p - 1 : -1,
        x < w - 1 ? p + 1 : -1,
        y > 0 ? p - w : -1,
        y < h - 1 ? p + w : -1,
      ];
      for (const q of nb) {
        if (q >= 0 && mask[q]! && comp[q]! === -1) {
          comp[q] = id;
          stack.push(q);
        }
      }
    }
    if (size > bestSize) {
      bestSize = size;
      best = id;
    }
    id++;
  }
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = comp[i]! === best ? 1 : 0;
  return out;
}

function fillHoles(mask: Uint8Array, w: number, h: number) {
  const outside = new Uint8Array(mask.length);
  const stack: number[] = [];
  const seed = (p: number) => {
    if (!mask[p]! && !outside[p]!) {
      outside[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  while (stack.length) {
    const p = stack.pop()!;
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0) seed(p - 1);
    if (x < w - 1) seed(p + 1);
    if (y > 0) seed(p - w);
    if (y < h - 1) seed(p + w);
  }
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) out[i] = outside[i]! ? 0 : 1;
  return out;
}

function computeMask(data: Uint8ClampedArray, w: number, h: number, threshold: number) {
  const n = w * h;
  let mask = new Uint8Array(n);
  let transparent = 0;
  for (let i = 0; i < n; i++) if (data[i * 4 + 3]! < 128) transparent++;

  if (transparent > n * 0.02) {
    for (let i = 0; i < n; i++) mask[i] = data[i * 4 + 3]! >= 128 ? 1 : 0;
  } else {
    const [br, bg, bb] = borderMedian(data, w, h);
    const bgLab = rgbToLab(br, bg, bb);
    for (let i = 0; i < n; i++) {
      const lab = rgbToLab(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
      const d = Math.hypot(lab[0] - bgLab[0], lab[1] - bgLab[1], lab[2] - bgLab[2]);
      mask[i] = d > threshold ? 1 : 0;
    }
  }
  // cerrar huecos finos, quitar motas, quedarse con la figura principal y rellenar
  mask = morph(morph(mask, w, h, true), w, h, false);
  mask = morph(morph(mask, w, h, false), w, h, true);
  mask = largestComponent(mask, w, h);
  return fillHoles(mask, w, h);
}

// ---------------------------------------------------------------- profundidad

function distanceTransform(mask: Uint8Array, w: number, h: number) {
  const INF = 1e9;
  const d = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) d[i] = mask[i]! ? INF : 0;
  const a = 1;
  const b = Math.SQRT2;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]!) continue;
      let v = d[i]!;
      if (x > 0) v = Math.min(v, d[i - 1]! + a);
      if (y > 0) {
        v = Math.min(v, d[i - w]! + a);
        if (x > 0) v = Math.min(v, d[i - w - 1]! + b);
        if (x < w - 1) v = Math.min(v, d[i - w + 1]! + b);
      } else v = Math.min(v, a);
      if (x === 0 || x === w - 1) v = Math.min(v, a);
      d[i] = v;
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]!) continue;
      let v = d[i]!;
      if (x < w - 1) v = Math.min(v, d[i + 1]! + a);
      if (y < h - 1) {
        v = Math.min(v, d[i + w]! + a);
        if (x < w - 1) v = Math.min(v, d[i + w + 1]! + b);
        if (x > 0) v = Math.min(v, d[i + w - 1]! + b);
      } else v = Math.min(v, a);
      d[i] = v;
    }
  return d;
}

function boxBlur(src: Float32Array, w: number, h: number, r: number, mask?: Uint8Array) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= w) continue;
        const j = y * w + xx;
        if (mask && !mask[j]!) continue;
        s += src[j]!;
        c++;
      }
      tmp[y * w + x] = c ? s / c : 0;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      let c = 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= h) continue;
        const j = yy * w + x;
        if (mask && !mask[j]!) continue;
        s += tmp[j]!;
        c++;
      }
      out[y * w + x] = c ? s / c : 0;
    }
  return out;
}

function computeDepth(
  data: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  detail: number,
) {
  const dist = distanceTransform(mask, w, h);
  let dmax = 0;
  for (let i = 0; i < dist.length; i++) dmax = Math.max(dmax, dist[i]!);
  dmax = Math.max(dmax, 1);

  const luma = new Float32Array(w * h);
  for (let i = 0; i < luma.length; i++)
    luma[i] = (0.2126 * data[i * 4]! + 0.7152 * data[i * 4 + 1]! + 0.0722 * data[i * 4 + 2]!) / 255;
  const lumaBlur = boxBlur(luma, w, h, Math.max(2, Math.round(Math.min(w, h) / 60)), mask);

  const depth = new Float32Array(w * h);
  for (let i = 0; i < depth.length; i++) {
    if (!mask[i]!) continue;
    // Perfil redondeado: el borde queda en 0 y el centro sube como un volumen.
    const t = Math.min(1, Math.max(0, (dist[i]! - 1) / dmax));
    const body = Math.sqrt(1 - (1 - t) * (1 - t));
    const relief = (luma[i]! - lumaBlur[i]!) * detail * 0.9;
    depth[i] = Math.max(0, body * 0.85 + relief * Math.min(1, t * 6));
  }
  const smooth = boxBlur(depth, w, h, 1, mask);
  let max = 0;
  for (let i = 0; i < smooth.length; i++) if (mask[i]!) max = Math.max(max, smooth[i]!);
  for (let i = 0; i < smooth.length; i++) {
    if (!mask[i]!) {
      smooth[i] = 0;
      continue;
    }
    // Forzar el borde de la silueta a 0 para que frente y espalda se unan.
    const edge = dist[i]! <= 1 ? 0 : 1;
    smooth[i] = edge * Math.min(1, smooth[i]! / Math.max(max, 1e-6));
  }
  return smooth;
}

// ---------------------------------------------------------------- capas

function kmeans(points: Float32Array, dims: number, k: number, iterations = 18) {
  const n = points.length / dims;
  const centers = new Float32Array(k * dims);
  // k-means++
  const first = Math.floor(Math.random() * n);
  for (let d = 0; d < dims; d++) centers[d] = points[first * dims + d]!;
  const dist2 = new Float32Array(n).fill(Infinity);
  for (let c = 1; c < k; c++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let d = 0; d < dims; d++) {
        const v = points[i * dims + d]! - centers[(c - 1) * dims + d]!;
        s += v * v;
      }
      dist2[i] = Math.min(dist2[i]!, s);
      sum += dist2[i]!;
    }
    let r = Math.random() * sum;
    let pick = 0;
    for (let i = 0; i < n; i++) {
      r -= dist2[i]!;
      if (r <= 0) {
        pick = i;
        break;
      }
    }
    for (let d = 0; d < dims; d++) centers[c * dims + d] = points[pick * dims + d]!;
  }
  const assign = new Int32Array(n);
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let c = 0; c < k; c++) {
        let s = 0;
        for (let d = 0; d < dims; d++) {
          const v = points[i * dims + d]! - centers[c * dims + d]!;
          s += v * v;
        }
        if (s < bestD) {
          bestD = s;
          best = c;
        }
      }
      assign[i] = best;
    }
    const sums = new Float64Array(k * dims);
    const counts = new Int32Array(k);
    for (let i = 0; i < n; i++) {
      counts[assign[i]!]! += 1;
      for (let d = 0; d < dims; d++) sums[assign[i]! * dims + d]! += points[i * dims + d]!;
    }
    for (let c = 0; c < k; c++)
      if (counts[c]!)
        for (let d = 0; d < dims; d++) centers[c * dims + d] = sums[c * dims + d]! / counts[c]!;
  }
  return centers;
}

function modeFilter(labels: Uint8Array, w: number, h: number) {
  const out = new Uint8Array(labels);
  const counts = new Uint16Array(256);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (labels[i]! === BACKGROUND_LABEL) continue;
      const seen: number[] = [];
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const l = labels[yy * w + xx]!;
          if (l === BACKGROUND_LABEL) continue;
          if (!counts[l]!) seen.push(l);
          counts[l]! += 1;
        }
      let best = labels[i]!;
      let bestC = 0;
      for (const l of seen) {
        if (counts[l]! > bestC) {
          bestC = counts[l]!;
          best = l;
        }
        counts[l] = 0;
      }
      out[i] = best;
    }
  return out;
}

/** Fusiona islas pequeñas de una capa con la capa vecina más común. */
export function removeSmallIslands(labels: Uint8Array, w: number, h: number, minSize: number) {
  const out = new Uint8Array(labels);
  const seen = new Uint8Array(labels.length);
  const stack: number[] = [];
  const region: number[] = [];
  for (let i = 0; i < out.length; i++) {
    if (seen[i]! || out[i]! === BACKGROUND_LABEL) continue;
    const l = out[i]!;
    region.length = 0;
    stack.push(i);
    seen[i] = 1;
    const neighborCounts = new Map<number, number>();
    while (stack.length) {
      const p = stack.pop()!;
      region.push(p);
      const x = p % w;
      const y = (p - x) / w;
      const nb = [
        x > 0 ? p - 1 : -1,
        x < w - 1 ? p + 1 : -1,
        y > 0 ? p - w : -1,
        y < h - 1 ? p + w : -1,
      ];
      for (const q of nb) {
        if (q < 0) continue;
        const lq = out[q]!;
        if (lq === l) {
          if (!seen[q]!) {
            seen[q] = 1;
            stack.push(q);
          }
        } else if (lq !== BACKGROUND_LABEL) {
          neighborCounts.set(lq, (neighborCounts.get(lq) ?? 0) + 1);
        }
      }
    }
    if (region.length < minSize && neighborCounts.size) {
      let target = l;
      let best = 0;
      for (const [nl, c] of neighborCounts)
        if (c > best) {
          best = c;
          target = nl;
        }
      for (const p of region) out[p] = target;
    }
  }
  return out;
}

export function zoneAverageColors(data: Uint8ClampedArray, labels: Uint8Array) {
  const acc = new Map<number, [number, number, number, number]>();
  for (let i = 0; i < labels.length; i++) {
    const l = labels[i]!;
    if (l === BACKGROUND_LABEL) continue;
    const a = acc.get(l) ?? [0, 0, 0, 0];
    a[0] += data[i * 4]!;
    a[1] += data[i * 4 + 1]!;
    a[2] += data[i * 4 + 2]!;
    a[3]++;
    acc.set(l, a);
  }
  const out = new Map<number, string>();
  for (const [l, a] of acc) out.set(l, hexFromRgb(a[0]! / a[3]!, a[1]! / a[3]!, a[2]! / a[3]!));
  return out;
}

export function labelCounts(labels: Uint8Array) {
  const counts = new Map<number, number>();
  for (const l of labels) if (l !== BACKGROUND_LABEL) counts.set(l, (counts.get(l) ?? 0) + 1);
  return counts;
}

function computeLabels(data: Uint8ClampedArray, mask: Uint8Array, w: number, h: number, k: number) {
  const fg: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]!) fg.push(i);
  const labels = new Uint8Array(w * h).fill(BACKGROUND_LABEL);
  if (!fg.length) return labels;

  // Lab ponderado: la luminosidad pesa menos para que las sombras de la talla
  // no partan una misma zona en varias capas.
  const lw = 0.55;
  const feat = (i: number): [number, number, number] => {
    const [L, A, B] = rgbToLab(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!);
    return [L * lw, A, B];
  };
  const step = Math.max(1, Math.floor(fg.length / 7000));
  const sample: number[] = [];
  for (let j = 0; j < fg.length; j += step) sample.push(...feat(fg[j]!));
  const kk = Math.max(1, Math.min(k, MAX_ZONES, sample.length / 3));
  const centers = kmeans(Float32Array.from(sample), 3, kk);

  for (const i of fg) {
    const f = feat(i);
    let best = 0;
    let bestD = Infinity;
    for (let c = 0; c < kk; c++) {
      const d =
        (f[0]! - centers[c * 3]!) ** 2 +
        (f[1]! - centers[c * 3 + 1]!) ** 2 +
        (f[2]! - centers[c * 3 + 2]!) ** 2;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    labels[i] = best;
  }
  let out = modeFilter(modeFilter(labels, w, h), w, h);
  out = removeSmallIslands(out, w, h, Math.max(12, Math.round(fg.length * 0.004)));

  // Reordenar: la capa más grande queda como índice 0.
  const counts = [...labelCounts(out).entries()].sort((a, b) => b[1] - a[1]!);
  const remap = new Uint8Array(256).fill(BACKGROUND_LABEL);
  counts.forEach(([l], idx) => (remap[l] = idx));
  for (let i = 0; i < out.length; i++) if (out[i] !== BACKGROUND_LABEL) out[i] = remap[out[i]!]!;
  return out;
}

// ---------------------------------------------------------------- API

export function readPixels(img: HTMLImageElement | HTMLCanvasElement, mapSize: number) {
  const { ctx, width, height } = drawScaled(img, mapSize);
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
}

export function generateModel(
  img: HTMLImageElement | HTMLCanvasElement,
  opts: GenerateOptions,
): GenerateResult {
  const { data, width: w, height: h } = readPixels(img, opts.mapSize ?? 320);
  const mask = computeMask(data, w, h, opts.threshold);
  const depth = computeDepth(data, mask, w, h, opts.detail);
  const labels = computeLabels(data, mask, w, h, opts.zoneCount);
  let fg = 0;
  for (const m of mask) fg += m;
  return {
    width: w,
    height: h,
    depth,
    labels,
    zoneColors: zoneAverageColors(data, labels),
    coverage: fg / mask.length,
  };
}

export type BrushMode = "capa" | "agregar" | "borrar";

/**
 * Deja solo la pieza más grande de la figura: lo que el admin separó del Buda
 * con el pincel de borrar (restos de fondo) desaparece. Devuelve si cambió algo.
 */
export function keepLargestFigure(labels: Uint8Array, w: number, h: number) {
  const mask = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) mask[i] = labels[i] === BACKGROUND_LABEL ? 0 : 1;
  const keep = largestComponent(mask, w, h);
  let changed = false;
  for (let i = 0; i < labels.length; i++) {
    if (mask[i] && !keep[i]) {
      labels[i] = BACKGROUND_LABEL;
      changed = true;
    }
  }
  return changed;
}

/** Recalcula el relieve después de recortar o ampliar la silueta a mano. */
export function rebuildDepth(
  data: Uint8ClampedArray,
  labels: Uint8Array,
  w: number,
  h: number,
  detail: number,
) {
  const mask = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) mask[i] = labels[i] === BACKGROUND_LABEL ? 0 : 1;
  return computeDepth(data, mask, w, h, detail);
}

/**
 * Pincel circular sobre el mapa de capas:
 * - "capa": reasigna la capa activa solo dentro de la figura.
 * - "agregar": suma píxeles del fondo a la figura con la capa activa.
 * - "borrar": quita píxeles de la figura (pasan a ser fondo).
 */
export function paintLabels(
  labels: Uint8Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
  label: number,
  mode: BrushMode = "capa",
) {
  if (mode === "borrar") label = BACKGROUND_LABEL;
  let changed = false;
  const r2 = radius * radius;
  for (
    let y = Math.max(0, Math.floor(cy - radius));
    y <= Math.min(h - 1, Math.ceil(cy + radius));
    y++
  )
    for (
      let x = Math.max(0, Math.floor(cx - radius));
      x <= Math.min(w - 1, Math.ceil(cx + radius));
      x++
    ) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r2) continue;
      const i = y * w + x;
      const cur = labels[i]!;
      if (cur === label) continue;
      if (mode === "capa" && cur === BACKGROUND_LABEL) continue;
      labels[i] = label;
      changed = true;
    }
  return changed;
}

// ---------------------------------------------------------------- PNG I/O

export function depthToPng(depth: Float32Array, w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < depth.length; i++) {
    const v = Math.round(Math.min(1, Math.max(0, depth[i]!)) * 255);
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

export function labelsToPng(labels: Uint8Array, w: number, h: number) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < labels.length; i++) {
    img.data[i * 4] = labels[i]!;
    img.data[i * 4 + 1] = labels[i]!;
    img.data[i * 4 + 2] = labels[i]!;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

/** Carga los mapas guardados (PNG) de vuelta a arreglos. */
export async function loadMaps(depthUrl: string, zonesUrl: string, w: number, h: number) {
  const [d, z] = await Promise.all([loadImage(depthUrl), loadImage(zonesUrl)]);
  const read = (img: HTMLImageElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, w, h);
    return ctx.getImageData(0, 0, w, h).data;
  };
  const dd = read(d);
  const zd = read(z);
  const depth = new Float32Array(w * h);
  const labels = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    depth[i] = dd[i * 4]! / 255;
    labels[i] = zd[i * 4]!;
  }
  return { depth, labels };
}
