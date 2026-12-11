/**
 * Worker de Willo en Cloudflare: la app (pantallas de la demo), la API de cada banco y Noa.
 *
 *   /                      portada: qué es Willo y que es una demo (enlaces a las pantallas)
 *   /demo, /demo/apoyo, /demo/banco   pantallas de la demo (public/static)
 *   /static/..., /sdk/noa.js          archivos de public/ (van dentro del Worker: scripts/empaquetar-archivos.mjs)
 *   /api/...               API del banco de demostración (las rutas de siempre)
 *   /v1/bancos/{banco}/... API de cualquier banco (con su clave o un token de persona)
 *   /v1/salud              para comprobar que está vivo
 *
 * Antes de llegar al banco, aquí se comprueba quién llama, el tamaño de lo que manda y que no abuse de la IA.
 * Los datos y las conversaciones de cada banco viven en su Durable Object (banco-do.ts).
 */

import { claveDelBanco, crearToken, permisoDe } from "./acceso";
import { ARCHIVOS } from "./archivos.generado";
import { banco as configBanco, type ConfigBanco } from "./bancos/config";
import type { Entorno } from "./entorno";

export { BancoDO } from "./banco-do";

const PANTALLAS: Record<string, string> = {
  // La portada explica que es una demo antes de enseñar la maqueta del banco (y no parece un banco de verdad).
  "/": "/static/inicio.html",
  "/demo": "/static/persona.html",
  "/demo/": "/static/persona.html",
  "/demo/apoyo": "/static/apoyo.html",
  "/demo/banco": "/static/banco.html",
  "/sw.js": "/static/sw.js",
};

/** Lo más grande que se acepta: una foto (8 MB) o un turno con audio (unos 3 MB). */
const MAX_CUERPO = { foto: 10_000_000, normal: 3_500_000 };

/** Rutas que usan la IA (cuestan dinero): llevan límite por persona y minuto. */
const RUTA_IA = /\/(noa\/sesiones(\/[^/]+\/turnos)?|voz\/decir|documentos\/leer|gastos\/transcribir)$/;

/** Cabeceras de seguridad de todas las respuestas. */
const SEGURIDAD: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  // El micro y la cámara, solo para Willo.
  "Permissions-Policy": "microphone=(self), camera=(self), geolocation=(), payment=(), usb=()",
};

const json = (datos: unknown, status = 200, cabeceras: HeadersInit = {}) =>
  new Response(JSON.stringify(datos), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cabeceras } });

/** Añade cabeceras (sin pisar las que ya trae). Se copia la respuesta: las de fetch y redirect no se pueden cambiar. */
function conCabeceras(r: Response, extra: Record<string, string>): Response {
  const nueva = new Response(r.body, r);
  for (const [k, v] of Object.entries(extra)) if (!nueva.headers.has(k)) nueva.headers.set(k, v);
  return nueva;
}

function cors(banco: ConfigBanco, origen: string | null): Record<string, string> {
  if (!origen) return {};
  const todos = banco.origenes.includes("*");
  if (!todos && !banco.origenes.includes(origen)) return {};
  return { "Access-Control-Allow-Origin": todos ? "*" : origen, Vary: "Origin",
           "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
           "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" };
}

/** Un archivo de public/, con ETag para que el navegador no lo baje otra vez si no ha cambiado. */
function archivo(request: Request, ruta: string, cache: string): Response {
  const a = ARCHIVOS[ruta];
  const etag = `"${a.etag}"`;
  const cabeceras: Record<string, string> = { "Content-Type": a.tipo, "Cache-Control": cache, ETag: etag };
  if (a.csp) cabeceras["Content-Security-Policy"] = a.csp;
  // El SDK de voz lo pueden cargar las webs de los bancos.
  if (ruta.startsWith("/sdk/")) Object.assign(cabeceras, { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" });
  if (request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers: cabeceras });
  return new Response(request.method === "HEAD" ? null : a.datos, { headers: cabeceras });
}

/** Rutas que puede usar el token de una persona: las suyas y la voz. */
function permitidaConToken(resto: string, persona: string): boolean {
  return resto.startsWith(`/personas/${encodeURIComponent(persona)}/`) || resto === "/voz" || resto === "/voz/decir" || resto === "/voz/muletillas" || resto === "/lectura_facil/comprobar";
}

async function aLaApi(request: Request, env: Entorno, bancoId: string, resto: string, url: URL): Promise<Response> {
  const banco = configBanco(bancoId);
  if (!banco) return json({ detail: `No existe el banco ${bancoId}` }, 404);
  const cabCors = cors(banco, request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cabCors });

  // Tamaño: se mira antes de leer nada.
  const largo = Number(request.headers.get("Content-Length") ?? 0);
  const maximo = resto.endsWith("/documentos/leer") || resto.endsWith("/gastos/transcribir") ? MAX_CUERPO.foto : MAX_CUERPO.normal;
  if (largo > maximo) return json({ detail: "Lo que has mandado es demasiado grande" }, 413, cabCors);

  let quien = request.headers.get("CF-Connecting-IP") ?? "local";
  if (!banco.publico) {
    const clave = claveDelBanco(env.WILLO_CLAVES_BANCOS, banco.id);
    const permiso = await permisoDe(request.headers.get("Authorization"), banco.id, clave, env.WILLO_SECRETO_TOKENS);
    if (!permiso) return json({ detail: "Falta la clave del banco o un token válido" }, 401, cabCors);
    if (permiso.alcance === "persona" && !permitidaConToken(resto, permiso.persona!))
      return json({ detail: "Este token solo vale para su persona" }, 403, cabCors);
    if (permiso.alcance === "persona") quien = `${permiso.persona}@${quien}`;
    // El servidor del banco pide un token para la app de una persona.
    const t = /^\/personas\/([^/]+)\/token$/.exec(resto);
    if (t && request.method === "POST") {
      if (permiso.alcance !== "banco") return json({ detail: "Solo con la clave del banco" }, 403, cabCors);
      if (!env.WILLO_SECRETO_TOKENS) return json({ detail: "Falta WILLO_SECRETO_TOKENS" }, 503, cabCors);
      const segundos = Number(url.searchParams.get("segundos")) || 900;
      return json(await crearToken(env.WILLO_SECRETO_TOKENS, banco.id, decodeURIComponent(t[1]), segundos), 200, cabCors);
    }
  }

  // La IA cuesta dinero: cada persona tiene un límite por minuto (y el banco, un tope al día en su Durable Object).
  if (request.method === "POST" && RUTA_IA.test(resto) && env.LIMITE_IA) {
    const { success } = await env.LIMITE_IA.limit({ key: `${banco.id}:${quien}` });
    if (!success)
      return json({ detail: "Demasiadas peticiones seguidas. Espera un momento.", texto_lectura_facil: "Espera un momento, por favor. Luego seguimos." },
                  429, { ...cabCors, "Retry-After": "20" });
  }

  const destino = new URL(`/v1/bancos/${banco.id}${resto}${url.search}`, url.origin);
  const cabeceras = new Headers(request.headers);
  cabeceras.set("x-willo-banco", banco.id);
  const stub = env.BANCOS.get(env.BANCOS.idFromName(banco.id));
  let r: Response;
  try {
    // duplex: el cuerpo pasa tal cual, en streaming (sin cargarlo entero en memoria).
    r = await stub.fetch(new Request(destino, { method: request.method, headers: cabeceras, body: request.body, duplex: "half" } as RequestInit));
  } catch (e) {
    console.error("El banco no responde:", e);
    return json({ detail: "Willo no responde ahora. Prueba otra vez en un momento." }, 503, cabCors);
  }
  return Object.keys(cabCors).length ? conCabeceras(r, cabCors) : r;
}

async function atender(request: Request, env: Entorno): Promise<Response> {
  const url = new URL(request.url);
  const ruta = url.pathname;


  if (ruta === "/v1/salud") return json({ ok: true, gemini: !!env.GEMINI_API_KEY, modelo: env.GEMINI_MODELO, voz: env.GEMINI_MODELO_VOZ });

  // Las pantallas: el navegador pregunta siempre si hay versión nueva (así nadie ve una pantalla vieja tras actualizar).
  if (PANTALLAS[ruta]) return archivo(request, PANTALLAS[ruta], "no-cache");

  // La demo de siempre: /api/... es el banco "demo".
  if (ruta.startsWith("/api/")) return aLaApi(request, env, "demo", ruta.slice(4), url);

  const m = /^\/v1\/bancos\/([a-z0-9_-]+)(\/.*)?$/.exec(ruta);
  if (m) return aLaApi(request, env, m[1], m[2] ?? "/", url);

  if (ARCHIVOS[ruta]) return archivo(request, ruta, "public, max-age=300, stale-while-revalidate=86400");
  return json({ detail: "No existe esa página" }, 404);
}

export default {
  async fetch(request: Request, env: Entorno): Promise<Response> {
    return conCabeceras(await atender(request, env), SEGURIDAD);
  },
} satisfies ExportedHandler<Entorno>;
