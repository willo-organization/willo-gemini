/**
 * Noa: una conversación con el asistente, por turnos. No depende de ningún canal:
 * la usa la app web (con voz), pero también un chat, una app nativa o una llamada de teléfono.
 *
 * Un turno:
 *   1. Entra lo que dice la persona (texto, o audio que se transcribe con Gemini).
 *   2. Gemini (modelo barato) decide qué decir y qué herramientas usar.
 *   3. Las herramientas de datos se ejecutan aquí. Las de pantalla se devuelven a la app,
 *      que las ejecuta y manda el resultado en el siguiente turno.
 *   4. Sale el texto de Noa y, si se pide, su voz (Gemini TTS).
 *
 * La sesión (historial y memoria) se guarda en el Durable Object del banco: así cualquier
 * dispositivo o canal puede seguir la misma conversación con su id.
 */

import type { Persona } from "../nucleo/tipos";
import { type Contenido, type DeclaracionHerramienta, Gemini, type Parte } from "./gemini";
import { DATOS, ejecutar, HERRAMIENTAS_DATOS, HERRAMIENTAS_PANTALLA, type MemoriaHerramientas } from "./herramientas";
import { instrucciones, saludo } from "./prompt";

/** Cuántas veces seguidas puede usar herramientas el modelo en un turno, para que nunca se quede en bucle. */
const MAX_PASOS = 6;
/** Turnos que se guardan. Lo más viejo se olvida: la conversación sigue siendo barata. */
const MAX_CONTENIDOS = 40;

export type Canal = "voz" | "texto" | "telefono";

export interface Sesion {
  id: string;
  persona_id: string;
  canal: Canal;
  nombre: string;
  creada: number;
  actualizada: number;
  historial: Contenido[];
  /** Herramientas que ejecuta la app (nombres). */
  herramientas_cliente: string[];
  /** Declaraciones extra que manda la app para herramientas que Willo no conoce. */
  declaraciones_cliente: DeclaracionHerramienta[];
  memoria: MemoriaHerramientas;
  /** Datos que la app ha mandado sin esperar respuesta: van delante del próximo mensaje. */
  contexto: string[];
  /** Llamadas del modelo en curso: unas las ha hecho ya Willo, otras las está haciendo la app. */
  pendiente?: LlamadaEnCurso[];
  fin?: boolean;
}

interface LlamadaEnCurso {
  id: string;
  /** El id que puso Gemini (si puso): va de vuelta en la respuesta. */
  idGemini?: string;
  nombre: string;
  args: Record<string, unknown>;
  cliente: boolean;
  resultado?: unknown;
}

export interface LlamadaCliente {
  id: string;
  nombre: string;
  args: Record<string, unknown>;
}

export interface EntradaTurno {
  texto?: string;
  contexto?: string;
  resultados?: { id: string; resultado: unknown }[];
}

export interface SalidaTurno {
  /** Lo que ha dicho Noa en este turno (puede estar vacío si solo ha usado herramientas de la app). */
  texto: string;
  /** Herramientas que tiene que ejecutar la app. Después, manda sus resultados con `resultados`. */
  llamadas_cliente: LlamadaCliente[];
  /** Noa ha terminado la conversación. */
  fin: boolean;
}

export function nuevaSesion(id: string, p: Persona, opciones: { canal?: Canal; nombre?: string; herramientas_cliente?: string[];
                                                                  declaraciones_cliente?: DeclaracionHerramienta[] }): Sesion {
  const ahora = Date.now();
  return {
    id, persona_id: p.id, canal: opciones.canal ?? "voz", nombre: opciones.nombre || p.nombre, creada: ahora, actualizada: ahora,
    historial: [], herramientas_cliente: (opciones.herramientas_cliente ?? []).slice(0, 30).map(String),
    declaraciones_cliente: (opciones.declaraciones_cliente ?? []).slice(0, 20), memoria: { pensadas: [] }, contexto: [],
  };
}

/** Noa saluda sin gastar modelo: la frase es fija. */
export function saludar(s: Sesion, asistente: string): string {
  const t = saludo({ asistente, nombre: s.nombre });
  s.historial.push({ role: "model", parts: [{ text: t }] });
  return t;
}

function herramientasDeSesion(s: Sesion): DeclaracionHerramienta[] {
  const cliente = new Set(s.herramientas_cliente);
  const pantalla = HERRAMIENTAS_PANTALLA.filter((h) => cliente.has(h.name));
  const conocidas = new Set([...DATOS, ...pantalla.map((h) => h.name)]);
  const extra = s.declaraciones_cliente.filter((h) => h?.name && !conocidas.has(h.name) && cliente.has(h.name));
  return [...HERRAMIENTAS_DATOS, ...pantalla, ...extra];
}

/** Recorta el historial sin dejar a medias una llamada a herramienta (Gemini no acepta respuestas sin su llamada). */
function recortar(h: Contenido[]): Contenido[] {
  if (h.length <= MAX_CONTENIDOS) return h;
  let i = h.length - MAX_CONTENIDOS;
  while (i < h.length && (h[i].role !== "user" || h[i].parts.some((p) => p.functionResponse))) i++;
  return h.slice(i);
}

let contador = 0;
const idLlamada = () => `ll_${Date.now().toString(36)}_${(contador++).toString(36)}`;

export class Agente {
  constructor(private gemini: Gemini, private asistente: string) {}

  async turno(s: Sesion, p: Persona, entrada: EntradaTurno): Promise<SalidaTurno> {
    s.actualizada = Date.now();
    if (entrada.contexto && !entrada.texto && !entrada.resultados) {
      s.contexto.push(entrada.contexto.slice(0, 2000));
      return { texto: "", llamadas_cliente: [], fin: !!s.fin };
    }

    if (entrada.resultados) {
      if (!s.pendiente) return { texto: "", llamadas_cliente: [], fin: !!s.fin };
      const porId = new Map(entrada.resultados.map((r) => [r.id, r.resultado]));
      for (const ll of s.pendiente) if (ll.cliente) ll.resultado = porId.has(ll.id) ? porId.get(ll.id) : { error: "La app no ha contestado" };
      cerrarPendiente(s);
    } else {
      // Si la app estaba ejecutando algo y la persona habla, se da por cancelado (Gemini necesita las respuestas).
      if (s.pendiente) {
        for (const ll of s.pendiente) if (ll.cliente) ll.resultado ??= { error: "Cancelado: la persona ha seguido hablando" };
        cerrarPendiente(s);
      }
      const texto = (entrada.texto ?? "").trim().slice(0, 4000);
      if (!texto) return { texto: "", llamadas_cliente: [], fin: !!s.fin };
      const delante = s.contexto.map((c) => `[Contexto] ${c}`);
      s.contexto = [];
      s.historial.push({ role: "user", parts: [...delante.map((t) => ({ text: t })), { text: texto }] });
    }
    return this.pensar(s, p);
  }

  private async pensar(s: Sesion, p: Persona): Promise<SalidaTurno> {
    const sistema = instrucciones({ asistente: this.asistente, nombre: s.nombre, persona: p, canal: s.canal });
    const herramientas = herramientasDeSesion(s);
    const cliente_ = new Set(s.herramientas_cliente);
    const dicho: string[] = [];

    for (let paso = 0; paso < MAX_PASOS; paso++) {
      s.historial = recortar(s.historial);
      // Gemini quiere que la conversación empiece por la persona: si empieza por el saludo de Noa, se le dice que se abrió.
      const historial = s.historial[0]?.role === "model"
        ? [{ role: "user" as const, parts: [{ text: "[Contexto] Se abre la conversación." }] }, ...s.historial] : s.historial;
      const modelo = await this.gemini.razonar(sistema, historial, herramientas);
      s.historial.push(modelo); // tal cual, con sus firmas de pensamiento: Gemini las pide de vuelta
      const texto = modelo.parts.filter((x) => typeof x.text === "string" && !x.thought).map((x) => x.text).join("").trim();
      if (texto) dicho.push(texto);
      const llamadas = modelo.parts.filter((x) => x.functionCall);
      if (!llamadas.length) break;

      const enCurso: LlamadaEnCurso[] = llamadas.map(({ functionCall: fc }) => {
        const cliente = cliente_.has(fc!.name);
        return { id: fc!.id || idLlamada(), idGemini: fc!.id, nombre: fc!.name, args: fc!.args ?? {}, cliente,
                 resultado: cliente ? undefined
                   : DATOS.has(fc!.name) ? ejecutar(fc!.name, fc!.args ?? {}, p, s.memoria) : { error: "Esta herramienta no está disponible aquí" } };
      });
      s.pendiente = enCurso;
      const paraCliente = enCurso.filter((ll) => ll.cliente).map(({ id, nombre, args }) => ({ id, nombre, args }));
      if (paraCliente.length) return { texto: dicho.join(" "), llamadas_cliente: paraCliente, fin: false };
      cerrarPendiente(s);
      if (s.memoria.fin) break;
    }
    s.fin = !!s.memoria.fin;
    return { texto: dicho.join(" "), llamadas_cliente: [], fin: s.fin };
  }
}

/** Todas las llamadas tienen resultado: van al historial, en el mismo orden en que las pidió el modelo. */
function cerrarPendiente(s: Sesion): void {
  if (!s.pendiente) return;
  s.historial.push({ role: "user", parts: s.pendiente.map((ll) => respuesta(ll.idGemini, ll.nombre, ll.resultado)) });
  s.pendiente = undefined;
}

function respuesta(id: string | undefined, nombre: string, resultado: unknown): Parte {
  // Las apps suelen devolver JSON en un texto: si es un objeto, va tal cual (así Noa lee "texto_lectura_facil").
  const valor = typeof resultado === "string" ? tryJson(resultado) : resultado;
  const response = valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : { resultado: valor };
  return { functionResponse: { ...(id ? { id } : {}), name: nombre, response } };
}

function tryJson(t: string): unknown {
  try { return JSON.parse(t); } catch { return t; }
}
