import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Box,
  Brush,
  Eye,
  ImagePlus,
  Layers,
  Loader2,
  Merge,
  Plus,
  Save,
  Trash2,
  Wand2,
} from "lucide-react";
import { toast } from "sonner";

import { Model3DViewer, LAYER_COLORS } from "@/components/Model3DViewer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import {
  TALLER_CODE_KEY,
  deleteModel3D,
  listModels3D,
  saveModel3D,
  setModel3DPublished,
} from "@/lib/models3d.functions";
import {
  BACKGROUND_LABEL,
  MAX_ZONES,
  withVersion,
  type Model3DRecord,
  type Model3DZone,
} from "@/lib/model3d-types";
import {
  depthToPng,
  encodeDisplayImage,
  fileToDataUrl,
  generateModel,
  labelCounts,
  labelsToPng,
  loadImage,
  loadMaps,
  paintLabels,
  keepLargestFigure,
  readPixels,
  rebuildDepth,
  zoneAverageColors,
  type BrushMode,
  type ModelData,
} from "@/lib/model3d-generator";
import { FINISHES, formatCOP, type Finish } from "@/lib/telopinto";

export const Route = createFileRoute("/admin/modelos")({
  head: () => ({ meta: [{ title: "Modelos 3D — Panel del Taller" }] }),
  component: AdminModelosPage,
});

const MAP_SIZE = 320;
/** Debe coincidir con CODE_REQUIRED de model3d-backend.server.ts. */
const CODE_REQUIRED_PREFIX = "CODIGO_TALLER:";
const cleanError = (msg: string) => msg.replace(CODE_REQUIRED_PREFIX, "").trim();

/** Mismo criterio que el panel del taller: sesión de Supabase o acceso directo. */
function useIsAdmin() {
  const [state, setState] = useState<"checking" | "yes" | "no">("checking");
  useEffect(() => {
    let alive = true;
    if (localStorage.getItem("telopinto_role")) {
      setState("yes");
      return;
    }
    supabase.auth
      .getUser()
      .then(({ data }) => alive && setState(data.user ? "yes" : "no"))
      .catch(() => alive && setState("no"));
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

/** Pide el código del taller cuando el servidor lo exige (TALLER_ACCESS_CODE). */
function TallerCodeForm({ wrong, onSaved }: { wrong: boolean; onSaved: () => void }) {
  const [code, setCode] = useState("");
  return (
    <main className="mx-auto max-w-md px-5 py-24 text-center">
      <h1 className="text-3xl">Código del taller</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Para subir, publicar o borrar modelos 3D escribe el código del taller. Se guarda en este
        navegador.
      </p>
      {wrong && <p className="mt-3 text-sm text-destructive">El código no es correcto.</p>}
      <form
        className="mt-6 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!code.trim()) return;
          localStorage.setItem(TALLER_CODE_KEY, code.trim());
          onSaved();
        }}
      >
        <Input
          type="password"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="Código del taller"
          autoFocus
        />
        <Button type="submit">Entrar</Button>
      </form>
    </main>
  );
}

function AdminModelosPage() {
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const models = useQuery({
    queryKey: ["models3d-admin"],
    queryFn: () => listModels3D(),
    enabled: isAdmin === "yes",
    retry: false,
  });
  const [editing, setEditing] = useState<Model3DRecord | "new" | null>(null);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["models3d-admin"] });
    queryClient.invalidateQueries({ queryKey: ["products"] });
  };

  if (isAdmin === "checking") {
    return <p className="p-10 text-center text-sm text-muted-foreground">Verificando sesión…</p>;
  }
  if (models.error?.message.startsWith(CODE_REQUIRED_PREFIX)) {
    return (
      <TallerCodeForm
        wrong={Boolean(localStorage.getItem(TALLER_CODE_KEY))}
        onSaved={() => window.location.reload()}
      />
    );
  }
  if (models.error) {
    return (
      <main className="mx-auto max-w-md px-5 py-24 text-center">
        <h1 className="text-3xl">No se pudieron cargar los modelos</h1>
        <p className="mt-2 text-sm text-muted-foreground">{models.error.message}</p>
        <Button className="mt-6" onClick={() => models.refetch()}>
          Reintentar
        </Button>
      </main>
    );
  }
  if (isAdmin === "no") {
    return (
      <main className="mx-auto max-w-md px-5 py-24 text-center">
        <h1 className="text-3xl">Acceso del taller</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Inicia sesión para administrar los modelos.
        </p>
        <Button asChild className="mt-6">
          <Link to="/auth">Ingresar</Link>
        </Button>
      </main>
    );
  }

  if (editing) {
    return (
      <ModelEditor
        key={editing === "new" ? "new" : editing.id}
        initial={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={(m) => {
          refresh();
          setEditing(m);
        }}
      />
    );
  }

  const list = models.data ?? [];

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <Link
            to="/dashboard"
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3 w-3" /> Panel del taller
          </Link>
          <h1 className="mt-1 text-3xl font-medium tracking-tight">Modelos 3D del catálogo</h1>
          <p className="text-xs text-muted-foreground">
            Sube la foto de un Buda: se genera el modelo 3D y sus capas pintables para que el
            cliente lo personalice.
          </p>
        </div>
        <Button onClick={() => setEditing("new")} className="gap-1.5">
          <ImagePlus className="h-4 w-4" /> Subir imagen
        </Button>
      </div>

      {models.isLoading ? (
        <p className="py-16 text-center text-sm text-muted-foreground">Cargando modelos…</p>
      ) : list.length === 0 ? (
        <button
          type="button"
          onClick={() => setEditing("new")}
          className="flex w-full flex-col items-center gap-3 rounded-xl border-2 border-dashed border-border py-20 text-muted-foreground hover:border-primary hover:text-foreground"
        >
          <Box className="h-10 w-10" />
          <span className="text-sm">Aún no hay modelos. Sube la primera foto de un Buda.</span>
        </button>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((m) => (
            <article
              key={m.id}
              className="overflow-hidden rounded-xl border border-border bg-card shadow-xs"
            >
              <div className="flex h-52 items-center justify-center bg-stone-wash p-3">
                <img
                  src={withVersion(m.files.image, m.updated_at)}
                  alt={m.name}
                  className="h-full w-auto object-contain"
                />
              </div>
              <div className="space-y-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-lg leading-tight">{m.name}</h2>
                  <Badge variant={m.published ? "default" : "outline"}>
                    {m.published ? "Publicado" : "Borrador"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {m.zones.length} capas · {formatCOP(m.base_price)} · {m.production_days} días
                </p>
                <div className="flex flex-wrap gap-1">
                  {m.zones.map((z) => (
                    <span
                      key={z.zone_key}
                      className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[10px]"
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ background: z.default_hex }}
                      />
                      {z.zone_name}
                    </span>
                  ))}
                </div>
                <div className="flex items-center justify-between border-t border-border pt-3">
                  <label className="flex items-center gap-2 text-xs">
                    <Switch
                      checked={m.published}
                      onCheckedChange={async (v) => {
                        try {
                          await setModel3DPublished({ data: { id: m.id, published: v } });
                          toast.success(v ? "Publicado en la tienda" : "Retirado de la tienda");
                          refresh();
                        } catch (e) {
                          toast.error(
                            e instanceof Error ? cleanError(e.message) : "No se pudo actualizar",
                          );
                        }
                      }}
                    />
                    En tienda
                  </label>
                  <div className="flex gap-1">
                    {m.published && (
                      <Button asChild variant="ghost" size="sm" className="h-8 px-2">
                        <Link to="/personalizar/$slug" params={{ slug: m.slug }}>
                          <Eye className="h-4 w-4" />
                        </Link>
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8"
                      onClick={() => setEditing(m)}
                    >
                      Editar
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-destructive"
                      onClick={async () => {
                        if (
                          !window.confirm(
                            `¿Eliminar "${m.name}"? Esta acción no se puede deshacer.`,
                          )
                        )
                          return;
                        await deleteModel3D({ data: { id: m.id } });
                        toast.success("Modelo eliminado");
                        refresh();
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}

// ------------------------------------------------------------------ editor

type Gen = {
  width: number;
  height: number;
  depth: Float32Array;
  labels: Uint8Array;
};

function ModelEditor({
  initial,
  onClose,
  onSaved,
}: {
  initial: Model3DRecord | null;
  onClose: () => void;
  onSaved: (m: Model3DRecord) => void;
}) {
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [pixels, setPixels] = useState<Uint8ClampedArray | null>(null);
  const [gen, setGen] = useState<Gen | null>(null);
  const [mapsDirty, setMapsDirty] = useState(false);
  const [labelsVersion, setLabelsVersion] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  const [threshold, setThreshold] = useState(22);
  const [zoneCount, setZoneCount] = useState(initial?.zones.length ?? 5);
  const [detail, setDetail] = useState(0.5);
  const [depthScale, setDepthScale] = useState(initial?.depth_scale ?? 0.35);

  const [zones, setZones] = useState<Model3DZone[]>(initial?.zones ?? []);
  const [activeZone, setActiveZone] = useState<string | null>(initial?.zones[0]?.zone_key ?? null);
  const [brush, setBrush] = useState(false);
  const [brushSize, setBrushSize] = useState(6);
  const [brushMode, setBrushMode] = useState<BrushMode>("capa");
  const [showLayers, setShowLayers] = useState(true);

  const [form, setForm] = useState({
    name: initial?.name ?? "",
    category: initial?.category ?? "Figuras",
    description: initial?.description ?? "",
    base_price: initial?.base_price ?? 195000,
    production_days: initial?.production_days ?? 7,
    published: initial?.published ?? true,
  });

  // Al editar: cargar foto y mapas guardados.
  useEffect(() => {
    if (!initial) return;
    let alive = true;
    setBusy("Cargando modelo…");
    Promise.all([
      loadImage(withVersion(initial.files.image, initial.updated_at)),
      loadMaps(
        withVersion(initial.files.depth, initial.updated_at),
        withVersion(initial.files.zones, initial.updated_at),
        initial.map_width,
        initial.map_height,
      ),
    ])
      .then(([img, maps]) => {
        if (!alive) return;
        setSourceImg(img);
        setPixels(readPixels(img, Math.max(initial.map_width, initial.map_height)).data);
        setGen({ width: initial.map_width, height: initial.map_height, ...maps });
      })
      .catch(() => toast.error("No se pudo cargar el modelo guardado"))
      .finally(() => alive && setBusy(null));
    return () => {
      alive = false;
    };
  }, [initial?.id]);

  const runGeneration = useCallback(
    (img: HTMLImageElement, opts?: { threshold?: number; zoneCount?: number; detail?: number }) => {
      setBusy("Generando modelo 3D…");
      // Dejar que React pinte el indicador antes del cálculo.
      setTimeout(() => {
        try {
          const res = generateModel(img, {
            threshold: opts?.threshold ?? threshold,
            zoneCount: opts?.zoneCount ?? zoneCount,
            detail: opts?.detail ?? detail,
            mapSize: MAP_SIZE,
          });
          if (res.coverage < 0.02) {
            toast.error("No se encontró la figura. Ajusta la sensibilidad del fondo.");
          }
          setPixels(readPixels(img, MAP_SIZE).data);
          setGen({ width: res.width, height: res.height, depth: res.depth, labels: res.labels });
          const next = [...res.zoneColors.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([index, hex]) => ({
              zone_key: `capa_${index + 1}`,
              zone_name: `Capa ${index + 1}`,
              index,
              default_hex: hex,
              original_hex: hex,
              original_color_name: "Color de la foto",
              original_finish: "Original" as Finish,
            }));
          setZones(next);
          setActiveZone(next[0]?.zone_key ?? null);
          setMapsDirty(true);
          setLabelsVersion((v) => v + 1);
        } catch (e) {
          toast.error(e instanceof Error ? cleanError(e.message) : "No se pudo generar el modelo");
        } finally {
          setBusy(null);
        }
      }, 30);
    },
    [threshold, zoneCount, detail],
  );

  const onFile = async (file: File) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      toast.error("Formato no soportado. Usa JPG, PNG o WEBP.");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      toast.error("La imagen supera 15 MB.");
      return;
    }
    const url = await fileToDataUrl(file);
    const img = await loadImage(url);
    setSourceImg(img);
    setImageDataUrl(encodeDisplayImage(img));
    if (!form.name)
      setForm((f) => ({ ...f, name: file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ") }));
    runGeneration(img);
  };

  const modelData: ModelData | null = useMemo(
    () =>
      sourceImg && gen
        ? {
            image: sourceImg,
            width: gen.width,
            height: gen.height,
            depth: gen.depth,
            labels: gen.labels,
            depthScale,
          }
        : null,
    [sourceImg, gen, depthScale],
  );

  const viewerZones = useMemo(
    () => zones.map((z) => ({ zone_key: z.zone_key, index: z.index, default_hex: z.default_hex })),
    [zones],
  );

  const counts = useMemo(
    () => (gen ? labelCounts(gen.labels) : new Map<number, number>()),
    [gen, labelsVersion],
  );
  const totalFg = useMemo(() => [...counts.values()].reduce((a, b) => a + b, 0), [counts]);

  const recomputeColors = () => {
    if (!gen || !pixels) return;
    const colors = zoneAverageColors(pixels, gen.labels);
    setZones((prev) =>
      prev.map((z) => {
        const hex = colors.get(z.index);
        if (!hex) return z;
        const followed = z.original_hex.toLowerCase() === z.default_hex.toLowerCase();
        return { ...z, default_hex: hex, original_hex: followed ? hex : z.original_hex };
      }),
    );
  };

  const updateZone = (key: string, patch: Partial<Model3DZone>) =>
    setZones((prev) => prev.map((z) => (z.zone_key === key ? { ...z, ...patch } : z)));

  const mergeZone = (fromKey: string, intoKey: string) => {
    if (!gen) return;
    const from = zones.find((z) => z.zone_key === fromKey);
    const into = zones.find((z) => z.zone_key === intoKey);
    if (!from || !into) return;
    for (let i = 0; i < gen.labels.length; i++)
      if (gen.labels[i] === from.index) gen.labels[i] = into.index;
    setZones((prev) => prev.filter((z) => z.zone_key !== fromKey));
    if (activeZone === fromKey) setActiveZone(intoKey);
    setMapsDirty(true);
    setLabelsVersion((v) => v + 1);
    setTimeout(recomputeColors, 0);
    toast.success(`"${from.zone_name}" se unió a "${into.zone_name}"`);
  };

  const addZone = () => {
    const used = new Set(zones.map((z) => z.index));
    let index = 0;
    while (used.has(index) && index < MAX_ZONES) index++;
    if (index >= MAX_ZONES) {
      toast.error(`Máximo ${MAX_ZONES} capas`);
      return;
    }
    let n = index + 1;
    while (zones.some((z) => z.zone_key === `capa_${n}`)) n++;
    const zone: Model3DZone = {
      zone_key: `capa_${n}`,
      zone_name: `Capa ${n}`,
      index,
      default_hex: "#CCCCCC",
      original_hex: "#CCCCCC",
      original_color_name: "Color de la foto",
      original_finish: "Original",
    };
    setZones((prev) => [...prev, zone]);
    setActiveZone(zone.zone_key);
    setBrush(true);
    setShowLayers(true);
    toast.info("Pinta sobre la foto la parte que corresponde a la nueva capa");
  };

  const onPaint = (x: number, y: number) => {
    if (!gen || !brush) return;
    const zone = zones.find((z) => z.zone_key === activeZone);
    if (brushMode !== "borrar" && !zone) return;
    if (
      paintLabels(gen.labels, gen.width, gen.height, x, y, brushSize, zone?.index ?? 0, brushMode)
    ) {
      setMapsDirty(true);
      setLabelsVersion((v) => v + 1);
    }
  };

  const handleSave = async () => {
    if (!gen || !sourceImg) {
      toast.error("Primero sube una imagen");
      return;
    }
    if (form.name.trim().length < 2) {
      toast.error("Escribe el nombre del Buda");
      return;
    }
    // Quitar capas vacías (pueden quedar tras pintar encima con el pincel).
    const present = labelCounts(gen.labels);
    const finalZones = zones.filter((z) => (present.get(z.index) ?? 0) > 0);
    if (!finalZones.length) {
      toast.error("El modelo no tiene capas");
      return;
    }
    const orphan = [...present.keys()].filter((i) => !finalZones.some((z) => z.index === i));
    if (orphan.length) {
      toast.error("Hay zonas de la figura sin capa asignada. Regenera o pinta encima.");
      return;
    }
    setBusy("Guardando…");
    try {
      const saved = await saveModel3D({
        data: {
          id: initial?.id,
          ...form,
          base_price: Math.round(Number(form.base_price) || 0),
          production_days: Math.round(Number(form.production_days) || 1),
          map_width: gen.width,
          map_height: gen.height,
          depth_scale: depthScale,
          zones: finalZones.map((z) => ({ ...z, zone_name: z.zone_name.trim() || "Capa" })),
          image: imageDataUrl ?? undefined,
          depth: mapsDirty || !initial ? depthToPng(gen.depth, gen.width, gen.height) : undefined,
          zonesMap:
            mapsDirty || !initial ? labelsToPng(gen.labels, gen.width, gen.height) : undefined,
        },
      });
      setZones(saved.zones);
      setImageDataUrl(null);
      setMapsDirty(false);
      toast.success(
        form.published
          ? "Modelo guardado y publicado en la tienda"
          : "Modelo guardado como borrador",
      );
      onSaved(saved);
    } catch (e) {
      toast.error(e instanceof Error ? cleanError(e.message) : "No se pudo guardar");
    } finally {
      setBusy(null);
    }
  };

  const active = zones.find((z) => z.zone_key === activeZone) ?? null;

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <button
            onClick={onClose}
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3 w-3" /> Modelos 3D
          </button>
          <h1 className="mt-1 text-3xl font-medium tracking-tight">
            {initial ? `Editar: ${initial.name}` : "Nuevo modelo 3D"}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {busy && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {busy}
            </span>
          )}
          <Button onClick={handleSave} disabled={!gen || Boolean(busy)} className="gap-1.5">
            <Save className="h-4 w-4" /> Guardar modelo
          </Button>
        </div>
      </div>

      {!sourceImg && !initial ? (
        <UploadDropzone onFile={onFile} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Columna izquierda: foto con capas + 3D */}
          <section className="space-y-4 lg:col-span-7">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-border bg-card p-3">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <Layers className="mr-1 inline h-3.5 w-3.5" /> Capas sobre la foto
                  </p>
                  <label className="flex items-center gap-1.5 text-[11px]">
                    <Brush className="h-3 w-3" /> Pincel
                    <Switch checked={brush} onCheckedChange={setBrush} />
                  </label>
                </div>
                {sourceImg && gen ? (
                  <LayerCanvas
                    image={sourceImg}
                    gen={gen}
                    zones={zones}
                    activeZone={activeZone}
                    labelsVersion={labelsVersion}
                    brush={brush}
                    brushSize={brushSize}
                    onPaint={onPaint}
                    onStrokeEnd={() => {
                      if (
                        brushMode === "borrar" &&
                        keepLargestFigure(gen.labels, gen.width, gen.height)
                      ) {
                        setLabelsVersion((v) => v + 1);
                      }
                      recomputeColors();
                      // La silueta cambió: recalcular el relieve 3D.
                      if (brushMode !== "capa" && pixels) {
                        setGen((g) =>
                          g
                            ? {
                                ...g,
                                depth: rebuildDepth(pixels, g.labels, g.width, g.height, detail),
                              }
                            : g,
                        );
                      }
                    }}
                    onPick={setActiveZone}
                  />
                ) : (
                  <div className="flex aspect-square items-center justify-center text-xs text-muted-foreground">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Procesando…
                  </div>
                )}
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {!brush
                    ? "Clic en la foto para elegir una capa. Activa el pincel para corregir capas o recortar el fondo."
                    : brushMode === "borrar"
                      ? "Borra lo que no es parte del Buda. Basta con trazar una línea que separe el fondo: lo que quede suelto se elimina al soltar."
                      : brushMode === "agregar"
                        ? `Añade a la figura las partes que faltan, con la capa "${active?.zone_name ?? "—"}".`
                        : `Pintando la capa "${active?.zone_name ?? "—"}". Arrastra para corregir sus bordes.`}
                </p>
                {brush && (
                  <div className="mt-2 grid grid-cols-3 gap-1 rounded-md border border-border p-1 text-[11px]">
                    {(
                      [
                        ["capa", "Pintar capa"],
                        ["borrar", "Borrar fondo"],
                        ["agregar", "Añadir a figura"],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setBrushMode(mode)}
                        className={`rounded px-2 py-1 ${
                          brushMode === mode
                            ? "bg-primary text-primary-foreground"
                            : "hover:bg-secondary"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
                {brush && (
                  <div className="mt-2 flex items-center gap-3">
                    <span className="text-[11px] text-muted-foreground">Tamaño</span>
                    <Slider
                      min={1}
                      max={40}
                      step={1}
                      value={[brushSize]}
                      onValueChange={([v]) => setBrushSize(v ?? 6)}
                    />
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-border bg-stone-wash p-3">
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <Box className="mr-1 inline h-3.5 w-3.5" /> Modelo 3D generado
                  </p>
                  <label className="flex items-center gap-1.5 text-[11px]">
                    Ver capas
                    <Switch checked={showLayers} onCheckedChange={setShowLayers} />
                  </label>
                </div>
                {modelData ? (
                  <Model3DViewer
                    data={modelData}
                    zones={viewerZones}
                    showLayers={showLayers}
                    activeZone={activeZone}
                    onZoneClick={setActiveZone}
                    labelsVersion={labelsVersion}
                    className="aspect-square w-full"
                  />
                ) : (
                  <div className="flex aspect-square items-center justify-center text-xs text-muted-foreground">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Generando…
                  </div>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  <Wand2 className="mr-1 inline h-4 w-4" /> Ajustes de generación
                </p>
                <div className="flex gap-2">
                  <label className="cursor-pointer">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
                    />
                    <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-secondary">
                      <ImagePlus className="h-3.5 w-3.5" /> Cambiar imagen
                    </span>
                  </label>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-8 gap-1.5 text-xs"
                    disabled={!sourceImg || Boolean(busy)}
                    onClick={() => {
                      if (
                        initial &&
                        !mapsDirty &&
                        !window.confirm("Regenerar reemplaza las capas actuales. ¿Continuar?")
                      )
                        return;
                      if (sourceImg) runGeneration(sourceImg);
                    }}
                  >
                    <Wand2 className="h-3.5 w-3.5" /> Regenerar
                  </Button>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <SliderField
                  label="Sensibilidad del fondo"
                  hint="Súbela si el fondo queda pegado a la figura"
                  value={threshold}
                  min={5}
                  max={60}
                  step={1}
                  onChange={setThreshold}
                />
                <SliderField
                  label="Capas a detectar"
                  hint="Zonas de color que el cliente podrá pintar"
                  value={zoneCount}
                  min={2}
                  max={MAX_ZONES}
                  step={1}
                  onChange={setZoneCount}
                />
                <SliderField
                  label="Detalle de la talla"
                  hint="Relieve fino tomado de luces y sombras"
                  value={detail}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={setDetail}
                  format={(v) => `${Math.round(v * 100)}%`}
                />
                <SliderField
                  label="Volumen del modelo"
                  hint="Profundidad del 3D (se aplica al instante)"
                  value={depthScale}
                  min={0.1}
                  max={0.8}
                  step={0.05}
                  onChange={(v) => setDepthScale(v)}
                  format={(v) => `${Math.round(v * 100)}%`}
                />
              </div>
              <p className="mt-3 text-[11px] text-muted-foreground">
                Para mejores resultados usa una foto frontal, bien iluminada y con fondo liso (o PNG
                sin fondo). Cambiar sensibilidad, capas o detalle requiere pulsar{" "}
                <strong>Regenerar</strong>.
              </p>
            </div>
          </section>

          {/* Columna derecha: capas y datos de venta */}
          <section className="space-y-4 lg:col-span-5">
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-medium">Capas pintables ({zones.length})</p>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 text-xs"
                  onClick={addZone}
                  disabled={!gen}
                >
                  <Plus className="h-3.5 w-3.5" /> Nueva capa
                </Button>
              </div>
              <div className="space-y-2">
                {zones.map((z) => {
                  const isActive = z.zone_key === activeZone;
                  const pct = totalFg ? ((counts.get(z.index) ?? 0) / totalFg) * 100 : 0;
                  return (
                    <div
                      key={z.zone_key}
                      onClick={() => setActiveZone(z.zone_key)}
                      className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                        isActive
                          ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                          : "border-border hover:bg-secondary/50"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="h-5 w-5 shrink-0 rounded-full border border-black/20"
                          style={{ background: LAYER_COLORS[z.index % LAYER_COLORS.length] }}
                          title="Color de la capa en el editor"
                        />
                        <Input
                          value={z.zone_name}
                          onChange={(e) => updateZone(z.zone_key, { zone_name: e.target.value })}
                          className="h-8 text-sm"
                          placeholder="Ej: Manto, Piel, Cabello…"
                        />
                        <span className="w-12 shrink-0 text-right text-[11px] text-muted-foreground">
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                      {isActive && (
                        <div
                          className="mt-3 grid gap-2 text-xs"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-2">
                            <span className="w-28 text-muted-foreground">Color en la foto</span>
                            <span
                              className="h-4 w-4 rounded border border-black/20"
                              style={{ background: z.default_hex }}
                            />
                            <code className="text-[11px]">{z.default_hex}</code>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="w-28 text-muted-foreground">Color de taller</span>
                            <input
                              type="color"
                              value={z.original_hex}
                              onChange={(e) =>
                                updateZone(z.zone_key, {
                                  original_hex: e.target.value.toUpperCase(),
                                })
                              }
                              className="h-7 w-9 cursor-pointer rounded border border-border bg-transparent"
                            />
                            <Input
                              value={z.original_color_name}
                              onChange={(e) =>
                                updateZone(z.zone_key, { original_color_name: e.target.value })
                              }
                              className="h-7 text-xs"
                              placeholder="Nombre del color"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="w-28 text-muted-foreground">Acabado sugerido</span>
                            <select
                              value={z.original_finish}
                              onChange={(e) =>
                                updateZone(z.zone_key, {
                                  original_finish: e.target.value as Finish,
                                })
                              }
                              className="h-7 flex-1 rounded-md border border-border bg-background px-2"
                            >
                              {FINISHES.map((f) => (
                                <option key={f}>{f}</option>
                              ))}
                            </select>
                          </div>
                          {zones.length > 1 && (
                            <div className="flex items-center gap-2">
                              <span className="w-28 text-muted-foreground">
                                <Merge className="mr-1 inline h-3 w-3" /> Unir con
                              </span>
                              <select
                                value=""
                                onChange={(e) =>
                                  e.target.value && mergeZone(z.zone_key, e.target.value)
                                }
                                className="h-7 flex-1 rounded-md border border-border bg-background px-2"
                              >
                                <option value="">Elegir capa…</option>
                                {zones
                                  .filter((o) => o.zone_key !== z.zone_key)
                                  .map((o) => (
                                    <option key={o.zone_key} value={o.zone_key}>
                                      {o.zone_name}
                                    </option>
                                  ))}
                              </select>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {!zones.length && (
                  <p className="text-xs text-muted-foreground">
                    Las capas aparecen al generar el modelo.
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-border bg-card p-4">
              <p className="text-sm font-medium">Datos para la tienda</p>
              <div className="space-y-1.5">
                <Label htmlFor="m-name">Nombre</Label>
                <Input
                  id="m-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="Buda de la Meditación"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="m-desc">Descripción</Label>
                <Textarea
                  id="m-desc"
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Material, tamaño, postura…"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1.5">
                  <Label htmlFor="m-cat">Categoría</Label>
                  <Input
                    id="m-cat"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="m-price">Precio base (COP)</Label>
                  <Input
                    id="m-price"
                    type="number"
                    min={0}
                    step={1000}
                    value={form.base_price}
                    onChange={(e) => setForm({ ...form, base_price: Number(e.target.value) })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="m-days">Días</Label>
                  <Input
                    id="m-days"
                    type="number"
                    min={1}
                    value={form.production_days}
                    onChange={(e) => setForm({ ...form, production_days: Number(e.target.value) })}
                  />
                </div>
              </div>
              <label className="flex items-center justify-between rounded-lg border border-border p-3 text-sm">
                <span>
                  Publicar en la tienda
                  <span className="block text-[11px] text-muted-foreground">
                    Los clientes podrán elegirlo y personalizarlo
                  </span>
                </span>
                <Switch
                  checked={form.published}
                  onCheckedChange={(v) => setForm({ ...form, published: v })}
                />
              </label>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

function SliderField({
  label,
  hint,
  value,
  min,
  max,
  step,
  onChange,
  format,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">{format ? format(value) : value}</span>
      </div>
      <Slider
        min={min}
        max={max}
        step={step}
        value={[value]}
        onValueChange={([v]) => v !== undefined && onChange(v)}
      />
      <p className="mt-1 text-[10px] text-muted-foreground">{hint}</p>
    </div>
  );
}

function UploadDropzone({ onFile }: { onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) onFile(f);
      }}
      className={`flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-6 py-24 text-center transition-colors ${
        over ? "border-primary bg-primary/5" : "border-border hover:border-primary/60"
      }`}
    >
      <ImagePlus className="h-12 w-12 text-muted-foreground" />
      <span className="text-lg">Arrastra aquí la foto del Buda o haz clic para elegirla</span>
      <span className="max-w-md text-xs text-muted-foreground">
        JPG, PNG o WEBP hasta 15 MB. Foto frontal con fondo liso, o PNG sin fondo. Se generará el
        modelo 3D y sus capas pintables automáticamente.
      </span>
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
      />
    </label>
  );
}

/** Foto con las capas superpuestas; permite elegir capa con clic o repintarla con pincel. */
function LayerCanvas({
  image,
  gen,
  zones,
  activeZone,
  labelsVersion,
  brush,
  brushSize,
  onPaint,
  onStrokeEnd,
  onPick,
}: {
  image: HTMLImageElement;
  gen: Gen;
  zones: Model3DZone[];
  activeZone: string | null;
  labelsVersion: number;
  brush: boolean;
  brushSize: number;
  onPaint: (x: number, y: number) => void;
  onStrokeEnd: () => void;
  onPick: (key: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const painting = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  // Interpola entre eventos para que un trazo rápido no deje huecos.
  const strokeTo = (x: number, y: number) => {
    const from = last.current ?? { x, y };
    const dist = Math.hypot(x - from.x, y - from.y);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, brushSize / 2)));
    for (let k = 1; k <= steps; k++) {
      onPaint(from.x + ((x - from.x) * k) / steps, from.y + ((y - from.y) * k) / steps);
    }
    last.current = { x, y };
  };
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const scale = 2;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width: w, height: h, labels } = gen;
    canvas.width = w * scale;
    canvas.height = h * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    const activeIdx = zones.find((z) => z.zone_key === activeZone)?.index ?? -1;
    const overlay = document.createElement("canvas");
    overlay.width = w;
    overlay.height = h;
    const octx = overlay.getContext("2d")!;
    const img = octx.createImageData(w, h);
    const rgb = LAYER_COLORS.map((hex) => [1, 3, 5].map((o) => parseInt(hex.slice(o, o + 2), 16)));
    for (let i = 0; i < labels.length; i++) {
      const l = labels[i]!;
      if (l === BACKGROUND_LABEL) {
        img.data[i * 4 + 3] = 150; // fondo atenuado
        continue;
      }
      const c = rgb[l % rgb.length]!;
      img.data[i * 4] = c[0]!;
      img.data[i * 4 + 1] = c[1]!;
      img.data[i * 4 + 2] = c[2]!;
      img.data[i * 4 + 3] = l === activeIdx ? 175 : activeIdx >= 0 ? 70 : 120;
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);
  }, [image, gen, zones, activeZone, labelsVersion]);

  const toMap = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * gen.width,
      y: ((e.clientY - rect.top) / rect.height) * gen.height,
      cx: e.clientX - rect.left,
      cy: e.clientY - rect.top,
      ratio: rect.width / gen.width,
    };
  };

  const [ratio, setRatio] = useState(1);

  return (
    <div className="relative">
      <canvas
        ref={canvasRef}
        className="block h-auto w-full touch-none rounded-md bg-[repeating-conic-gradient(#eee_0%_25%,#fff_0%_50%)] [background-size:16px_16px]"
        style={{ cursor: brush ? "none" : "pointer" }}
        onPointerDown={(e) => {
          const p = toMap(e);
          if (brush) {
            painting.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            last.current = null;
            strokeTo(p.x, p.y);
          } else {
            const l = gen.labels[Math.floor(p.y) * gen.width + Math.floor(p.x)];
            const zone = zones.find((z) => z.index === l);
            if (zone) onPick(zone.zone_key);
          }
        }}
        onPointerMove={(e) => {
          const p = toMap(e);
          setCursor({ x: p.cx, y: p.cy });
          setRatio(p.ratio);
          if (painting.current) strokeTo(p.x, p.y);
        }}
        onPointerUp={() => {
          if (painting.current) {
            painting.current = false;
            onStrokeEnd();
          }
        }}
        onPointerLeave={() => setCursor(null)}
      />
      {brush && cursor && (
        <span
          className="pointer-events-none absolute rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.6)]"
          style={{
            left: cursor.x - brushSize * ratio,
            top: cursor.y - brushSize * ratio,
            width: brushSize * ratio * 2,
            height: brushSize * ratio * 2,
          }}
        />
      )}
    </div>
  );
}
