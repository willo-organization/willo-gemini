/** Ayuda para los tests: una API de la demo en memoria (sin Cloudflare) y un Gemini falso. */

import { crearApi, type AlmacenSesiones } from "../src/api";
import { BANCOS } from "../src/bancos/config";
import { Estado } from "../src/nucleo/estado";
import { fijarHoy } from "../src/nucleo/fecha";
import type { Sesion } from "../src/noa/agente";
import { ElevenLabs } from "../src/noa/elevenlabs";
import { Gemini, olvidarFormas } from "../src/noa/gemini";
import type { CacheVoz } from "../src/noa/locutor";
import { olvidarAgotados } from "../src/noa/voz";

export const HOY = "2026-11-08";

/**
 * Gemini falso que contesta según lo que se le pide (para turnos en directo, donde las peticiones van a la vez):
 * transcripciones, pasos de Noa y voz en streaming salen cada uno de su cola.
 */
export function geminiPorTipo(colas: { transcribir?: unknown[]; razonar?: unknown[]; voz?: unknown[] }) {
  const pedidos: { tipo: string; url: string; cuerpo: any }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const cuerpo = JSON.parse(String(init.body));
    const tipo = cuerpo.generationConfig?.responseModalities ? "voz"
      : String(cuerpo.systemInstruction?.parts?.[0]?.text ?? "").startsWith("Transcribes") ? "transcribir" : "razonar";
    pedidos.push({ tipo, url: String(url), cuerpo });
    const r = (colas as any)[tipo]?.shift();
    if (r instanceof Response) return r;
    return new Response(JSON.stringify(r ?? {}), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { pedidos, gemini: new Gemini({ clave: "clave-de-test", fetch: f }) };
}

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
/** Lee una respuesta NDJSON (turno en directo) entera: una lista de eventos. */
export async function eventos(r: Response): Promise<any[]> {
  return (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

/** Respuesta de Gemini en streaming (SSE) con trozos de audio PCM. */
export function sseAudio(...trozos: Uint8Array[]): Response {
  const cuerpo = trozos.map((t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: btoa(String.fromCharCode(...t)) } }] } }] })}\r\n\r\n`).join("");
  return new Response(cuerpo, { headers: { "Content-Type": "text/event-stream" } });
}

export const respuestaModelo = (...partes: Record<string, unknown>[]) => ({ candidates: [{ content: { role: "model", parts: partes } }] });

export function demo(gemini: Gemini = new Gemini({}), opciones: { gastarIA?: () => Promise<boolean>; cache?: boolean;
                                                                  eleven?: ElevenLabs; ordenVoz?: ("gemini" | "elevenlabs")[] } = {}) {
  fijarHoy(HOY);
  olvidarFormas();
  olvidarAgotados();
  const estado = new Estado(BANCOS.demo.semilla);
  const guardadas = new Map<string, Sesion>();
  const sesiones: AlmacenSesiones = {
    leer: async (id) => guardadas.get(id),
    guardar: async (s) => { guardadas.set(s.id, structuredClone(s)); },
    borrar: async (id) => { guardadas.delete(id); },
  };
  const voces = new Map<string, Uint8Array>();
  const cacheVoz: CacheVoz | undefined = opciones.cache ? {
    leer: async (k) => voces.get(k),
    guardar: async (k, v) => { voces.set(k, v); },
  } : undefined;
  let guardados = 0;
  const app = crearApi({ estado, banco: BANCOS.demo, gemini, sesiones, cacheVoz, gastarIA: opciones.gastarIA, eleven: opciones.eleven, ordenVoz: opciones.ordenVoz,
                         guardarEstado: async () => { guardados++; } });
  const url = (ruta: string) => `http://x/v1/bancos/demo${ruta.replace(/^\/api/, "")}`;
  const llamar = async (metodo: string, ruta: string, cuerpo?: unknown) => {
    const init: RequestInit = { method: metodo };
    if (cuerpo instanceof FormData) init.body = cuerpo;
    else if (cuerpo !== undefined) { init.body = JSON.stringify(cuerpo); init.headers = { "Content-Type": "application/json" }; }
    const r = await app.request(url(ruta), init);
    const tipo = r.headers.get("content-type") ?? "";
    return { status: r.status, cabeceras: r.headers, json: tipo.startsWith("application/json") ? await r.json() as any : null, r };
  };
  return {
    estado, app, sesiones: guardadas, voces, guardados: () => guardados,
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

/** ElevenLabs falso: contesta en orden y guarda lo que se le pide (ruta, cabeceras y cuerpo). */
export function elevenFalso(respuestas: unknown[] = [], extra: { agente?: string } = {}) {
  const pedidos: { url: string; metodo: string; cabeceras: Headers; cuerpo: any }[] = [];
  const cola = [...respuestas];
  const f = (async (url: string, init: RequestInit) => {
    const cuerpo = init.body instanceof FormData ? init.body : init.body ? JSON.parse(String(init.body)) : null;
    pedidos.push({ url: String(url), metodo: init.method ?? "GET", cabeceras: new Headers(init.headers), cuerpo });
    const r = cola.shift();
    if (r instanceof Response) return r;
    return new Response(JSON.stringify(r ?? {}), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { pedidos, eleven: new ElevenLabs({ clave: "clave-eleven", fetch: f, agente: extra.agente }) };
}

/** Audio PCM de 16 bits tal como lo da ElevenLabs con output_format=pcm_24000. */
export const pcmEleven = (n = 4800) => new Response(new Uint8Array(n).fill(7), { headers: { "Content-Type": "audio/pcm" } });
