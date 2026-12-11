import { defineConfig } from "vitest/config";

// Los tests prueban el núcleo, la API y el Worker sin Cloudflare: la API recibe un almacén en memoria
// y "cloudflare:workers" se cambia por una versión falsa.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], env: { WILLO_HOY: "2026-11-08" } },
  resolve: { alias: { "cloudflare:workers": new URL("./test/falso-cloudflare.ts", import.meta.url).pathname } },
});
