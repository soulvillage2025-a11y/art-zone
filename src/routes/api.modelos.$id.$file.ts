import { createFileRoute } from "@tanstack/react-router";

// Sirve la foto, el mapa de profundidad y el mapa de capas de cada modelo 3D subido.
export const Route = createFileRoute("/api/modelos/$id/$file")({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const { readModelFile } = await import("@/lib/model3d-storage.server");
        const file = readModelFile(params.id, params.file);
        if (!file) return new Response("No encontrado", { status: 404 });
        return new Response(new Uint8Array(file.body), {
          headers: {
            "content-type": file.type,
            "cache-control": "public, max-age=31536000, immutable",
          },
        });
      },
    },
  },
});
