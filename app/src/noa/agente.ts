/**
 * Noa: una conversación con el asistente, por turnos. No depende de ningún canal:
 * la usa la app web (con voz), pero también un chat, una app nativa o una llamada de teléfono.
 *
 * Un turno:
 *   1. Entra lo que dice la persona: texto, o audio. Con audio, Gemini razona con el audio a la vez
 *      que otra llamada lo transcribe (para enseñarlo y guardarlo): así no se espera a la transcripción.
 *   2. Gemini (modelo barato) decide qué decir y qué herramientas usar.
 *   3. Las herramientas de datos se ejecutan aquí. Las de pantalla se devuelven a la app,
 *      que las ejecuta y manda el resultado en el siguiente turno.
 *   4. Cada cosa sale en cuanto está (eventos): lo oído, cada frase de Noa, cada herramienta usada.
 *      La API pone la voz encima, frase a frase.
 *
 * La sesión (historial y memoria) se guarda en el Durable Object del banco: así cualquier
 * dispositivo o canal puede seguir la misma conversación con su id.
 */

import type { Persona } from "../nucleo/tipos";
import { aBase64, type Contenido, type DeclaracionHerramienta, Gemini, type Parte } from "./gemini";
import { DATOS, ejecutar, HERRAMIENTAS_DATOS, HERRAMIENTAS_PANTALLA, type MemoriaHerramientas } from "./herramientas";
import { instrucciones, personasDeApoyo, saludo } from "./prompt";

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
  audio?: { mime: string; datos: Uint8Array };
  contexto?: string;
  resultados?: { id: string; resultado: unknown }[];
  /** La persona cortó a Noa mientras hablaba: no ha oído entera la última respuesta. */
  interrumpido?: boolean;
}

/** Lo que va pasando en un turno, en orden. */
export type EventoTurno =
  | { tipo: "oido"; texto: string }
  | { tipo: "texto"; texto: string }
  | { tipo: "herramienta"; nombre: string; args: Record<string, unknown>; resultado: unknown };

export interface SalidaTurno {
  /** Lo que ha entendido de la persona, si habló por el micro. */
  oido?: string;
  /** Lo que ha dicho Noa en este turno (puede estar vacío si solo ha usado herramientas de la app). */
  texto: string;
  /** Herramientas que tiene que ejecutar la app. Después, manda sus resultados con `resultados`. */
  llamadas_cliente: LlamadaCliente[];
  /** Herramientas de datos que ha usado Willo en este turno, con su resultado (para pintar la pantalla). */
  herramientas: { nombre: string; args: Record<string, unknown>; resultado: unknown }[];
  /** Noa ha terminado la conversación. */
  fin: boolean;
}

const NOMBRE_HERRAMIENTA = /^[a-z_][a-z0-9_]{0,63}$/i;

export function nuevaSesion(id: string, p: Persona, opciones: { canal?: Canal; nombre?: string; herramientas_cliente?: unknown;
                                                                  declaraciones_cliente?: unknown }): Sesion {
  const ahora = Date.now();
  const nombres = Array.isArray(opciones.herramientas_cliente) ? opciones.herramientas_cliente : [];
  const declaraciones = Array.isArray(opciones.declaraciones_cliente) ? opciones.declaraciones_cliente : [];
  return {
    id, persona_id: p.id, canal: opciones.canal ?? "voz", nombre: (opciones.nombre || p.nombre).slice(0, 60), creada: ahora, actualizada: ahora,
    historial: [],
    herramientas_cliente: nombres.slice(0, 30).map(String).filter((n) => NOMBRE_HERRAMIENTA.test(n)),
    declaraciones_cliente: declaraciones.slice(0, 20).filter(declaracionValida),
    memoria: { pensadas: [] }, contexto: [],
  };
}

/** Una herramienta que declara la app: nombre normal, descripción corta y parámetros pequeños. */
function declaracionValida(d: unknown): d is DeclaracionHerramienta {
  const x = d as DeclaracionHerramienta;
  return !!x && typeof x.name === "string" && NOMBRE_HERRAMIENTA.test(x.name) && typeof x.description === "string"
    && x.description.length <= 1000 && (x.parameters == null || (typeof x.parameters === "object" && JSON.stringify(x.parameters).length <= 4000));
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
  const extra = s.declaraciones_cliente.filter((h) => !conocidas.has(h.name) && cliente.has(h.name));
  return [...HERRAMIENTAS_DATOS, ...pantalla, ...extra];
}

/** Recorta el historial sin dejar a medias una llamada a herramienta (Gemini no acepta respuestas sin su llamada). */
function recortar(h: Contenido[]): Contenido[] {
  if (h.length <= MAX_CONTENIDOS) return h;
  let i = h.length - MAX_CONTENIDOS;
  while (i < h.length && (h[i].role !== "user" || h[i].parts.some((p) => p.functionResponse))) i++;
  return h.slice(i);
}

/** Palabras que la persona puede decir y conviene que el transcriptor conozca. */
function vocabulario(p: Persona, s: Sesion): string[] {
  return [...new Set([s.nombre, ...personasDeApoyo(p), ...(p.circulo_apoyo ?? []).map((m) => m.nombre),
                      ...(p.metas ?? []).map((m) => m.nombre), "Bizum", "hucha", "Willo"])];
}

let contador = 0;
const idLlamada = () => `ll_${Date.now().toString(36)}_${(contador++).toString(36)}`;

export class Agente {
  constructor(private gemini: Gemini, private asistente: string, private muletillas: string[] = [],
              /** Quién transcribe el audio. Por defecto Gemini; la API pone Scribe de ElevenLabs de reserva. */
              private transcribir: (audio: Uint8Array, mime: string, palabras: string[]) => Promise<string> =
                (a, m, p) => gemini.transcribir(a, m, p)) {}

  /**
   * Un turno. `alEvento` recibe cada cosa en cuanto pasa (para hablar antes de que acabe el turno).
   * Si la persona no ha dicho nada (audio sin voz), la conversación no cambia.
   */
  async turno(s: Sesion, p: Persona, entrada: EntradaTurno, alEvento: (e: EventoTurno) => void = () => {}): Promise<SalidaTurno> {
    s.actualizada = Date.now();
    const vacio = (extra: Partial<SalidaTurno> = {}): SalidaTurno => ({ texto: "", llamadas_cliente: [], herramientas: [], fin: !!s.fin, ...extra });

    if (entrada.contexto && !entrada.texto && !entrada.audio && !entrada.resultados) {
      s.contexto.push(entrada.contexto.slice(0, 2000));
      return vacio();
    }
    if (entrada.interrumpido) s.contexto.push(`${s.nombre} te ha cortado: no ha oído entera tu última respuesta.`);

    if (entrada.resultados) {
      if (!s.pendiente) return vacio();
      const porId = new Map(entrada.resultados.map((r) => [r.id, r.resultado]));
      for (const ll of s.pendiente) if (ll.cliente) ll.resultado = porId.has(ll.id) ? porId.get(ll.id) : { error: "La app no ha contestado" };
      cerrarPendiente(s);
      return this.pensar(s, p, alEvento);
    }

    // Si la app estaba ejecutando algo y la persona habla, se da por cancelado (Gemini necesita las respuestas).
    if (s.pendiente) {
      for (const ll of s.pendiente) if (ll.cliente) ll.resultado ??= { error: "Cancelado: la persona ha seguido hablando" };
      cerrarPendiente(s);
    }
    const delante = s.contexto.map((c) => ({ text: `[Contexto] ${c}` }));

    if (!entrada.audio) {
      const texto = (entrada.texto ?? "").trim().slice(0, 4000);
      if (!texto) return vacio();
      s.contexto = [];
      s.historial.push({ role: "user", parts: [...delante, { text: texto }] });
      return this.pensar(s, p, alEvento);
    }

    // Audio: transcribir y razonar a la vez. Los eventos esperan a la transcripción, para salir en orden.
    const antes = { historial: s.historial, memoria: structuredClone(s.memoria), contexto: s.contexto, pendiente: s.pendiente, fin: s.fin };
    const { mime, datos } = entrada.audio;
    const transcripcion = this.transcribir(datos, mime, vocabulario(p, s));
    const mensaje: Contenido = { role: "user", parts: [...delante, { inlineData: { mimeType: mime, data: aBase64(datos) } }] };
    s.contexto = [];
    s.historial = [...s.historial, mensaje];
    const enCola: EventoTurno[] = [];
    let oido: string | null = null;
    const emitir = (e: EventoTurno) => {
      if (oido === null) enCola.push(e);
      else if (oido) alEvento(e);
    };
    const pensado = this.pensar(s, p, emitir).then((r) => ({ r }), (error: Error) => ({ error }));
    let fallo: unknown = null;
    oido = await transcripcion.catch((e) => { fallo = e; return ""; });
    if (!oido) {
      // No ha dicho nada (ruido, una tos) o no se ha podido transcribir: la conversación sigue como estaba
      // y lo pensado se tira. Si fue un fallo, la app lo sabe y vuelve a escuchar.
      await pensado;
      Object.assign(s, antes);
      if (fallo) throw fallo;
      return vacio({ oido: "" });
    }
    // En el historial se queda el texto, no el audio: las próximas llamadas pesan menos.
    mensaje.parts = [...delante, { text: oido }];
    alEvento({ tipo: "oido", texto: oido });
    for (const e of enCola) alEvento(e);
    const resultado = await pensado;
    if ("error" in resultado) throw resultado.error;
    return { ...resultado.r, oido };
  }

  private async pensar(s: Sesion, p: Persona, alEvento: (e: EventoTurno) => void): Promise<SalidaTurno> {
    const sistema = instrucciones({ asistente: this.asistente, nombre: s.nombre, persona: p, canal: s.canal,
                                    muletillas: s.canal === "texto" ? [] : this.muletillas });
    const herramientas = herramientasDeSesion(s);
    const cliente = new Set(s.herramientas_cliente);
    const dicho: string[] = [];
    const usadas: SalidaTurno["herramientas"] = [];

    for (let paso = 0; paso < MAX_PASOS; paso++) {
      s.historial = recortar(s.historial);
      // Gemini quiere que la conversación empiece por la persona: si empieza por el saludo de Noa, se le dice que se abrió.
      const historial = s.historial[0]?.role === "model"
        ? [{ role: "user" as const, parts: [{ text: "[Contexto] Se abre la conversación." }] }, ...s.historial] : s.historial;
      const modelo = await this.gemini.razonar(sistema, historial, herramientas);
      s.historial.push(modelo); // tal cual, con sus firmas de pensamiento: Gemini las pide de vuelta
      const texto = modelo.parts.filter((x) => typeof x.text === "string" && !x.thought).map((x) => x.text).join("").trim();
      if (texto) {
        dicho.push(texto);
        alEvento({ tipo: "texto", texto });
      }
      const llamadas = modelo.parts.filter((x) => x.functionCall);
      if (!llamadas.length) break;

      const enCurso: LlamadaEnCurso[] = llamadas.map(({ functionCall: fc }) => {
        const { name, args = {} } = fc!;
        const esCliente = cliente.has(name);
        let resultado: unknown;
        if (!esCliente) {
          resultado = DATOS.has(name) ? ejecutar(name, args, p, s.memoria) : { error: "Esta herramienta no está disponible aquí" };
          if (DATOS.has(name)) {
            usadas.push({ nombre: name, args, resultado });
            alEvento({ tipo: "herramienta", nombre: name, args, resultado });
          }
        }
        return { id: fc!.id || idLlamada(), idGemini: fc!.id, nombre: name, args, cliente: esCliente, resultado };
      });
      s.pendiente = enCurso;
      const paraCliente = enCurso.filter((ll) => ll.cliente).map(({ id, nombre, args }) => ({ id, nombre, args }));
      if (paraCliente.length) return { texto: dicho.join(" "), llamadas_cliente: paraCliente, herramientas: usadas, fin: false };
      cerrarPendiente(s);
      if (s.memoria.fin) break;
    }
    s.fin = !!s.memoria.fin;
    return { texto: dicho.join(" "), llamadas_cliente: [], herramientas: usadas, fin: s.fin };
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
  const response = valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : { resultado: valor ?? null };
  return { functionResponse: { ...(id ? { id } : {}), name: nombre, response } };
}

function tryJson(t: string): unknown {
  try { return JSON.parse(t); } catch { return t; }
}
