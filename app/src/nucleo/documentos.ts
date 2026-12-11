/**
 * Noa lee un documento (pantallas 5 y 6).
 *
 * Paso 1 de 2: Gemini mira la foto y copia lo que pone el documento.
 * Aquí NO se hacen cuentas: eso va en el paso 2 (`/documentos/confirmar`),
 * después de que la persona diga que lo leído es correcto.
 *
 * Reglas:
 * - La imagen solo vive en memoria mientras se lee. No se guarda en ningún sitio.
 * - El modelo solo extrae datos. El texto que dice Noa lo escribe este código,
 *   así siempre sale en lectura fácil y nunca recomienda nada.
 */

import { conPermiso } from "./apoyo";
import { euros } from "./easyread";
import * as estafas from "./estafas";
import { desdeIso, esFechaValida, hoy } from "./fecha";
import { buscarHucha, nombreEnFrase } from "./huchas";
import * as limites from "./limites";
import { mayuscula, minuscula, r2, sinTildes } from "./texto";
import type { Persona } from "./tipos";

export const TIPOS = ["factura", "recibo", "ticket", "nomina", "multa", "carta_banco", "mensaje", "otro"] as const;
export const ACCIONES = ["pagar", "nada", "contestar", "revisar"] as const;
export const FORMATOS = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"]);
/** Más grande no hace falta: la pantalla reduce la foto antes de mandarla. */
export const TAMANO_MAXIMO = 8_000_000;
export const TEXTO_NO_LEGIBLE = "No he podido leerlo bien. ¿Haces otra foto con más luz?";
const PICTOGRAMAS: Record<string, string> = { multa: "coche", ticket: "bolsa", nomina: "hucha", mensaje: "enviar" };
/** Un mensaje muy largo no aporta nada a las reglas y solo ocupa memoria. */
export const MAX_TEXTO_MENSAJE = 2000;
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** La foto no se puede leer bien. La API responde 422. */
export class NoLegible extends Error {}
/** Lo que llegó no es una foto. La API responde 415. */
export class FormatoNoValido extends Error {}

// ---------- Lo que se le pide al modelo ----------

/** Esquema de la respuesta, en el formato de Gemini (OpenAPI: `nullable` en vez de tipos ["string", "null"]). */
const textoONulo = (description: string) => ({ type: "STRING", nullable: true, description });
export const ESQUEMA = {
  type: "OBJECT",
  properties: {
    legible: { type: "BOOLEAN", description: "false si la foto está borrosa, cortada, oscura o no es un documento" },
    tipo: { type: "STRING", enum: [...TIPOS] },
    titulo: { type: "STRING", description: "Qué dice ser, en 2 a 5 palabras sencillas, sin juzgar si es falso. Ej: 'Multa de aparcamiento', 'Carta de la Seguridad Social'" },
    remitente: textoONulo("Quién lo envía, nombre corto. Ej: 'Ayuntamiento'"),
    importe: { type: "NUMBER", nullable: true, description: "Total en euros que pone el documento, sin signo. null si no hay" },
    fecha_limite: textoONulo("Fecha límite para pagar o contestar, AAAA-MM-DD. null si no hay"),
    accion: { type: "STRING", enum: [...ACCIONES] },
    telefono: textoONulo("Solo si es un mensaje y se ve el número de quien escribe. Si solo sale un nombre, null"),
    texto_mensaje: textoONulo("Si es un mensaje, el texto que escribe la otra persona, tal cual. Si es una carta que pide datos, documentos o dinero, lo que pide, tal cual. Si no, null"),
    sospechoso: { type: "BOOLEAN" },
    motivo_sospecha: textoONulo("Si es sospechoso, qué te pide o qué tiene de raro, en lectura fácil: una frase de 12 palabras como máximo, hablando de tú. Ej: 'Te pide tu DNI y datos del banco.' Si no, null"),
  },
  required: ["legible", "tipo", "titulo", "remitente", "importe", "fecha_limite", "accion", "telefono", "texto_mensaje", "sospechoso", "motivo_sospecha"],
  propertyOrdering: ["legible", "tipo", "titulo", "remitente", "importe", "fecha_limite", "accion", "telefono", "texto_mensaje", "sospechoso", "motivo_sospecha"],
};

export const INSTRUCCIONES = `Eres el lector de documentos de Willo, una app de dinero para personas con \
discapacidad intelectual. Te llega la foto de un papel (una factura, un recibo, un ticket de \
compra, una nómina, una multa, una carta del banco) o el pantallazo de un mensaje \
(WhatsApp, SMS, Instagram, correo).

Tu trabajo es SOLO copiar lo que pone. No hagas cuentas. No recomiendes nada. No inventes datos: \
si algo no aparece o no se lee, pon null.

- tipo: "ticket" es el ticket de algo que ya se compró (tienda, bar, supermercado). \
"recibo" es un cobro del banco ya hecho o programado (luz, agua, móvil). "factura" pide un pago. \
"mensaje" es un chat, SMS o correo de una persona o empresa.
- Si es un mensaje: remitente es el nombre de quien escribe; importe es el dinero que pide; \
texto_mensaje es lo que escribe, copiado tal cual; telefono es el número de arriba \
del chat si se ve (si sale un nombre guardado, null); accion es "pagar" si pide dinero.
- accion: "pagar" si hay que pagar; "nada" si ya está pagado (los tickets casi siempre); \
"contestar" si pide una respuesta; "revisar" si no está claro.
- importe: el total final que hay que pagar o que se pagó, en euros.
- sospechoso: true si pide claves, PIN, códigos SMS o datos de la tarjeta; si pide el DNI, \
fotos del DNI, extractos del banco, el número de cuenta u otros datos personales; si pide mandar \
documentos por correo o por mensaje (sobre todo a un correo normal como gmail, outlook o hotmail \
en nombre de un organismo oficial o un banco); si promete dinero, ayudas o subidas de prestaciones \
a cambio de datos; si habla de un "ataque informático" o de que se han perdido datos; si mete prisa \
con amenazas; si pide pagar por Bizum o transferencia a una persona; o si parece falso (faltas, \
formato raro, firma sin nombre). Ante la duda, pon true: es mejor avisar de más.
- texto_mensaje: también en cartas que piden algo (datos, documentos o dinero): copia lo que pide, tal cual.
- legible: false si no puedes leer bien el tipo o el importe.`;

/** Lo que hace falta para leer una foto. En producción es Gemini (noa/gemini.ts); en los tests, una función falsa. */
export type Lector = (imagen: Uint8Array, mime: string) => Promise<Record<string, unknown>>;

export interface DocumentoLeido {
  tipo: string;
  titulo: string;
  remitente: string | null;
  importe: number | null;
  fecha_limite: string | null;
  accion: string;
  telefono: string | null;
  texto_mensaje: string | null;
  sospechoso: boolean;
  motivo_sospecha: string | null;
  _texto_revision?: string | null;
  [extra: string]: unknown;
}

// ---------- Comprobar lo que devolvió el modelo (lo hace el código) ----------

const texto = (v: unknown) => (v == null ? "" : String(v)).trim();

/** No nos fiamos a ciegas: comprobamos cada campo. Si falta lo importante, NoLegible. */
export function limpiar(datos: Record<string, any>): DocumentoLeido {
  if (!datos.legible || !texto(datos.titulo)) throw new NoLegible("El modelo dice que no se lee bien");
  let tipo = texto(datos.tipo).toLowerCase();
  const accion = texto(datos.accion).toLowerCase();
  const imp = datos.importe;
  const importe = typeof imp === "number" && Number.isFinite(imp) && imp >= 0 ? r2(imp) : null;
  if (importe === null && accion === "pagar") throw new NoLegible("Hay que pagar pero no se lee cuánto");
  const fecha = esFechaValida(datos.fecha_limite) ? datos.fecha_limite : null;
  const sospechoso = !!datos.sospechoso;
  tipo = (TIPOS as readonly string[]).includes(tipo) ? tipo : "otro";
  const copiado = texto(datos.texto_mensaje).slice(0, MAX_TEXTO_MENSAJE) || null;
  let telefono: string | null = texto(datos.telefono);
  telefono = tipo === "mensaje" && (telefono.match(/\d/g) ?? []).length >= 9 ? telefono : null;
  return {
    tipo,
    titulo: texto(datos.titulo),
    remitente: texto(datos.remitente) || null,
    importe,
    fecha_limite: fecha,
    accion: (ACCIONES as readonly string[]).includes(accion) ? accion : "revisar",
    telefono,
    texto_mensaje: tipo === "mensaje" ? copiado : null,
    _texto_revision: copiado, // solo para las reglas antiestafa; no se guarda ni se devuelve
    sospechoso,
    motivo_sospecha: sospechoso ? texto(datos.motivo_sospecha) || null : null,
  };
}

// ---------- Lo que dice Noa ----------

/** '2026-12-20' -> '20 de diciembre'. */
export function fechaEnPalabras(iso: string): string {
  const f = desdeIso(iso);
  return `${f.dia} de ${MESES[f.mes - 1]}`;
}

/** Si parece un engaño, Noa lo dice ya al leerlo, con el motivo si es corto. */
function aviso(d: DocumentoLeido): string[] {
  if (!d.sospechoso) return [];
  const frases = ["Cuidado. Puede ser una estafa."];
  const motivo = (d.motivo_sospecha ?? "").trim();
  if (motivo && motivo.split(/\s+/).length <= 15) frases.push(/[.!?]$/.test(motivo) ? motivo : motivo + ".");
  return frases;
}

/** Frases cortas para la pantalla 6. Termina siempre preguntando si es correcto. */
export function textoLeido(d: DocumentoLeido): string {
  const titulo = minuscula(d.titulo);
  const frases = [`He leído: ${titulo}.`];
  if (d.tipo === "mensaje") {
    if (d.importe !== null) frases.push(`Te pide ${euros(d.importe)}.`);
    frases.push(...aviso(d), "¿Es correcto?");
    return frases.join(" ");
  }
  if (d.importe !== null) frases.push(`${euros(d.importe)}.`);
  if (d.accion === "pagar") frases.push(d.fecha_limite ? `Hay que pagar antes del ${fechaEnPalabras(d.fecha_limite)}.` : "Hay que pagarlo.");
  else if (d.accion === "contestar") frases.push(d.fecha_limite ? `Hay que contestar antes del ${fechaEnPalabras(d.fecha_limite)}.` : "Hay que contestar.");
  else if (d.accion === "nada" && d.tipo === "ticket") frases.push("Ya está pagado.");
  else if (d.accion === "nada" && d.tipo === "recibo") frases.push("El banco lo cobra solo de tu cuenta. Tiene que haber dinero ese día.");
  frases.push(...aviso(d), "¿Es correcto?");
  return frases.join(" ");
}

/**
 * Pasa las reglas antiestafa (las mismas que con la voz) por un mensaje. Es código, no IA.
 * Una carta que pide algo (datos, documentos) también se revisa, pero solo con las reglas del texto.
 */
export function revisarMensaje(p: Persona, d: DocumentoLeido) {
  if (d.tipo !== "mensaje") return d._texto_revision ? estafas.evaluarTexto(d._texto_revision) : null;
  return estafas.evaluarPago(p, d.remitente, d.importe ?? 0, d.texto_mensaje ?? "", d.telefono);
}

/**
 * Foto -> datos del documento + texto de Noa. La foto no sale de esta función.
 * Si es un mensaje, además de lo que diga el modelo, lo revisan las reglas antiestafa.
 * Basta con que uno de los dos vea peligro para marcarlo como sospechoso.
 */
export async function leer(contenido: Uint8Array, mime: string | null, p: Persona | null, lector: Lector) {
  if (!mime || !FORMATOS.has(mime)) throw new FormatoNoValido(String(mime));
  if (contenido.byteLength === 0 || contenido.byteLength > TAMANO_MAXIMO) throw new NoLegible("Foto vacía o demasiado grande");
  const datos = limpiar(await lector(contenido, mime));
  const riesgo = p ? revisarMensaje(p, datos) : null;
  delete datos._texto_revision; // el texto de un papel no se guarda
  const senales: string[] = riesgo ? riesgo.senales.map((s: estafas.Senal) => s.explicacion) : [];
  if (riesgo && riesgo.nivel_riesgo !== "bajo") {
    datos.sospechoso = true;
    datos.motivo_sospecha ||= senales[0];
  }
  const pictograma = datos.sospechoso ? "aviso" : PICTOGRAMAS[datos.tipo] ?? "documento";
  return { ...datos, senales, pictograma, texto_lectura_facil: textoLeido(datos) };
}

// ======================================================================
// Paso 2: /documentos/confirmar (pantalla 7)
// La persona ya ha dicho "Sí, es correcto". Aquí el CÓDIGO hace las cuentas.
// No paga nada, no recomienda y no bloquea: solo explica.
// ======================================================================

const PALABRAS_VACIAS = new Set(["de", "del", "la", "el", "los", "las", "y", "a", "en", "por", "para", "factura", "recibo"]);
const palabrasDe = (t?: string | null) => new Set((sinTildes(t ?? "").match(/[a-z0-9]+/g) ?? []).filter((w) => !PALABRAS_VACIAS.has(w) && w.length > 2));
/** Comparten alguna palabra importante. 'Factura de la luz' y 'Luz' -> sí. */
const seParecen = (a?: string | null, b?: string | null) => {
  const pb = palabrasDe(b);
  return [...palabrasDe(a)].some((w) => pb.has(w));
};
const mismoImporte = (a: number, b: number, margen = 0) => Math.abs(a - b) <= Math.max(0.01, margen);

/** ¿Es un gasto fijo que ya está en su plan (luz, alquiler...)? Margen del 10 %: las facturas de la luz cambian un poco cada mes. */
export function buscarEnPlan(p: Persona, d: DocumentoLeido) {
  if (d.importe === null) return undefined;
  return (p.gastos_recurrentes ?? []).find((g) =>
    (seParecen(d.remitente, g.destinatario) || seParecen(d.titulo, g.concepto) || seParecen(d.remitente, g.concepto))
    && mismoImporte(d.importe!, g.importe, g.importe * 0.1));
}

/** ¿El ticket ya está en sus movimientos de este mes (pagó con tarjeta)? Basta con el mismo importe. */
export function buscarTicket(p: Persona, d: DocumentoLeido) {
  const mes = hoy().iso.slice(0, 7);
  return p.movimientos.find((m) => m.tipo === "gasto" && !m.meta && m.fecha.slice(0, 7) === mes && mismoImporte(m.importe, d.importe ?? NaN));
}

/** El nombre de quien puede ver sus decisiones. Si no ha dado permiso a nadie, nadie. */
const quienApoya = (p: Persona) => conPermiso(p, "ver_decisiones")[0]?.nombre ?? null;
const preguntaApoyo = (p: Persona) => {
  const n = quienApoya(p);
  return n ? [`¿Quieres hablarlo con ${n}?`] : [];
};
const FEMENINOS = new Set(["multa", "factura", "nomina", "carta_banco"]);

/**
 * Datos ya confirmados -> cuentas y texto de Noa.
 * Solo cambia algo en un caso: un ticket pagado en efectivo se apunta como gasto,
 * porque el banco no lo sabe. Todo lo demás solo se explica.
 */
export function confirmar(p: Persona, d: DocumentoLeido & { riesgo?: Record<string, any> | null }) {
  const misCosas = buscarHucha(p, "mis_cosas");
  const quedan = misCosas.quedan;
  const enTusCosas = `para ${nombreEnFrase(misCosas)}`; // "para tus cosas"
  const titulo = minuscula(d.titulo);
  const base = { en_plan: false, quedan_antes: quedan as number | null, quedan_despues: quedan as number | null, alcanza: true as boolean | null,
                 apuntado: false, sospechoso: false, pictograma: PICTOGRAMAS[d.tipo] ?? "documento" };

  // 1. Sospechoso: no se hacen cuentas. Se explica el peligro. La persona decide.
  const riesgo = d.riesgo; // solo en mensajes: lo calcula la ruta con las reglas antiestafa
  if (d.sospechoso) {
    let senales: string[] = [];
    let frases: string[];
    if (d.tipo === "mensaje") {
      senales = riesgo ? riesgo.senales.map((s: estafas.Senal) => s.explicacion) : [];
      frases = ["Cuidado. Este mensaje puede ser una estafa.", ...senales.slice(0, 3), "Esto pasa a veces en las estafas.", "Tú decides qué hacer."];
    } else {
      frases = ["Cuidado. Este papel puede ser una estafa.", "Los bancos nunca te piden tu clave ni tu PIN.", "Tú decides qué hacer."];
    }
    const avisados: string[] = riesgo?.avisados ?? [];
    frases.push(...(avisados.length ? [`Como acordaste, he avisado a ${avisados.join(" y ")}.`] : preguntaApoyo(p)));
    return { ...base, sospechoso: true, quedan_antes: null, quedan_despues: null, alcanza: null, pictograma: "aviso", senales,
             aviso_id: riesgo?.aviso_id ?? null, avisados, texto_lectura_facil: frases.join(" ") };
  }

  // 2. Nómina: es dinero que entra, no que sale.
  if (d.tipo === "nomina") {
    const frases = ["Es tu nómina."];
    if (d.importe !== null) frases.push(`Te pagan ${euros(d.importe)}.`);
    frases.push("No tienes que pagar nada.");
    return { ...base, texto_lectura_facil: frases.join(" ") };
  }

  // 3. Papel sin dinero (por ejemplo, una carta del banco que solo informa).
  if (d.importe === null) {
    const frases = ["En este papel no hay que pagar nada."];
    if (d.fecha_limite) frases.push(`La fecha que pone es el ${fechaEnPalabras(d.fecha_limite)}.`);
    frases.push(...preguntaApoyo(p));
    return { ...base, texto_lectura_facil: frases.join(" ") };
  }

  const importe = d.importe;

  // 4. Ticket: ya está pagado. Solo se apunta si pagó en efectivo.
  if (d.tipo === "ticket") {
    const empieza = sinTildes(titulo).startsWith("ticket") ? "Es el " : "Es un ticket: ";
    const frases = [`${empieza}${titulo}.`, `Pagaste ${euros(importe)}.`];
    if (buscarTicket(p, d)) {
      frases.push("Ya está apuntado.", `Te quedan ${euros(quedan)} ${enTusCosas}.`);
      return { ...base, pictograma: "bolsa", texto_lectura_facil: frases.join(" ") };
    }
    limites.comprobar(p, importe, d.titulo, "mis_cosas"); // sin saldo o absurdo: no se apunta
    p.movimientos.push({ fecha: hoy().iso, concepto: d.titulo, importe, tipo: "gasto", hucha: "mis_cosas", destinatario: d.remitente,
                         registrado_por: "persona" });
    const despues = r2(quedan - importe);
    frases.push(`Lo he apuntado ${enTusCosas}.`, `Te quedan ${euros(despues)}.`);
    return { ...base, quedan_despues: despues, alcanza: despues >= 0, apuntado: true, pictograma: "bolsa", texto_lectura_facil: frases.join(" ") };
  }

  // 5. Gasto fijo que ya estaba en su plan (la luz, el alquiler...).
  const fijo = buscarEnPlan(p, d);
  if (fijo) {
    return { ...base, en_plan: true, pictograma: fijo.pictograma ?? base.pictograma,
             texto_lectura_facil: ["Ya estaba en tu plan.", `Se paga solo el día ${fijo.dia}.`, "No tienes que hacer nada."].join(" ") };
  }

  // 6. Algo nuevo que pagar: se dice cuánto le queda si lo paga. No se paga nada.
  const despues = r2(quedan - importe);
  const lo = FEMENINOS.has(d.tipo) ? "la" : "lo";
  const frases = ["No estaba en tu plan."];
  if (despues >= 0) frases.push(`Si ${lo} pagas, te quedan ${euros(despues)} ${enTusCosas}.`);
  else frases.push(`Son ${euros(importe)}.`, `${mayuscula(enTusCosas)} te quedan ${euros(quedan)}.`, `Te faltan ${euros(-despues)}.`);
  if (d.fecha_limite) frases.push(`Tienes hasta el ${fechaEnPalabras(d.fecha_limite)}.`);
  frases.push(...preguntaApoyo(p));
  return { ...base, quedan_despues: despues, alcanza: despues >= 0, texto_lectura_facil: frases.join(" ") };
}
