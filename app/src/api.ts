/**
 * API de Willo (Hono). Cada banco tiene la suya en /v1/bancos/{banco}/...; la demo, además, en /api/...
 *
 * Las rutas son las mismas que tenía el backend de Python (FastAPI), con las mismas respuestas,
 * para que las pantallas y cualquier app del banco funcionen igual. Lo nuevo:
 *   - /personas/{id}/noa/...  conversación con Noa por turnos (voz o texto), para cualquier canal.
 *   - /voz/decir              texto -> voz de Noa con Gemini TTS.
 *
 * Esta API se ejecuta dentro del Durable Object del banco (banco-do.ts): recibe su estado ya cargado.
 */

import { type Context, Hono } from "hono";
import type { ConfigBanco } from "./bancos/config";
import * as apoyo from "./nucleo/apoyo";
import * as avisos from "./nucleo/avisos";
import * as compras from "./nucleo/compras";
import * as documentos from "./nucleo/documentos";
import { comprobar as comprobarLecturaFacil, euros } from "./nucleo/easyread";
import type { Estado } from "./nucleo/estado";
import * as estafas from "./nucleo/estafas";
import { esFechaValida, hoy } from "./nucleo/fecha";
import * as gastos from "./nucleo/gastos";
import * as huchas from "./nucleo/huchas";
import * as informe from "./nucleo/informe";
import * as limites from "./nucleo/limites";
import { ErrorApi, type Persona } from "./nucleo/tipos";
import { Agente, type Canal, type EntradaTurno, nuevaSesion, saludar, type Sesion } from "./noa/agente";
import { type CacheVoz, claveVoz, Locutor } from "./noa/locutor";
import { aBase64, deBase64, ErrorGemini, type Gemini, SinClave } from "./noa/gemini";
import { ElevenLabs } from "./noa/elevenlabs";
import { motorElevenLabs, motorGemini, type MotorVoz, type NombreMotor, type PreferenciasVoz, Voces } from "./noa/voz";
import * as servicio from "./servicio";

export interface AlmacenSesiones {
  leer(id: string): Promise<Sesion | undefined>;
  guardar(s: Sesion): Promise<void>;
  borrar(id: string): Promise<void>;
}

export interface ContextoApi {
  estado: Estado;
  banco: ConfigBanco;
  gemini: Gemini;
  sesiones: AlmacenSesiones;
  /** Teléfono de verdad de una persona (secreto WILLO_TELEFONO_JAVI...), para no ponerlo en el repo. */
  telefono?: (personaId: string) => string | undefined;
  /** Si es false, el reset de la demo no está permitido. */
  permitirReset?: boolean;
  /** Voz ya generada (saludos, frases fijas): no se vuelve a pedir a Gemini. */
  cacheVoz?: CacheVoz;
  /** Guarda el estado del banco. Lo llama un turno en directo cuando termina (después de responder). */
  guardarEstado?: () => Promise<void>;
  /** Apunta un uso de la IA. false si el banco ya ha gastado lo de hoy. */
  gastarIA?: () => Promise<boolean>;
  /** Mantiene vivo el trabajo que sigue después de responder (el Durable Object no se duerme). */
  esperar?: (p: Promise<unknown>) => void;
  /** ElevenLabs (opcional): otro motor de voz, transcripción de reserva y agentes de ElevenLabs Agents. */
  eleven?: ElevenLabs;
  /** Orden de los motores de voz, si no es el del banco (variable VOZ_MOTORES). */
  ordenVoz?: NombreMotor[];
}

// ---------- Validación (lo que antes hacía Pydantic) ----------

type Cuerpo = Record<string, any>;

function falla(campo: string, mensaje: string): never {
  throw new ErrorApi(422, mensaje, { detail: [{ loc: ["body", campo], msg: mensaje, type: "value_error" }] });
}

function texto(b: Cuerpo, campo: string, o: { opcional?: boolean; max?: number; min?: number } = {}): string | undefined {
  const v = b[campo];
  if (v == null) {
    if (o.opcional) return undefined;
    falla(campo, "Falta este campo");
  }
  if (typeof v !== "string") falla(campo, "Tiene que ser un texto");
  if (o.max != null && v.length > o.max) falla(campo, `Como mucho ${o.max} caracteres`);
  if (o.min != null && v.length < o.min) falla(campo, `Como poco ${o.min} caracteres`);
  return v;
}

function numero(b: Cuerpo, campo: string, o: { opcional?: boolean; gt?: number; ge?: number; le?: number } = {}): number | undefined {
  const v = b[campo];
  if (v == null) {
    if (o.opcional) return undefined;
    falla(campo, "Falta este campo");
  }
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) falla(campo, "Tiene que ser un número");
  if (o.gt != null && !(n > o.gt)) falla(campo, `Tiene que ser mayor que ${o.gt}`);
  if (o.ge != null && !(n >= o.ge)) falla(campo, `Tiene que ser ${o.ge} o más`);
  if (o.le != null && !(n <= o.le)) falla(campo, `Tiene que ser ${o.le} o menos`);
  return n;
}

/** Un importe de dinero. Más de 1.000.000 € es un error que se dice en lectura fácil (y se avisa al círculo). */
function importe(b: Cuerpo, campo: string, p: Persona | undefined, o: { opcional?: boolean; gt?: number; ge?: number } = {}): number | undefined {
  const n = numero(b, campo, o);
  if (n != null && n > limites.LIMITE_APP)
    throw new limites.FueraDeLimite(limites.TEXTO_LIMITE_APP, "limite_app",
      `${p?.nombre ?? "La persona"} ha intentado una operación de ${euros(n)}. El importe no es válido.`, 422);
  return n;
}

const booleano = (b: Cuerpo, campo: string, defecto: boolean): boolean => {
  const v = b[campo];
  if (v == null) return defecto;
  if (typeof v !== "boolean") falla(campo, "Tiene que ser true o false");
  return v;
};

function opcion<T extends string>(b: Cuerpo, campo: string, opciones: readonly T[], defecto?: T): T {
  const v = b[campo] ?? defecto;
  if (!opciones.includes(v)) falla(campo, `Tiene que ser uno de: ${opciones.join(", ")}`);
  return v;
}

async function cuerpo(c: Context): Promise<Cuerpo> {
  try {
    const b = await c.req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) return b;
  } catch { /* abajo */ }
  throw new ErrorApi(422, "El cuerpo tiene que ser un objeto JSON");
}

function preferenciasVoz(v: unknown): PreferenciasVoz {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const velocidad = typeof o.velocidad === "number" ? Math.min(Math.max(o.velocidad, 0.7), 1.2) : 1;
  return { voz: o.voz === "masculina" ? "masculina" : "femenina", velocidad, formato: o.formato === "mulaw" ? "mulaw" : "wav" };
}

/** El audio de una frase cabe de sobra: 2 MB en base64 son más de 45 segundos de WAV a 16 kHz. */
const MAX_AUDIO_BASE64 = 2_800_000;

/** Un error para la app, sin detalles internos (esos van al registro). */
function describirError(e: unknown): { status: number; detail: string } {
  if (e instanceof ErrorApi) return { status: e.status, detail: e.message };
  if (e instanceof SinClave) return { status: 503, detail: "Falta GEMINI_API_KEY: la voz y la IA de Noa no están configuradas." };
  if (e instanceof ErrorGemini) {
    console.error(e.message);
    return e.status === 429 ? { status: 503, detail: "Noa está muy ocupada ahora. Prueba otra vez en un momento." }
                            : { status: 502, detail: "Gemini no ha respondido bien. Prueba otra vez en un rato." };
  }
  console.error(e);
  return { status: 500, detail: "Error interno" };
}

// ---------- La API ----------

export function crearApi(ctx: ContextoApi): Hono {
  const app = new Hono().basePath(`/v1/bancos/${ctx.banco.id}`);
  const { estado, banco, gemini } = ctx;
  const eleven = ctx.eleven ?? new ElevenLabs({});
  const motores: Record<NombreMotor, MotorVoz> = { gemini: motorGemini(gemini, banco), elevenlabs: motorElevenLabs(eleven, banco) };
  const voces = new Voces((ctx.ordenVoz?.length ? ctx.ordenVoz : banco.motoresVoz).map((n) => motores[n]).filter(Boolean));
  /** Gemini transcribe; si no puede (cuota, fallo), Scribe de ElevenLabs. */
  const transcribir = async (audio: Uint8Array, mime: string, palabras: string[] = []): Promise<string> => {
    if (!gemini.disponible && eleven.disponible) return eleven.transcribir(audio, mime);
    try {
      return await gemini.transcribir(audio, mime, palabras);
    } catch (e) {
      if (!eleven.disponible) throw e;
      console.error("Gemini no ha podido transcribir; se usa Scribe de ElevenLabs:", (e as Error).message);
      return eleven.transcribir(audio, mime);
    }
  };
  const agente = new Agente(gemini, banco.asistente, banco.muletillas, transcribir);

  const persona = (id: string): Persona => {
    const p = estado.persona(id);
    if (!p) throw new ErrorApi(404, `No existe la persona ${id}`);
    return p;
  };
  const delCirculo = (p: Persona, id: string) => {
    const m = apoyo.miembro(p, id);
    if (!m) throw new ErrorApi(404, `${id} no está en el círculo de apoyo`);
    return m;
  };
  const P = (c: Context) => persona(c.req.param("persona_id")!);
  const telefono = (p: Persona) => ctx.telefono?.(p.id) || p.telefono || null;

  /** Un pago que no se apunta. Si el límite lo pide, se avisa al círculo al momento. */
  app.onError((e, c) => {
    if (e instanceof limites.FueraDeLimite) {
      const p = estado.persona(c.req.param("persona_id") ?? "");
      const avisados = p && e.paraApoyo ? limites.avisarBloqueo(p, e.paraApoyo) : [];
      const t = avisados.length ? `${e.texto} Se lo he dicho a ${avisados.join(" y ")}.` : e.texto;
      return c.json({ error: e.codigo, texto_lectura_facil: t, avisados }, e.status as 409);
    }
    if (e instanceof ErrorApi) return c.json(e.cuerpo ?? { detail: e.message }, e.status as 400);
    const { status, detail } = describirError(e);
    return c.json({ detail }, status as 500);
  });

  // ---------- Banco y personas ----------

  app.get("/", (c) => c.json({ banco: banco.id, nombre: banco.nombre, asistente: banco.asistente, hoy: hoy().iso }));

  app.get("/personas", (c) => c.json(Object.values(estado.personas).map((p) => ({ id: p.id, nombre: p.nombre, tipo: p.tipo, telefono: telefono(p) }))));

  /** Herramienta de Noa: cuánto queda en cada hucha este mes. */
  app.get("/personas/:persona_id/presupuesto", (c) => c.json(huchas.presupuesto(P(c))));

  /** Herramienta de Noa: qué pagos fijos hay este mes y si ya se han pagado. Willo no paga nada. */
  app.get("/personas/:persona_id/pagos_del_mes", (c) => c.json(huchas.pagosDelMes(P(c))));

  /** ¿Puedo comprarlo? Da cifras, no recomienda. */
  app.post("/personas/:persona_id/evaluar_compra", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const imp = importe(b, "importe", p, { gt: 0 })!;
    const concepto = texto(b, "concepto")!;
    const hucha = texto(b, "hucha", { opcional: true });
    const antesCrudo = b.antes ?? [];
    if (!Array.isArray(antesCrudo) || antesCrudo.length > 20) falla("antes", "Como mucho 20 compras");
    const antes = antesCrudo.map((a: Cuerpo) => ({ concepto: texto(a, "concepto", { max: 120 })!, importe: importe(a, "importe", p, { gt: 0 })! }));
    return c.json(servicio.evaluarCompra(p, imp, concepto, hucha, antes));
  });

  /** Guarda lo que decidió la persona. La app respeta la decisión. */
  app.post("/personas/:persona_id/decisiones", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    return c.json(servicio.registrarDecision(p, {
      concepto: texto(b, "concepto")!, importe: importe(b, "importe", p, { ge: 0 })!,
      decision: opcion(b, "decision", ["comprar", "esperar", "hablarlo"] as const),
      palabras_persona: texto(b, "palabras_persona", { opcional: true }) ?? "", pidio_apoyo: booleano(b, "pidio_apoyo", false),
      compartir: booleano(b, "compartir", true), hucha: texto(b, "hucha", { opcional: true }) ?? null, pagado: booleano(b, "pagado", false),
    }));
  });

  app.get("/personas/:persona_id/decisiones", (c) => c.json(P(c).decisiones));

  /** Lo que ha decidido comprar (aún sin pagar) y lo que ya ha pagado este mes. Lo decidido caduca a los 7 días. */
  app.get("/personas/:persona_id/compras", (c) => {
    const p = P(c);
    return c.json({ pendientes: compras.pendientes(p), pagadas: compras.pagadasEsteMes(p), dias_caducidad: compras.DIAS_CADUCIDAD });
  });

  /**
   * La app del banco: saldo de la cuenta, ahorro y últimos movimientos. Sale de los mismos datos que usa Willo.
   * total = saldo final del informe anual (cuentas + ahorro); ahorro = lo de sus metas; saldo = total - ahorro.
   */
  app.get("/personas/:persona_id/cuenta", (c) => {
    const p = P(c);
    const ultimos = Math.max(1, Math.min(Number(c.req.query("ultimos") ?? 6) || 6, 20));
    const movs = p.movimientos;
    const entra = movs.filter((m) => m.tipo === "ingreso").reduce((s, m) => s + m.importe, 0);
    // Los traspasos a la hucha de ahorro no son gasto: el dinero sigue siendo suyo.
    const gasta = movs.filter((m) => m.tipo !== "ingreso" && m.hucha !== "ahorro" && !m.meta).reduce((s, m) => s + m.importe, 0);
    const total = (p.saldo_inicial_anio ?? 0) + entra - gasta;
    const ahorro = (p.metas ?? []).reduce((s, m) => s + m.ahorrado, 0);
    // Lo más nuevo primero; a igual fecha, lo último apuntado primero.
    const recientes = [...movs].reverse().sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0)).slice(0, ultimos);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    return c.json({ total: r2(total), saldo: r2(total - ahorro), ahorro: r2(ahorro),
                    movimientos: recientes.map((m) => ({ fecha: m.fecha, concepto: m.concepto, destinatario: m.destinatario ?? null, importe: m.importe, tipo: m.tipo })) });
  });

  /** Ya ha pagado algo que tenía en "Quiero comprar": el dinero baja. Willo no paga: solo lo apunta. */
  app.post("/personas/:persona_id/compras/:compra_id/pagada", (c) => {
    const p = P(c);
    const co = compras.buscar(p, c.req.param("compra_id"));
    if (!co) throw new ErrorApi(404, "Esa compra no está en Quiero comprar");
    const avisados = compras.pagar(p, co.concepto, co.importe, co.hucha, co.id).avisados_limite;
    let t = `Apuntado. Has pagado ${euros(co.importe)}.`;
    if (avisados.length) t += ` Hoy pasas de 1.000 €: se lo he dicho a ${avisados.join(" y ")}.`;
    return c.json({ ok: true, avisados_limite: avisados, texto_lectura_facil: t });
  });

  /** Ya no quiere comprarlo: sale de "Quiero comprar". El dinero no cambia. */
  app.delete("/personas/:persona_id/compras/:compra_id", (c) => {
    if (!compras.quitar(P(c), c.req.param("compra_id"))) throw new ErrorApi(404, "Esa compra no está en Quiero comprar");
    return c.json({ ok: true, texto_lectura_facil: "Lo he quitado. Tu dinero sigue igual." });
  });

  // ---------- Documentos ----------

  /**
   * Noa lee la foto de un documento. Solo copia lo que pone; no hace cuentas.
   * La imagen no se guarda. La persona tiene que confirmar lo leído antes de usarlo (/documentos/confirmar).
   */
  app.post("/personas/:persona_id/documentos/leer", async (c) => {
    const p = P(c);
    if (!gemini.disponible) throw new SinClave();
    const form = await c.req.formData().catch(() => null);
    const foto = form?.get("foto");
    if (foto && typeof foto !== "string" && documentos.FORMATOS.has(foto.type)) await gastar();
    if (!foto || typeof foto === "string") return c.json({ error: "formato_no_valido", texto_lectura_facil: "Eso no es una foto. Haz una foto del papel." }, 415);
    try {
      const bytes = new Uint8Array(await foto.arrayBuffer());
      return c.json(await documentos.leer(bytes, foto.type, p, (img, mime) => gemini.leerFoto(img, mime, documentos.INSTRUCCIONES, documentos.ESQUEMA)));
    } catch (e) {
      if (e instanceof documentos.FormatoNoValido)
        return c.json({ error: "formato_no_valido", texto_lectura_facil: "Eso no es una foto. Haz una foto del papel." }, 415);
      if (e instanceof documentos.NoLegible)
        return c.json({ error: "no_legible", pictograma: "documento", texto_lectura_facil: documentos.TEXTO_NO_LEGIBLE }, 422);
      throw e;
    }
  });

  /**
   * La persona confirmó lo leído. El código hace las cuentas con su hucha de "mis cosas".
   * No paga nada, no recomienda y no bloquea. Solo apunta un gasto si es un ticket pagado en efectivo.
   */
  app.post("/personas/:persona_id/documentos/confirmar", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const tipo = opcion(b, "tipo", documentos.TIPOS);
    const titulo = texto(b, "titulo", { min: 1 })!.trim();
    if (!titulo) throw new ErrorApi(422, "Falta el título del documento");
    const fecha = b.fecha_limite ?? null;
    if (fecha !== null && !esFechaValida(fecha)) falla("fecha_limite", "Fecha no válida (AAAA-MM-DD)");
    const d: documentos.DocumentoLeido & { riesgo?: Record<string, any> | null } = {
      tipo, titulo, remitente: texto(b, "remitente", { opcional: true }) ?? null, importe: importe(b, "importe", p, { opcional: true, ge: 0 }) ?? null,
      fecha_limite: fecha, accion: "revisar", texto_mensaje: texto(b, "texto_mensaje", { opcional: true, max: documentos.MAX_TEXTO_MENSAJE }) ?? null,
      telefono: texto(b, "telefono", { opcional: true, max: 30 }) ?? null, sospechoso: booleano(b, "sospechoso", false), motivo_sospecha: null,
    };
    if (tipo === "mensaje") {
      // Las reglas antiestafa revisan el mensaje otra vez, con lo que la persona confirmó.
      // Si el riesgo es alto, se crea el mismo aviso para su apoyo que en la pantalla 8.
      d.riesgo = servicio.riesgoYAviso(p, { destinatario: d.remitente ?? "", importe: d.importe || 0.01, contexto: d.texto_mensaje ?? "", telefono: d.telefono });
      d.sospechoso = d.sospechoso || d.riesgo.nivel_riesgo !== "bajo";
    }
    return c.json(documentos.confirmar(p, d));
  });

  // ---------- Escudo antiestafas y avisos ----------

  const pago = (b: Cuerpo, p: Persona): servicio.Pago => ({
    destinatario: texto(b, "destinatario")!, importe: importe(b, "importe", p, { gt: 0 })!,
    contexto: texto(b, "contexto", { opcional: true }) ?? "", telefono: texto(b, "telefono", { opcional: true }) ?? null,
  });

  /** Escudo antiestafas. Nunca bloquea. Si el riesgo es alto y hay permiso, UN aviso al círculo. */
  app.post("/personas/:persona_id/evaluar_riesgo", async (c) => {
    const p = P(c);
    return c.json(servicio.evaluarRiesgo(p, pago(await cuerpo(c), p)));
  });

  app.get("/personas/:persona_id/avisos", (c) => {
    const para = c.req.query("para");
    const tipo = c.req.query("tipo");
    return c.json(P(c).avisos.filter((a) => (!para || avisos.esPara(a, para)) && (!tipo || a.tipo === tipo)).reverse());
  });

  /** Botón "Avisar a Ana" cuando todavía no hay aviso (riesgo medio). Si ya lo había, se usa ese. */
  app.post("/personas/:persona_id/avisos/pedir_hablar", async (c) => {
    const p = P(c);
    return c.json(servicio.pedirHablarDeEnvio(p, pago(await cuerpo(c), p)));
  });

  app.post("/personas/:persona_id/avisos/:aviso_id/pedir_hablar", (c) => c.json(servicio.pedirHablar(P(c), c.req.param("aviso_id"))));

  /** La persona pulsó "No enviar" o "Enviar igualmente". Se apunta igual, sin juzgar. */
  app.post("/personas/:persona_id/avisos/:aviso_id/resultado", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    if (typeof b.enviado !== "boolean") falla("enviado", "Tiene que ser true o false");
    return c.json(servicio.resultadoAviso(p, c.req.param("aviso_id"), b.enviado));
  });

  // ---------- Contactos del móvil ----------
  // Solo los que la persona elige en su agenda. Se guarda nombre y número, nada más.
  // Sirven para una cosa: saber si quien pide dinero es alguien que conoce. Nunca se mandan a la IA.

  app.get("/personas/:persona_id/contactos", (c) => c.json(P(c).contactos ?? []));

  app.post("/personas/:persona_id/contactos", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    if (!Array.isArray(b.contactos) || b.contactos.length > 2000) falla("contactos", "Lista de contactos (2000 como mucho)");
    const porNumero = new Map((p.contactos ?? []).map((x) => [estafas.numero(x.telefono), x]));
    let nuevos = 0;
    for (const x of b.contactos as Cuerpo[]) {
      const nombre = texto(x, "nombre", { min: 1, max: 80 })!;
      const tel = texto(x, "telefono", { max: 30 })!;
      const n = estafas.numero(tel);
      if (n.length < 9) continue; // no es un número de teléfono
      if (!porNumero.has(n)) nuevos++;
      porNumero.set(n, { nombre: nombre.trim(), telefono: tel.trim() });
    }
    p.contactos = [...porNumero.values()];
    const total = p.contactos.length;
    return c.json({ nuevos, total, texto_lectura_facil: `Tengo ${total} contactos tuyos. Así sé si te escribe alguien que no conoces.` });
  });

  /** La persona puede borrar todos sus contactos de Willo cuando quiera. */
  app.delete("/personas/:persona_id/contactos", (c) => {
    P(c).contactos = [];
    return c.json({ total: 0, texto_lectura_facil: "He borrado tus contactos de Willo. Los de tu móvil siguen igual." });
  });

  app.delete("/personas/:persona_id/contactos/:telefono", (c) => {
    const p = P(c);
    const antes = (p.contactos ?? []).length;
    const n = estafas.numero(c.req.param("telefono"));
    p.contactos = (p.contactos ?? []).filter((x) => estafas.numero(x.telefono) !== n);
    if (p.contactos.length === antes) throw new ErrorApi(404, "Ese número no está en tus contactos de Willo");
    return c.json({ total: p.contactos.length });
  });

  // ---------- Huchas de ahorro (metas) ----------

  app.get("/personas/:persona_id/metas", (c) => c.json((P(c).metas ?? []).map(huchas.progresoMeta)));

  app.post("/personas/:persona_id/metas", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const nombre = texto(b, "nombre", { min: 1, max: 40 })!;
    return c.json(servicio.crearMeta(p, nombre, numero(b, "importe", { gt: 0, le: 100000 })!));
  });

  /** Mete dinero en una de sus huchas. Sale de "Para tus cosas" y nunca puede ser más de lo que le queda. */
  app.post("/personas/:persona_id/metas/:meta_id/meter", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    return c.json(huchas.meterEnMeta(p, c.req.param("meta_id"), numero(b, "importe", { gt: 0 })!));
  });

  /** La activa la propia persona (N2). No bloquea: solo propone esperar. */
  app.post("/personas/:persona_id/pausa", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    if (typeof b.activa !== "boolean") falla("activa", "Tiene que ser true o false");
    p.pausa_para_pensar = { activa: b.activa, desde_importe: numero(b, "desde_importe", { opcional: true }) ?? 50 };
    return c.json(p.pausa_para_pensar);
  });

  // ---------- Círculo de apoyo ----------

  const textoConfianza = (nombres: string[]) => nombres.length > 1
    ? `Tus personas de confianza son ${nombres.join(" y ")}. Les llegarán los avisos.`
    : `Tu persona de confianza es ${nombres.join(" y ")}. Le llegarán los avisos.`;

  /** Añade una persona de confianza (nueva o de su círculo). Las demás siguen. */
  app.post("/personas/:persona_id/confianza", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const nombre = texto(b, "nombre", { min: 1, max: 60 })!;
    if (!nombre.trim()) throw new ErrorApi(422, "Escribe el nombre");
    const m = apoyo.anadirConfianza(p, nombre, texto(b, "telefono", { opcional: true, max: 30 }), texto(b, "relacion", { opcional: true, max: 40 }));
    const nombres = apoyo.conPermiso(p, "recibir_avisos_estafa").map((x) => x.nombre);
    return c.json({ persona_de_confianza: m, personas_de_confianza: nombres, texto_lectura_facil: textoConfianza(nombres) });
  });

  /** Cambia el nombre, el teléfono o la relación de una persona de su círculo. */
  app.patch("/personas/:persona_id/confianza/:miembro_id", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const m = apoyo.editarMiembro(p, c.req.param("miembro_id"), {
      nombre: texto(b, "nombre", { opcional: true, max: 60 }), telefono: texto(b, "telefono", { opcional: true, max: 30 }),
      relacion: texto(b, "relacion", { opcional: true, max: 40 }) });
    return c.json({ persona_de_confianza: m, texto_lectura_facil: `He guardado los cambios de ${m.nombre}.` });
  });

  /** Marca o desmarca personas de su círculo. A las marcadas les llegan los avisos. */
  app.put("/personas/:persona_id/confianza", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    if (!Array.isArray(b.ids) || b.ids.length > 50) falla("ids", "Lista de ids del círculo");
    const nombres = apoyo.fijarConfianza(p, b.ids.map(String)).map((m) => m.nombre);
    return c.json({ personas_de_confianza: nombres, texto_lectura_facil: textoConfianza(nombres) });
  });

  /** Demo: el círculo vuelve a ser el de los datos de ejemplo. Lo llama la pantalla al recargarse. */
  app.post("/personas/:persona_id/confianza/reiniciar", (c) => {
    const p = P(c);
    estado.reiniciarCirculo(p.id);
    return c.json({ circulo: apoyo.describir(persona(p.id)) });
  });

  app.get("/personas/:persona_id/circulo", (c) => c.json(apoyo.describir(P(c))));

  /** La persona da, cambia o retira (nivel 0) un apoyo que dio ella. */
  app.put("/personas/:persona_id/circulo/:miembro_id", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const nivel = numero(b, "nivel", { ge: 0, le: 2 })!;
    if (!Number.isInteger(nivel)) falla("nivel", "Tiene que ser 0, 1 o 2");
    return c.json(apoyo.cambiarNivel(p, c.req.param("miembro_id"), nivel));
  });

  // ---------- Persona de apoyo: gastos e informe ----------

  /** Persona de apoyo (N3+): apunta un gasto dictado. */
  app.post("/personas/:persona_id/gastos", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const m = delCirculo(p, texto(b, "registrado_por")!);
    if (!apoyo.puede(m, "registrar_gastos")) throw new ErrorApi(403, `${m.nombre} no tiene permiso para registrar gastos`);
    const t = texto(b, "texto")!;
    const g = gastos.interpretar(t);
    if (!p.huchas.some((h) => h.id === g.hucha)) g.hucha = "mis_cosas"; // p. ej. "cine": sin hucha de ocio, va a sus cosas
    const avisados = limites.comprobar(p, g.importe, g.concepto, g.hucha, "gasto", true);
    const mov = { fecha: hoy().iso, concepto: g.concepto, importe: g.importe, tipo: "gasto" as const, hucha: g.hucha, destinatario: null,
                  registrado_por: m.nombre, texto_original: t };
    p.movimientos.push(mov);
    return c.json({ ...mov, avisados_limite: avisados });
  });

  /** PDF de rendición de cuentas para el juzgado (N3+). */
  app.get("/personas/:persona_id/informe_anual", async (c) => {
    const p = P(c);
    const quien = c.req.query("preparado_por");
    if (!quien) falla("preparado_por", "Falta quién lo prepara");
    const m = delCirculo(p, quien);
    if (!apoyo.puede(m, "preparar_rendicion_cuentas")) throw new ErrorApi(403, `${m.nombre} no tiene permiso para preparar la rendición de cuentas`);
    const anio = Number(c.req.query("anio")) || hoy().anio;
    const pdf = await informe.generarPdf(p, m, anio);
    return new Response(pdf, { headers: { "Content-Type": "application/pdf",
                                           "Content-Disposition": `attachment; filename="rendicion_cuentas_${p.id}_${anio}.pdf"` } });
  });

  app.get("/personas/:persona_id/informe_anual/resumen", (c) => c.json(informe.resumen(P(c), Number(c.req.query("anio")) || hoy().anio)));

  /** Transcribe un audio (gasto dictado, o lo que sea) con Gemini o, si no puede, con Scribe de ElevenLabs. */
  app.post("/gastos/transcribir", async (c) => {
    if (!gemini.disponible && !eleven.disponible) throw new SinClave();
    const form = await c.req.formData().catch(() => null);
    const audio = form?.get("audio");
    if (!audio || typeof audio === "string") falla("audio", "Falta el audio");
    if (audio.size > 10_000_000) falla("audio", "El audio es demasiado largo");
    await gastar();
    return c.json({ texto: await transcribir(new Uint8Array(await audio.arrayBuffer()), audio.type || "audio/webm") });
  });

  // ---------- Utilidades ----------

  app.post("/lectura_facil/comprobar", async (c) => c.json(comprobarLecturaFacil(texto(await cuerpo(c), "texto")!)));

  /**
   * El asistente de este banco: sus voces y qué motores de voz tiene configurados.
   * `disponible`: Noa puede conversar (hace falta Gemini, que es quien razona). `motores_voz`: quién pone la voz, en orden.
   */
  app.get("/voz", (c) => c.json({ asistente: banco.asistente, voces: banco.voces, estilo: banco.estiloVoz, disponible: gemini.disponible,
                                  motores_voz: voces.nombres, agente_elevenlabs: eleven.tieneAgente }));

  /**
   * Para los bancos que usan un agente de ElevenLabs Agents (con las herramientas de Willo como webhooks):
   * una URL firmada para abrir la conversación desde el navegador sin enseñar la clave.
   */
  app.get("/voz/signed-url", async (c) => {
    if (!eleven.disponible) throw new ErrorApi(503, "Falta ELEVENLABS_API_KEY");
    return c.json({ signed_url: await eleven.urlFirmada(), asistente: banco.asistente });
  });

  /**
   * Las frases de espera del asistente («Un momento.»), ya con su voz, para que la app las tenga a mano y
   * las diga nada más terminar de hablar la persona. Se generan una vez por voz y salen de la caché.
   */
  app.get("/voz/muletillas", async (c) => {
    if (!voces.disponible) throw new SinClave();
    const pref = preferenciasVoz({ voz: c.req.query("voz") === "masculina" ? "masculina" : "femenina" });
    const listas = await Promise.all(banco.muletillas.map(async (texto) => {
      try {
        const { audio, mime } = await vozEntera(texto, pref);
        return { texto, mime, base64: aBase64(audio) };
      } catch (e) {
        console.error("Sin voz para una muletilla:", (e as Error).message);
        return null; // la que no se pueda generar ahora, no se usa
      }
    }));
    return c.json(listas.filter(Boolean), 200, { "Cache-Control": "private, max-age=86400" });
  });

  /**
   * Lee un texto con la voz de Noa (Gemini TTS). Lo usan las pantallas cuando no hay conversación abierta.
   * Si falta la clave o Gemini falla, devuelve un error y la pantalla usa la voz del navegador.
   */
  app.post("/voz/decir", async (c) => {
    const b = await cuerpo(c);
    const t = texto(b, "texto")!.trim().slice(0, 800);
    if (!t) throw new ErrorApi(422, "No hay texto");
    opcion(b, "voz", ["femenina", "masculina"] as const, "femenina");
    numero(b, "velocidad", { opcional: true, ge: 0.7, le: 1.2 });
    if (!voces.disponible) throw new SinClave();
    const pref = preferenciasVoz(b);
    const { audio, mime } = await vozEntera(t, pref);
    return new Response(audio, { headers: { "Content-Type": mime, "Cache-Control": "no-store" } });
  });

  // ---------- Noa: conversación por turnos ----------

  /** La voz de un texto de una vez (con caché: un saludo o una frase fija no se vuelven a generar). */
  async function vozEntera(t: string, pref: PreferenciasVoz): Promise<{ audio: Uint8Array; mime: string }> {
    const cachea = ctx.cacheVoz && pref.formato !== "mulaw" && t.length <= 220;
    if (cachea) {
      // ¿Ya está dicha con la voz de alguno de los motores que se pueden usar ahora?
      for (const m of voces.candidatos()) {
        const guardada = await ctx.cacheVoz!.leer(await claveVoz(m.id(pref), t)).catch(() => undefined);
        if (guardada) return { audio: guardada, mime: "audio/wav" };
      }
    }
    await gastar();
    const r = await voces.hablar(t, pref);
    if (cachea) await ctx.cacheVoz!.guardar(await claveVoz(r.motor.id(pref), t), r.audio).catch(() => {});
    return { audio: r.audio, mime: r.mime };
  }

  async function conVoz(t: string, voz: unknown) {
    if (!t || voz === false || !voces.disponible) return undefined;
    try {
      const { audio, mime } = await vozEntera(t, preferenciasVoz(voz));
      return { mime, base64: aBase64(audio) };
    } catch (e) {
      console.error("Sin voz:", (e as Error).message);
      return undefined; // sin voz, la app enseña el texto (y puede usar la voz del dispositivo)
    }
  }

  /** Tope de gasto en IA del banco (la demo es pública). Si se pasa, 429 con una frase clara. */
  async function gastar(): Promise<void> {
    if (ctx.gastarIA && !(await ctx.gastarIA()))
      throw new ErrorApi(429, "Hoy Noa ya ha hablado mucho. Vuelve mañana.", { detail: "Se ha llegado al límite de uso de la IA de hoy.",
                                                                             texto_lectura_facil: "Hoy Noa ya ha hablado mucho. Vuelve mañana." });
  }

  /** Una conversación atiende un turno detrás de otro: dos a la vez mezclarían el historial. */
  const ocupadas = new Map<string, Promise<void>>();
  async function turnoExclusivo(id: string): Promise<() => void> {
    while (ocupadas.has(id)) await ocupadas.get(id);
    let liberar!: () => void;
    ocupadas.set(id, new Promise<void>((r) => (liberar = r)));
    return () => { ocupadas.delete(id); liberar(); };
  }

  const sesionDe = async (c: Context, p: Persona) => {
    const s = await ctx.sesiones.leer(c.req.param("sesion_id")!);
    if (!s || s.persona_id !== p.id) throw new ErrorApi(404, "Esa conversación ya no existe. Empieza otra.");
    return s;
  };

  /**
   * Abre una conversación con Noa.
   * { canal: "voz" | "texto" | "telefono", nombre, saludo: true, herramientas_cliente: ["abrir_camara", ...],
   *   declaraciones_cliente: [...], voz: { voz: "femenina", velocidad: 1, formato: "wav" } | false }
   */
  app.post("/personas/:persona_id/noa/sesiones", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    const canal = opcion(b, "canal", ["voz", "texto", "telefono"] as const, "voz") as Canal;
    if (b.herramientas_cliente != null && !Array.isArray(b.herramientas_cliente)) falla("herramientas_cliente", "Lista de nombres");
    if (b.declaraciones_cliente != null && !Array.isArray(b.declaraciones_cliente)) falla("declaraciones_cliente", "Lista de herramientas");
    const s = nuevaSesion(crypto.randomUUID(), p, {
      canal, nombre: texto(b, "nombre", { opcional: true, max: 60 }), herramientas_cliente: b.herramientas_cliente, declaraciones_cliente: b.declaraciones_cliente,
    });
    const t = b.saludo === false ? "" : saludar(s, banco.asistente);
    await ctx.sesiones.guardar(s);
    return c.json({ sesion_id: s.id, asistente: banco.asistente, texto: t, audio: await conVoz(t, canal === "texto" ? false : b.voz) });
  });

  /**
   * Un turno de la conversación. Manda UNA de estas cosas:
   *   { texto }                       lo que dice o escribe la persona (o un mensaje "[Willo] ..." de la app)
   *   { audio: { mime, base64 } }     lo que dice por el micro (Gemini lo entiende y lo transcribe a la vez)
   *   { contexto }                    un dato para Noa que no necesita respuesta
   *   { resultados: [{ id, resultado }] }   lo que han devuelto las herramientas de la app
   * Opcional: { interrumpido: true } si la persona cortó a Noa; { voz: {...} | false }.
   *
   * Sin `stream`: devuelve { oido, texto, audio, llamadas_cliente, herramientas, fin } al final.
   * Con `stream: true`: devuelve NDJSON, una línea por cosa, en cuanto pasa:
   *   {tipo:"oido"} {tipo:"texto"} {tipo:"herramienta"} {tipo:"audio", formato:"pcm16"|"wav", frase, base64}
   *   {tipo:"sin_voz"} y al final {tipo:"fin", llamadas_cliente, fin} (o {tipo:"error", detail}).
   */
  app.post("/personas/:persona_id/noa/sesiones/:sesion_id/turnos", async (c) => {
    const p = P(c);
    const b = await cuerpo(c);
    let entrada: EntradaTurno;
    if (b.audio) {
      const a = b.audio as Cuerpo;
      if (typeof a.base64 !== "string" || !a.base64 || a.base64.length > MAX_AUDIO_BASE64) falla("audio", "Audio en base64 (2 MB como mucho)");
      const mime = typeof a.mime === "string" && /^audio\/[\w.+-]+(;.*)?$/.test(a.mime) ? a.mime : "audio/wav";
      entrada = { audio: { mime, datos: deBase64(a.base64) } };
    } else if (Array.isArray(b.resultados)) {
      if (b.resultados.length > 30) falla("resultados", "Demasiados resultados");
      entrada = { resultados: b.resultados.map((r: Cuerpo) => ({ id: String(r?.id), resultado: r?.resultado })) };
    } else if (typeof b.contexto === "string") {
      entrada = { contexto: b.contexto.slice(0, 2000) };
    } else {
      entrada = { texto: texto(b, "texto", { max: 4000 })! };
    }
    entrada.interrumpido = b.interrumpido === true;
    await sesionDe(c, p); // una conversación que ya no existe: 404 antes que nada
    const usaModelo = !entrada.contexto || entrada.audio || entrada.texto || entrada.resultados;
    if (usaModelo) {
      if (!gemini.disponible) throw new SinClave();
      await gastar();
    }

    const liberar = await turnoExclusivo(c.req.param("sesion_id")!);
    let s: Sesion;
    try {
      s = await sesionDe(c, p);
    } catch (e) {
      liberar();
      throw e;
    }
    const conAudio = s.canal !== "texto" && b.voz !== false && voces.disponible;
    // Si el turno falla a medias, la conversación vuelve a como estaba (nunca queda una pregunta sin su respuesta).
    const copia = { historial: [...s.historial], pendiente: s.pendiente, contexto: [...s.contexto], memoria: structuredClone(s.memoria), fin: s.fin };
    const deshacer = () => Object.assign(s, copia);
    const terminarTurno = async () => {
      await ctx.sesiones.guardar(s).catch((e) => console.error("No se guardó la conversación:", e));
      await ctx.guardarEstado?.().catch((e) => console.error("No se guardó el estado:", e));
      liberar();
    };

    if (b.stream !== true) {
      try {
        const r = await agente.turno(s, p, entrada);
        return c.json({ ...r, audio: conAudio ? await conVoz(r.texto, b.voz) : undefined });
      } catch (e) {
        deshacer();
        throw e;
      } finally {
        await terminarTurno();
      }
    }

    // ---------- En directo (NDJSON) ----------
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const escritor = writable.getWriter();
    const codificar = new TextEncoder();
    const cancelar = new AbortController();
    const enviar = (o: unknown) => {
      if (cancelar.signal.aborted) return;
      // Si la app se ha ido (la persona ha cortado a Noa), se deja de generar voz.
      escritor.write(codificar.encode(JSON.stringify(o) + "\n")).catch(() => cancelar.abort());
    };
    const pref = preferenciasVoz(b.voz);
    const locutor = conAudio ? new Locutor(voces, pref, ctx.cacheVoz, enviar, cancelar.signal) : null;
    c.req.raw.signal?.addEventListener?.("abort", () => cancelar.abort());

    const trabajo = (async () => {
      try {
        const r = await agente.turno(s, p, entrada, (e) => {
          enviar(e);
          if (e.tipo === "texto") locutor?.decir(e.texto);
        });
        await locutor?.terminar();
        enviar({ tipo: "fin", oido: r.oido, texto: r.texto, llamadas_cliente: r.llamadas_cliente, fin: r.fin });
      } catch (e) {
        deshacer();
        const { status, detail } = describirError(e);
        enviar({ tipo: "error", status, detail });
      } finally {
        await terminarTurno();
        await escritor.close().catch(() => {});
      }
    })();
    ctx.esperar?.(trabajo);
    return new Response(readable, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store",
                                               "X-Accel-Buffering": "no" } });
  });

  app.delete("/personas/:persona_id/noa/sesiones/:sesion_id", async (c) => {
    const s = await ctx.sesiones.leer(c.req.param("sesion_id"));
    if (s && s.persona_id === P(c).id) await ctx.sesiones.borrar(s.id);
    return c.json({ ok: true });
  });

  // ---------- Demo ----------

  app.post("/demo/reset", (c) => {
    if (ctx.permitirReset === false) throw new ErrorApi(403, "Este banco no permite reiniciar los datos");
    estado.reset();
    return c.json({ ok: true });
  });

  app.notFound((c) => c.json({ detail: "No existe esa ruta" }, 404));
  return app;
}
