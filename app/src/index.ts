/**
 * Worker de Willo en Cloudflare: la app (pantallas de la demo), la API de cada banco y Noa.
 *
 *   /                      -> /demo/banco
 *   /demo, /demo/apoyo, /demo/banco   pantallas de la demo (public/static)
 *   /static/..., /sdk/noa.js          archivos de public/ (van dentro del Worker: scripts/empaquetar-archivos.mjs)
 *   /api/...               API del banco de demostración (las rutas de siempre)
 *   /v1/bancos/{banco}/... API de cualquier banco (con su clave o un token de persona)
 *   /v1/salud              para comprobar que está vivo
 *
 * Los datos y las conversaciones de cada banco viven en su Durable Object (banco-do.ts).
 */

import { claveDelBanco, crearToken, permisoDe } from "./acceso";
import { ARCHIVOS } from "./archivos.generado";
import { banco as configBanco, type ConfigBanco } from "./bancos/config";
import type { Entorno } from "./entorno";

export { BancoDO } from "./banco-do";

const PANTALLAS: Record<string, string> = {
  "/demo": "/static/persona.html",
  "/demo/": "/static/persona.html",
  "/demo/apoyo": "/static/apoyo.html",
  "/demo/banco": "/static/banco.html",
  "/sw.js": "/static/sw.js",
};

const json = (datos: unknown, status = 200, cabeceras: HeadersInit = {}) =>
  new Response(JSON.stringify(datos), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cabeceras } });

function cors(banco: ConfigBanco, origen: string | null): Record<string, string> {
  if (!origen) return {};
  const vale = banco.origenes.includes("*") || banco.origenes.includes(origen);
  return vale ? { "Access-Control-Allow-Origin": banco.origenes.includes("*") ? "*" : origen, Vary: "Origin",
                  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
                  "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" } : {};
}

/** Rutas que puede usar el token de una persona: las suyas y la voz. */
function permitidaConToken(resto: string, persona: string): boolean {
  return resto.startsWith(`/personas/${encodeURIComponent(persona)}/`) || resto === "/voz" || resto === "/voz/decir" || resto === "/lectura_facil/comprobar";
}

/** Un archivo de public/, con ETag para que el navegador no lo baje otra vez si no ha cambiado. */
function archivo(request: Request, ruta: string, cache: string): Response {
  const a = ARCHIVOS[ruta];
  const etag = `"${a.etag}"`;
  const cabeceras = { "Content-Type": a.tipo, "Cache-Control": cache, ETag: etag };
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: cabeceras });
  return new Response(request.method === "HEAD" ? null : a.datos, { headers: cabeceras });
}

async function aLaApi(request: Request, env: Entorno, bancoId: string, resto: string, url: URL): Promise<Response> {
  const banco = configBanco(bancoId);
  if (!banco) return json({ detail: `No existe el banco ${bancoId}` }, 404);
  const cabCors = cors(banco, request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cabCors });

  if (!banco.publico) {
    const clave = claveDelBanco(env.WILLO_CLAVES_BANCOS, banco.id);
    const permiso = await permisoDe(request.headers.get("Authorization"), banco.id, clave, env.WILLO_SECRETO_TOKENS);
    if (!permiso) return json({ detail: "Falta la clave del banco o un token válido" }, 401, cabCors);
    if (permiso.alcance === "persona" && !permitidaConToken(resto, permiso.persona!))
      return json({ detail: "Este token solo vale para su persona" }, 403, cabCors);
    // El servidor del banco pide un token para la app de una persona.
    const t = /^\/personas\/([^/]+)\/token$/.exec(resto);
    if (t && request.method === "POST") {
      if (permiso.alcance !== "banco") return json({ detail: "Solo con la clave del banco" }, 403, cabCors);
      if (!env.WILLO_SECRETO_TOKENS) return json({ detail: "Falta WILLO_SECRETO_TOKENS" }, 503, cabCors);
      const segundos = Number(url.searchParams.get("segundos")) || 900;
      return json(await crearToken(env.WILLO_SECRETO_TOKENS, banco.id, decodeURIComponent(t[1]), segundos), 200, cabCors);
    }
  }

  const destino = new URL(`/v1/bancos/${banco.id}${resto}${url.search}`, url.origin);
  const cabeceras = new Headers(request.headers);
  cabeceras.set("x-willo-banco", banco.id);
  const stub = env.BANCOS.get(env.BANCOS.idFromName(banco.id));
  const r = await stub.fetch(new Request(destino, { method: request.method, headers: cabeceras, body: request.body }));
  if (!Object.keys(cabCors).length) return r;
  const conCors = new Response(r.body, r);
  for (const [k, v] of Object.entries(cabCors)) conCors.headers.set(k, v);
  return conCors;
}

export default {
  async fetch(request: Request, env: Entorno): Promise<Response> {
    const url = new URL(request.url);
    const ruta = url.pathname;

    if (ruta === "/") return Response.redirect(new URL("/demo/banco", url).toString(), 302);
    if (ruta === "/v1/salud") return json({ ok: true, gemini: !!env.GEMINI_API_KEY, modelo: env.GEMINI_MODELO, voz: env.GEMINI_MODELO_VOZ });

    // Las pantallas: el navegador pregunta siempre si hay versión nueva (así nadie ve una pantalla vieja tras actualizar).
    if (PANTALLAS[ruta]) return archivo(request, PANTALLAS[ruta], "no-cache");

    // La demo de siempre: /api/... es el banco "demo".
    if (ruta.startsWith("/api/")) return aLaApi(request, env, "demo", ruta.slice(4), url);

    const m = /^\/v1\/bancos\/([a-z0-9_-]+)(\/.*)?$/.exec(ruta);
    if (m) return aLaApi(request, env, m[1], m[2] ?? "/", url);

    if (ARCHIVOS[ruta]) return archivo(request, ruta, "public, max-age=300");
    return json({ detail: "No existe esa página" }, 404);
  },
} satisfies ExportedHandler<Entorno>;
