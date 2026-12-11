/** Ayuda para los tests: una API de la demo en memoria (sin Cloudflare) y un Gemini falso. */

import { crearApi, type AlmacenSesiones } from "../src/api";
import { BANCOS } from "../src/bancos/config";
import { Estado } from "../src/nucleo/estado";
import { fijarHoy } from "../src/nucleo/fecha";
import type { Sesion } from "../src/noa/agente";
import { Gemini } from "../src/noa/gemini";

export const HOY = "2026-11-08";

/** Respuestas de Gemini que se van dando en orden. Guarda lo que se le ha pedido. */
export function geminiFalso(respuestas: unknown[] = []) {
  const pedidos: { url: string; cuerpo: any }[] = [];
  const cola = [...respuestas];
  const f = (async (url: string, init: RequestInit) => {
    pedidos.push({ url: String(url), cuerpo: JSON.parse(String(init.body)) });
    const r = cola.shift();
    if (r instanceof Response) return r;
    if (typeof r === "function") return r(String(url), JSON.parse(String(init.body)));
    return new Response(JSON.stringify(r ?? {}), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { pedidos, cola, gemini: new Gemini({ clave: "clave-de-test", fetch: f }) };
}

/** Respuesta de Gemini con texto y/o llamadas a herramientas. */
export const respuestaModelo = (...partes: Record<string, unknown>[]) => ({ candidates: [{ content: { role: "model", parts: partes } }] });

export function demo(gemini: Gemini = new Gemini({})) {
  fijarHoy(HOY);
  const estado = new Estado(BANCOS.demo.semilla);
  const guardadas = new Map<string, Sesion>();
  const sesiones: AlmacenSesiones = {
    leer: async (id) => guardadas.get(id),
    guardar: async (s) => { guardadas.set(s.id, structuredClone(s)); },
    borrar: async (id) => { guardadas.delete(id); },
  };
  const app = crearApi({ estado, banco: BANCOS.demo, gemini, sesiones });
  const url = (ruta: string) => `http://x/v1/bancos/demo${ruta.replace(/^\/api/, "")}`;
  const llamar = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const init: RequestInit = { method: metodo };
    if (cuerpo instanceof FormData) init.body = cuerpo;
    else if (cuerpo !== undefined) { init.body = JSON.stringify(cuerpo); init.headers = { "Content-Type": "application/json" }; }
    const r = await app.request(url(ruta), init);
    const tipo = r.headers.get("content-type") ?? "";
    return { status: r.status, cabeceras: r.headers, json: tipo.includes("json") ? await r.json() as any : null, r };
  };
  return {
    estado, app, sesiones: guardadas,
    javi: () => estado.persona("javi")!,
    get: (ruta: string) => llamar("GET", ruta),
    post: (ruta: string, cuerpo?: unknown) => llamar("POST", ruta, cuerpo ?? {}),
    put: (ruta: string, cuerpo?: unknown) => llamar("PUT", ruta, cuerpo ?? {}),
    patch: (ruta: string, cuerpo?: unknown) => llamar("PATCH", ruta, cuerpo ?? {}),
    del: (ruta: string) => llamar("DELETE", ruta),
  };
}

/** Un PNG de verdad de 1x1, para mandar como foto. */
export const PNG = Uint8Array.from(atob("iVBORw0KGBoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==".replace("KGBo", "KGgo")), (c) => c.charCodeAt(0));

export function formConFoto(bytes: Uint8Array = PNG, tipo = "image/png", nombre = "foto.png") {
  const f = new FormData();
  f.append("foto", new File([bytes], nombre, { type: tipo }));
  return f;
}
