import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { toModelAssets, type Model3DAssets } from "@/lib/model3d-types";

async function publishedModels() {
  try {
    const { publicModelStore } = await import("@/lib/model3d-backend.server");
    const store = await publicModelStore();
    return await store.list({ drafts: false });
  } catch (err) {
    // El catálogo curado debe seguir funcionando aunque los modelos 3D fallen.
    console.warn("[models3d] No se pudieron leer los modelos publicados:", err);
    return [];
  }
}

function publicClient() {
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
  return createClient<Database>(process.env["SUPABASE_URL"]!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`)
          h.delete("Authorization");
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

// The store only offers the curated local catalog (Buda de la Bendición with the
// precise zone selector). Legacy Supabase products (buda-meditacion, buda-sonriente,
// cabeza-zen) are intentionally excluded from the storefront.
export const listProducts = createServerFn({ method: "GET" }).handler(async () => {
  const { EXTRA_PRODUCTS } = await import("@/lib/catalog-data");
  const curated = [...EXTRA_PRODUCTS]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      category: p.category,
      description: p.description,
      svg_variant: p.svg_variant,
      base_price: p.base_price,
      price_per_zone: p.price_per_zone,
      production_days: p.production_days,
      image_url: p.image_url as string | undefined,
      is_3d: false,
      zone_count: p.zones.length,
    }));
  // Budas subidos por el taller desde /admin/modelos (modelo 3D generado).
  const uploaded = (await publishedModels()).map((m) => ({
    id: m.id,
    slug: m.slug,
    name: m.name,
    category: m.category,
    description: m.description,
    svg_variant: "modelo_3d",
    base_price: m.base_price,
    price_per_zone: 0,
    production_days: m.production_days,
    image_url: toModelAssets(m).imageUrl as string | undefined,
    is_3d: true,
    zone_count: m.zones.length,
  }));
  return [...curated, ...uploaded];
});

export const getProductDetail = createServerFn({ method: "GET" })
  .inputValidator((input: { slug: string }) => z.object({ slug: z.string() }).parse(input))
  .handler(async ({ data }) => {
    const sb = publicClient();
    const { EXTRA_PRODUCTS } = await import("@/lib/catalog-data");

    // Palette lookup
    let palette: Array<{ id: string; name: string; hex: string; pantone: string | null; family: string }> = [];
    try {
      const { data: palData } = await sb
        .from("palette_colors")
        .select("id, name, hex, pantone, family")
        .eq("active", true)
        .order("sort_order");
      if (palData) palette = palData;
    } catch (err) {
      console.warn("[getProductDetail] Palette remote error:", err);
    }

    // Check extra products first
    const extra = EXTRA_PRODUCTS.find((p) => p.slug === data.slug);
    if (extra) {
      return {
        product: {
          id: extra.id,
          slug: extra.slug,
          name: extra.name,
          category: extra.category,
          description: extra.description,
          svg_variant: extra.svg_variant,
          base_price: extra.base_price,
          price_per_zone: extra.price_per_zone,
          production_days: extra.production_days,
          image_url: extra.image_url,
        },
        zones: extra.zones.map((z) => ({
          zone_key: z.zone_key,
          zone_name: z.zone_name,
          default_hex: z.default_hex,
          sort_order: z.sort_order,
          original_hex: z.original_hex,
          original_color_name: z.original_color_name,
          original_finish: z.original_finish,
        })),
        palette,
        model3d: null as Model3DAssets | null,
      };
    }

    const uploaded = (await publishedModels()).find((m) => m.slug === data.slug);
    if (uploaded) {
      const assets = toModelAssets(uploaded);
      return {
        product: {
          id: uploaded.id,
          slug: uploaded.slug,
          name: uploaded.name,
          category: uploaded.category,
          description: uploaded.description,
          svg_variant: "modelo_3d",
          base_price: uploaded.base_price,
          price_per_zone: 0,
          production_days: uploaded.production_days,
          image_url: assets.imageUrl,
        },
        zones: uploaded.zones.map((z, i) => ({
          zone_key: z.zone_key,
          zone_name: z.zone_name,
          default_hex: z.default_hex,
          sort_order: i + 1,
          original_hex: z.original_hex,
          original_color_name: z.original_color_name,
          original_finish: z.original_finish,
        })),
        palette,
        model3d: assets as Model3DAssets | null,
      };
    }

    // Only curated catalog products are sold; legacy remote products are not exposed.
    return null;
  });

const zoneSchema = z.object({
  zone_key: z.string().max(60),
  zone_name: z.string().max(80),
  color_name: z.string().max(80),
  hex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  finish: z.enum(["Original", "Mate", "Brillante", "Metálico"]),
});

const orderSchema = z.object({
  product_id: z.string().min(1).max(100),
  customer_name: z.string().trim().min(2).max(100),
  customer_email: z.string().trim().email().max(255),
  customer_phone: z.string().trim().min(7).max(30),
  shipping_address: z.string().trim().max(300).default(""),
  delivery_method: z.enum(["cliente_envia", "compra_pieza"]),
  notes: z.string().trim().max(1000).default(""),
  customization: z.array(zoneSchema).min(1).max(20),
});

// In-memory fallback for local development or when service_role key is not configured
const fallbackOrders: Array<{
  id: string;
  order_code: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  shipping_address: string;
  delivery_method: string;
  product_id: string | null;
  product_name: string;
  customization: unknown;
  notes: string;
  estimated_total: number;
  status: string;
  created_at: string;
}> = [];

export const createOrder = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => orderSchema.parse(input))
  .handler(async ({ data }) => {
    const sb = publicClient();
    const { saveStoredOrder } = await import("@/lib/order-storage.server");
    const { EXTRA_PRODUCTS } = await import("@/lib/catalog-data");

    const extra = EXTRA_PRODUCTS.find((p) => p.id === data.product_id);
    let product = extra
      ? { id: extra.id, name: extra.name, base_price: extra.base_price, price_per_zone: extra.price_per_zone }
      : null;
    let zones: Array<{ zone_key: string; default_hex: string }> | null = extra ? extra.zones : null;

    if (!product) {
      const uploaded = (await publishedModels()).find((m) => m.id === data.product_id);
      if (uploaded) {
        product = {
          id: uploaded.id,
          name: uploaded.name,
          base_price: uploaded.base_price,
          price_per_zone: 0,
        };
        zones = uploaded.zones;
      }
    }

    if (!product) {
      const { data: remoteProduct, error: pErr } = await sb
        .from("products")
        .select("id, name, base_price, price_per_zone")
        .eq("id", data.product_id)
        .maybeSingle();
      if (pErr) throw new Error(pErr.message);
      if (!remoteProduct) throw new Error("Producto no disponible");
      product = remoteProduct;

      const { data: remoteZones } = await sb
        .from("product_zones")
        .select("zone_key, default_hex")
        .eq("product_id", product.id);
      zones = remoteZones ?? [];
    }

    const defaults = new Map((zones ?? []).map((z) => [z.zone_key, z.default_hex.toLowerCase()]));

    const surcharge: Record<string, number> = {
      Original: 0,
      Mate: 0,
      Brillante: 8000,
      "Metálico": 15000,
    };
    let total = product.base_price;
    for (const z of data.customization) {
      const finishExtra = surcharge[z.finish] ?? 0;
      total += finishExtra;
    }

    const year = new Date().getFullYear();
    const code = `TLP-${year}-${Math.floor(1000 + Math.random() * 9000)}`;

    const orderRecord = {
      id: crypto.randomUUID(),
      order_code: code,
      customer_name: data.customer_name,
      customer_email: data.customer_email,
      customer_phone: data.customer_phone,
      shipping_address: data.shipping_address,
      delivery_method: data.delivery_method,
      product_id: product.id,
      product_name: product.name,
      customization: data.customization,
      notes: data.notes,
      estimated_total: total,
      status: "pendiente_aprobacion",
      created_at: new Date().toISOString(),
    };

    // Always persist to local file store
    saveStoredOrder(orderRecord);

    // Also attempt Supabase insert if service role key is available
    if (process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
      try {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        await supabaseAdmin.from("orders").insert({
          order_code: code,
          customer_name: data.customer_name,
          customer_email: data.customer_email,
          customer_phone: data.customer_phone,
          shipping_address: data.shipping_address,
          delivery_method: data.delivery_method,
          product_id: product.id,
          product_name: product.name,
          customization: data.customization,
          notes: data.notes,
          estimated_total: total,
          status: "pendiente_aprobacion",
        });
      } catch (err) {
        console.warn("[createOrder] Supabase remote insert error:", err);
      }
    }

    return {
      order_code: code,
      estimated_total: total,
      product_name: product.name,
      customer_name: data.customer_name,
      customer_email: data.customer_email,
      customer_phone: data.customer_phone,
      delivery_method: data.delivery_method,
      shipping_address: data.shipping_address,
      notes: data.notes,
      customization: data.customization,
    };
  });

export const listOrders = createServerFn({ method: "GET" }).handler(async () => {
  const { getStoredOrders } = await import("@/lib/order-storage.server");
  const localOrders = getStoredOrders();

  // Also query Supabase if service role key exists
  if (process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: remoteOrders } = await supabaseAdmin
        .from("orders")
        .select(
          "id, order_code, customer_name, customer_email, customer_phone, shipping_address, delivery_method, product_name, customization, notes, estimated_total, status, created_at",
        )
        .order("created_at", { ascending: false });

      if (remoteOrders && remoteOrders.length > 0) {
        const existingCodes = new Set(localOrders.map((o) => o.order_code));
        for (const ro of remoteOrders) {
          if (!existingCodes.has(ro.order_code)) {
            localOrders.push(ro as unknown as typeof localOrders[0]);
          }
        }
      }
    } catch (err) {
      console.warn("[listOrders] Remote query warning:", err);
    }
  }

  // Sort descending by created_at
  localOrders.sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  return localOrders;
});

export const updateOrderStatus = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        id: z.string(),
        status: z.enum([
          "pendiente_aprobacion",
          "esperando_producto",
          "en_pintura",
          "control_calidad",
          "enviado",
        ]),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { updateStoredOrderStatus } = await import("@/lib/order-storage.server");
    updateStoredOrderStatus(data.id, data.status);

    if (process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
      try {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        await supabaseAdmin.from("orders").update({ status: data.status }).eq("id", data.id);
      } catch (err) {
        console.warn("[updateOrderStatus] Remote update error:", err);
      }
    }

    return { ok: true };
  });
