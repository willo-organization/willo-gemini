// Mete los archivos de public/ (pantallas de la demo, iconos y el SDK de Noa) dentro del Worker,
// en src/archivos.generado.ts. Así se publica todo en un solo paso, sin subir archivos aparte.
// Lo lanza wrangler antes de publicar o de `wrangler dev` (build.command en wrangler.jsonc).
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, sep } from "node:path";

const RAIZ = new URL("..", import.meta.url).pathname;
const PUBLIC = join(RAIZ, "public");
const TIPOS = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".txt": "text/plain; charset=utf-8", ".jpg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2",
};
const TEXTO = /^(text\/|application\/(javascript|json|manifest\+json)|image\/svg)/;

const todos = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? todos(join(dir, n)) : [join(dir, n)]));

/** CSP de una pantalla: sus scripts en línea, por su huella SHA-256; nada de fuera salvo la analítica de Cloudflare. */
function cspDe(html) {
  const huellas = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
  return [
    "default-src 'self'",
    `script-src 'self' blob: ${huellas.join(" ")} https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "connect-src 'self' https://cloudflareinsights.com",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "object-src 'none'",
  ].join("; ");
}

const lineas = [];
for (const f of todos(PUBLIC).sort()) {
  const ruta = "/" + relative(PUBLIC, f).split(sep).join("/");
  const ext = ruta.slice(ruta.lastIndexOf("."));
  const tipo = TIPOS[ext];
  if (!tipo) throw new Error(`No sé qué tipo es ${ruta}: añádelo a TIPOS`);
  const bytes = readFileSync(f);
  const etag = createHash("sha1").update(bytes).digest("hex").slice(0, 16);
  // Las pantallas llevan su política de seguridad (CSP): solo se ejecutan sus propios scripts, por su huella.
  const csp = ext === ".html" ? cspDe(bytes.toString("utf8")) : null;
  const datos = TEXTO.test(tipo) ? `texto(${JSON.stringify(bytes.toString("utf8"))})` : `bin(${JSON.stringify(bytes.toString("base64"))})`;
  lineas.push(`  ${JSON.stringify(ruta)}: { tipo: ${JSON.stringify(tipo)}, etag: ${JSON.stringify(etag)},${csp ? ` csp: ${JSON.stringify(csp)},` : ""} datos: ${datos} },`);
}

writeFileSync(join(RAIZ, "src", "archivos.generado.ts"), `// GENERADO por scripts/empaquetar-archivos.mjs a partir de public/. No lo edites: edita public/.
/* eslint-disable */
const texto = (t: string) => new TextEncoder().encode(t);
const bin = (b: string) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

export interface Archivo { tipo: string; etag: string; csp?: string; datos: Uint8Array }

export const ARCHIVOS: Record<string, Archivo> = {
${lineas.join("\n")}
};
`);
console.log(`archivos.generado.ts: ${lineas.length} archivos de public/`);
