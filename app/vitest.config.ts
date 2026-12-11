import { defineConfig } from "vitest/config";

// Los tests prueban el núcleo y la API sin Cloudflare: la API recibe un almacén en memoria.
export default defineConfig({ test: { include: ["test/**/*.test.ts"], env: { WILLO_HOY: "2026-11-08" } } });
