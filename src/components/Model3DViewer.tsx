import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { BACKGROUND_LABEL, MAX_ZONES, type Model3DAssets } from "@/lib/model3d-types";
import { loadImage, loadMaps, type ModelData } from "@/lib/model3d-generator";
import type { Finish } from "@/lib/telopinto";
import { Loader2, RotateCcw } from "lucide-react";

type ZoneRef = { zone_key: string; index: number; default_hex: string };

type Props = {
  /** Modelo guardado (tienda) o datos en memoria (vista previa del admin). */
  assets?: Model3DAssets;
  data?: ModelData;
  zones: ZoneRef[];
  colors?: Record<string, string>;
  finishes?: Record<string, Finish>;
  activeZone?: string | null;
  onZoneClick?: (zoneKey: string) => void;
  onZoneHover?: (zoneKey: string | null) => void;
  /** Muestra cada capa con un color distinto (modo edición del admin). */
  showLayers?: boolean;
  /** Cambia cuando se repintan las capas en memoria, para refrescar la textura. */
  labelsVersion?: number;
  className?: string;
};

const LAYER_COLORS = [
  "#E4572E",
  "#17BEBB",
  "#FFC914",
  "#76B041",
  "#7E5BEF",
  "#F78FB3",
  "#2E86AB",
  "#C3423F",
  "#9BC53D",
  "#5BC0EB",
  "#FA7921",
  "#6B4E71",
];

type Uniforms = {
  uMap: { value: THREE.Texture };
  uZones: { value: THREE.DataTexture };
  uTexel: { value: THREE.Vector2 };
  uColors: { value: THREE.Color[] };
  uRef: { value: number[] };
  uTint: { value: number[] };
  uFinish: { value: number[] };
  uActive: { value: number };
  uHover: { value: number };
  uTime: { value: number };
};

const FINISH_CODE: Record<Finish, number> = { Original: 0, Mate: 1, Brillante: 2, Metálico: 3 };

function hexToLinear(hex: string) {
  return new THREE.Color(hex).convertSRGBToLinear();
}

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mv.xyz;
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`;

const fragmentShader = /* glsl */ `
  #define MAX_ZONES ${MAX_ZONES}
  uniform sampler2D uMap;
  uniform sampler2D uZones;
  uniform vec2 uTexel;
  uniform vec3 uColors[MAX_ZONES];
  uniform float uRef[MAX_ZONES];
  uniform float uTint[MAX_ZONES];
  uniform float uFinish[MAX_ZONES];
  uniform float uActive;
  uniform float uHover;
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vNormal;
  varying vec3 vViewPos;

  float labelAt(vec2 uv) {
    return floor(texture2D(uZones, vec2(uv.x, 1.0 - uv.y)).r * 255.0 + 0.5);
  }

  void main() {
    vec3 photo = pow(texture2D(uMap, vUv).rgb, vec3(2.2));
    float lab = labelAt(vUv);
    float luma = dot(photo, vec3(0.2126, 0.7152, 0.0722));

    vec3 col = photo; float ref = 0.5; float tint = 0.0; float fin = 0.0;
    for (int i = 0; i < MAX_ZONES; i++) {
      if (abs(float(i) - lab) < 0.5) {
        col = uColors[i]; ref = uRef[i]; tint = uTint[i]; fin = uFinish[i];
      }
    }
    // Conserva las luces y sombras de la talla al aplicar el color nuevo.
    float detail = clamp(luma / max(ref, 0.04), 0.3, 1.7);
    vec3 albedo = mix(photo, col * detail, tint);

    vec3 N = normalize(vNormal);
    if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(vViewPos);
    vec3 L1 = normalize(vec3(0.45, 0.65, 0.75));
    vec3 L2 = normalize(vec3(-0.6, 0.2, 0.4));
    float diff = max(dot(N, L1), 0.0) * 0.75 + max(dot(N, L2), 0.0) * 0.25;
    float hemi = 0.5 + 0.5 * N.y;
    vec3 lit = albedo * (0.42 + 0.18 * hemi + 0.62 * diff);

    float shin = 18.0; float specK = 0.06; vec3 specCol = vec3(1.0);
    if (fin > 0.5 && fin < 1.5) { shin = 8.0; specK = 0.02; }
    else if (fin > 1.5 && fin < 2.5) { shin = 90.0; specK = 0.5; }
    else if (fin > 2.5) { shin = 45.0; specK = 0.85; specCol = albedo * 1.6 + 0.1; lit *= 0.75; }
    vec3 H = normalize(L1 + V);
    float spec = pow(max(dot(N, H), 0.0), shin) * specK;
    float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0) * (fin > 2.5 ? 0.35 : (fin > 1.5 ? 0.18 : 0.04));
    vec3 color = lit + specCol * spec + specCol * fres * 0.6;

    // Contorno de la capa activa / bajo el cursor.
    float edge = 0.0;
    if (abs(lab - uActive) < 0.5 || abs(lab - uHover) < 0.5) {
      float l1 = labelAt(vUv + vec2(uTexel.x, 0.0));
      float l2 = labelAt(vUv - vec2(uTexel.x, 0.0));
      float l3 = labelAt(vUv + vec2(0.0, uTexel.y));
      float l4 = labelAt(vUv - vec2(0.0, uTexel.y));
      if (abs(l1 - lab) > 0.5 || abs(l2 - lab) > 0.5 || abs(l3 - lab) > 0.5 || abs(l4 - lab) > 0.5) edge = 1.0;
    }
    if (abs(lab - uActive) < 0.5) {
      color *= 1.0 + 0.08 * (0.5 + 0.5 * sin(uTime * 3.0));
      color = mix(color, vec3(0.1, 0.95, 0.35), edge);
    } else if (abs(lab - uHover) < 0.5) {
      color *= 1.06;
      color = mix(color, vec3(1.0, 0.85, 0.3), edge * 0.8);
    }
    gl_FragColor = vec4(pow(color, vec3(1.0 / 2.2)), 1.0);
  }
`;

/** Construye una malla cerrada (frente + espalda) a partir del mapa de profundidad. */
function buildGeometry(data: ModelData) {
  const { width: w, height: h, depth, labels, depthScale } = data;
  const H = 2;
  const W = (2 * w) / h;
  const zScale = depthScale * W * 0.5;
  const inside = (i: number) => labels[i] !== BACKGROUND_LABEL;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const frontIdx = new Int32Array(w * h).fill(-1);
  const backIdx = new Int32Array(w * h).fill(-1);

  // Solo se crean vértices para píxeles que tocan alguna celda dentro de la figura.
  let count = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!inside(i)) continue;
      const px = (x / (w - 1) - 0.5) * W;
      const py = (0.5 - y / (h - 1)) * H;
      const z = depth[i]! * zScale;
      frontIdx[i] = count++;
      positions.push(px, py, z);
      uvs.push(x / (w - 1), 1 - y / (h - 1));
      backIdx[i] = count++;
      positions.push(px, py, -z * 0.7);
      uvs.push(x / (w - 1), 1 - y / (h - 1));
    }

  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const a = y * w + x;
      const b = a + 1;
      const c = a + w;
      const d = c + 1;
      const tri = (p: number, q: number, r: number) => {
        const fp = frontIdx[p]!;
        const fq = frontIdx[q]!;
        const fr = frontIdx[r]!;
        if (fp < 0 || fq < 0 || fr < 0) return;
        indices.push(fp, fr, fq);
        indices.push(backIdx[p]!, backIdx[q]!, backIdx[r]!);
      };
      tri(a, b, c);
      tri(b, d, c);
    }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function makeZoneTexture(data: ModelData) {
  const tex = new THREE.DataTexture(
    new Uint8Array(data.labels),
    data.width,
    data.height,
    THREE.RedFormat,
    THREE.UnsignedByteType,
  );
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

/** Carga los PNG guardados del modelo en memoria. */
function useLoadedAssets(assets?: Model3DAssets) {
  const [data, setData] = useState<ModelData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!assets) return;
    let alive = true;
    setData(null);
    setError(null);
    Promise.all([
      loadImage(assets.imageUrl),
      loadMaps(assets.depthUrl, assets.zonesUrl, assets.mapWidth, assets.mapHeight),
    ])
      .then(([image, maps]) => {
        if (!alive) return;
        setData({
          image,
          width: assets.mapWidth,
          height: assets.mapHeight,
          depth: maps.depth,
          labels: maps.labels,
          depthScale: assets.depthScale,
        });
      })
      .catch(
        (e) => alive && setError(e instanceof Error ? e.message : "Error al cargar el modelo"),
      );
    return () => {
      alive = false;
    };
  }, [assets?.imageUrl, assets?.depthUrl, assets?.zonesUrl]);
  return { data, error };
}

export function Model3DViewer({
  assets,
  data: directData,
  zones,
  colors = {},
  finishes = {},
  activeZone,
  onZoneClick,
  onZoneHover,
  showLayers = false,
  labelsVersion = 0,
  className,
}: Props) {
  const loaded = useLoadedAssets(directData ? undefined : assets);
  const data = directData ?? loaded.data;
  const mountRef = useRef<HTMLDivElement>(null);
  const [webglError, setWebglError] = useState(false);

  const sceneRef = useRef<{
    uniforms: Uniforms;
    zoneTex: THREE.DataTexture;
    resetView: () => void;
  } | null>(null);

  const byIndex = useMemo(() => new Map(zones.map((z) => [z.index, z])), [zones]);
  const callbacks = useRef({ onZoneClick, onZoneHover, byIndex });
  callbacks.current = { onZoneClick, onZoneHover, byIndex };

  // Escena: se reconstruye cuando cambia la geometría (otra foto o relieve).
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !data) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
    } catch {
      setWebglError(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    mount.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = "none";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 2.2;
    controls.maxDistance = 8;
    controls.minPolarAngle = Math.PI * 0.18;
    controls.maxPolarAngle = Math.PI * 0.82;

    const resetView = () => {
      camera.position.set(0, 0.05, 5.1);
      controls.target.set(0, 0, 0);
      controls.update();
    };
    resetView();

    const geometry = buildGeometry(data);
    const mapTex = new THREE.Texture(data.image);
    mapTex.colorSpace = THREE.NoColorSpace;
    mapTex.anisotropy = 4;
    mapTex.needsUpdate = true;
    const zoneTex = makeZoneTexture(data);

    const uniforms: Uniforms = {
      uMap: { value: mapTex },
      uZones: { value: zoneTex },
      uTexel: { value: new THREE.Vector2(1 / data.width, 1 / data.height) },
      uColors: { value: Array.from({ length: MAX_ZONES }, () => new THREE.Color(1, 1, 1)) },
      uRef: { value: new Array(MAX_ZONES).fill(0.5) },
      uTint: { value: new Array(MAX_ZONES).fill(0) },
      uFinish: { value: new Array(MAX_ZONES).fill(0) },
      uActive: { value: -1 },
      uHover: { value: -1 },
      uTime: { value: 0 },
    };
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: THREE.DoubleSide,
      uniforms,
    });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);
    sceneRef.current = { uniforms, zoneTex, resetView };

    const resize = () => {
      const { clientWidth, clientHeight } = mount;
      if (!clientWidth || !clientHeight) return;
      renderer.setSize(clientWidth, clientHeight, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = clientWidth / clientHeight;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(mount);
    resize();

    // Selección de capa por clic (se ignora si el usuario estaba girando el modelo).
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downAt: { x: number; y: number } | null = null;
    const pick = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(mesh)[0];
      if (!hit?.uv) return null;
      const px = Math.round(hit.uv.x * (data.width - 1));
      const py = Math.round((1 - hit.uv.y) * (data.height - 1));
      const label = data.labels[py * data.width + px] ?? BACKGROUND_LABEL;
      return callbacks.current.byIndex.get(label) ?? null;
    };
    const onDown = (ev: PointerEvent) => (downAt = { x: ev.clientX, y: ev.clientY });
    const onUp = (ev: PointerEvent) => {
      if (!downAt) return;
      const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
      downAt = null;
      if (moved > 5) return;
      const zone = pick(ev);
      if (zone) callbacks.current.onZoneClick?.(zone.zone_key);
    };
    let lastHover = 0;
    const onMove = (ev: PointerEvent) => {
      if (downAt || performance.now() - lastHover < 40) return;
      lastHover = performance.now();
      const zone = pick(ev);
      uniforms.uHover.value = zone ? zone.index : -1;
      renderer.domElement.style.cursor = zone && callbacks.current.onZoneClick ? "pointer" : "grab";
      callbacks.current.onZoneHover?.(zone?.zone_key ?? null);
    };
    const onLeave = () => {
      uniforms.uHover.value = -1;
      callbacks.current.onZoneHover?.(null);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);
    renderer.domElement.addEventListener("pointerleave", onLeave);

    let raf = 0;
    const clock = new THREE.Clock();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      uniforms.uTime.value = clock.getElapsedTime();
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointermove", onMove);
      renderer.domElement.removeEventListener("pointerleave", onLeave);
      controls.dispose();
      geometry.dispose();
      material.dispose();
      mapTex.dispose();
      zoneTex.dispose();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
      sceneRef.current = null;
    };
  }, [data, data?.depth, data?.depthScale, data?.image]);

  // Capas repintadas con el pincel del admin.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s || !data) return;
    (s.zoneTex.image.data as Uint8Array).set(data.labels);
    s.zoneTex.needsUpdate = true;
  }, [labelsVersion, data]);

  // Colores, acabados y capa activa.
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    const u = s.uniforms;
    for (let i = 0; i < MAX_ZONES; i++) {
      const z = byIndex.get(i);
      if (!z) {
        u.uTint.value[i] = 0;
        continue;
      }
      const def = hexToLinear(z.default_hex);
      u.uRef.value[i] = 0.2126 * def.r + 0.7152 * def.g + 0.0722 * def.b;
      if (showLayers) {
        u.uColors.value[i]!.copy(hexToLinear(LAYER_COLORS[i % LAYER_COLORS.length]!));
        u.uTint.value[i] = 0.85;
        u.uFinish.value[i] = 0;
        continue;
      }
      const hex = colors[z.zone_key] ?? z.default_hex;
      const finish = finishes[z.zone_key] ?? "Original";
      const changed = hex.toLowerCase() !== z.default_hex.toLowerCase();
      u.uColors.value[i]!.copy(hexToLinear(hex));
      u.uTint.value[i] = changed ? 1 : 0;
      u.uFinish.value[i] = FINISH_CODE[finish] ?? 0;
    }
    const active = zones.find((z) => z.zone_key === activeZone);
    u.uActive.value = active ? active.index : -1;
  });

  const error = loaded.error ?? (webglError ? "Tu navegador no soporta WebGL" : null);

  return (
    <div className={`relative ${className ?? ""}`}>
      <div ref={mountRef} className="absolute inset-0" />
      {!data && !error && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Cargando modelo 3D…
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-destructive">
          {error}
        </div>
      )}
      {data && (
        <button
          type="button"
          onClick={() => sceneRef.current?.resetView()}
          className="absolute right-2 top-2 flex items-center gap-1 rounded-md border border-border bg-background/85 px-2 py-1 text-[11px] text-muted-foreground shadow-xs backdrop-blur-xs hover:text-foreground"
        >
          <RotateCcw className="h-3 w-3" /> Centrar
        </button>
      )}
      {data && (
        <p className="pointer-events-none absolute bottom-2 left-1/2 w-max max-w-[95%] -translate-x-1/2 rounded-full bg-background/80 px-2.5 py-0.5 text-center text-[10px] text-muted-foreground backdrop-blur-xs">
          Arrastra para girar · rueda para acercar{onZoneClick ? " · clic para elegir capa" : ""}
        </p>
      )}
    </div>
  );
}

export { LAYER_COLORS };
