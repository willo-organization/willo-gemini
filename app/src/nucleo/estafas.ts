/**
 * Escudo antiestafas con reglas explicables.
 *
 * Nunca bloquea un pago: devuelve señales, preguntas en lectura fácil y si
 * conviene avisar al círculo de apoyo (solo a quien tenga consentimiento previo).
 * No analiza emociones de la voz: solo usa lo que la persona dice y los datos del pago.
 */

import { euros } from "./easyread";
import { estadoHuchas } from "./huchas";
import { B_FIN, B_INI, escaparRegex, sinTildes } from "./texto";
import type { Persona } from "./tipos";

export interface Senal {
  id: string;
  peso: number;
  explicacion: string;
}

/** (id, palabras clave, peso, explicación en lectura fácil) */
const REGLAS_TEXTO: [string, string[], number, string][] = [
  // Meter prisa es una señal de estafa, aunque sea con una palabra corta como "ya" o "ahora".
  ["urgencia", ["urgente", "urgencia", "ya", "ahora", "rapido", "rapidamente", "hoy", "esta noche", "enseguida", "en seguida",
                "cuanto antes", "lo antes posible", "inmediatamente", "corre prisa", "corre", "date prisa", "deprisa",
                "no hay tiempo", "no tengo tiempo", "en cinco minutos", "en 5 minutos", "antes de que", "se acaba", "ultimo dia"], 2,
   "Te meten prisa. Quien te quiere no te mete prisa con el dinero."],
  ["secreto", ["no se lo digas", "no digas nada", "es un secreto", "solo entre nosotros"], 3, "Te piden que no se lo cuentes a nadie."],
  ["codigos", ["codigo", "clave", "contrasena", "pin", "sms"], 3, "Te piden un código. El banco nunca te pide códigos."],
  ["premio", ["premio", "has ganado", "sorteo", "loteria", "herencia"], 2, "Te dicen que has ganado algo, pero tienes que pagar."],
  ["relacion_nueva", ["amigo nuevo", "amiga nueva", "novio", "novia", "por internet", "por instagram", "por whatsapp", "por tiktok",
                      "lo conoci", "la conoci", "de instagram", "de internet", "de whatsapp", "de tiktok", "de tinder", "de facebook",
                      "por facebook", "por tinder", "no lo conozco", "no la conozco"], 2,
   "Es una persona que conoces desde hace poco."],
  ["suplantacion", ["soy del banco", "del banco", "hacienda", "la policia"], 2, "Dicen que son del banco, de Hacienda o de la policía."],
  // "Hola mamá, me he cambiado de número": la estafa más típica por WhatsApp.
  ["numero_cambiado", ["nuevo numero", "numero nuevo", "cambiado de numero", "cambie de numero", "cambiado el numero",
                       "se me ha roto el movil", "perdi el movil", "he perdido el movil", "tu hijo", "tu hija", "soy yo"], 3,
   "Dice que ha cambiado de número. Es un engaño muy común. Llama a su número de siempre."],
  // Cartas falsas de "la Seguridad Social" o "Hacienda": piden fotos del DNI y del banco por correo.
  ["datos_personales", ["dni", "nie", "foto del dni", "fotos del dni", "ambas caras", "extracto bancario", "extracto del banco",
                        "datos bancarios", "numero de cuenta", "iban", "datos personales", "cambio de datos"], 3,
   "Te piden tu DNI o datos del banco. Nunca los mandes por correo ni por mensaje."],
  ["ayuda_falsa", ["incremento de las prestaciones", "incremento de la prestacion", "subida de la pension", "ayuda de",
                   "devolucion de", "ataque informatico", "se han perdido"], 2,
   "Te prometen dinero o dicen que se han perdido tus datos. Es un truco muy usado."],
  ["pide_dinero", ["dame", "mandame", "enviame", "pasame", "ingresame", "hazme un bizum", "mandame un bizum", "necesito dinero",
                   "necesito que me", "transfiereme", "hacer un bizum", "hacerme un bizum", "hacer una transferencia",
                   "hacerme una transferencia", "hazme una transferencia"], 1,
   "Te pide dinero."],
  ["prestamo", ["prestame", "prestar", "dejame dinero", "me lo devuelve", "me los devuelve", "me la devuelve", "me las devuelve",
                "te lo devuelvo", "te los devuelvo", "te lo devolvere", "te los devolvere", "me lo devolvera", "me los devolvera"], 1,
   "Te piden dinero prestado."],
];

const REGLAS = REGLAS_TEXTO.map(([id, claves, peso, explicacion]) => ({
  id, peso, explicacion,
  re: new RegExp(`${B_INI}(?:${claves.map((c) => escaparRegex(sinTildes(c))).join("|")})${B_FIN}`, "u"),
}));

/** Señales que hacen sospechoso un pago aunque se diga que es de la familia. */
const SENALES_DE_ENGANO = new Set(["numero_desconocido", "numero_cambiado", "suplantacion", "secreto", "codigos", "premio",
                                   "relacion_nueva", "remitente_desconocido"]);
const FAMILIA = new RegExp(`${B_INI}(hermano|hermana|hermanos|hermanas|madre|padre|mama|papa|padres|abuelo|abuela|abuelos|tio|tia|tios|primo|prima|primos|hijo|hija|hijos|familia|familiar|familiares|cunado|cunada|sobrino|sobrina)${B_FIN}`, "u");

/** ¿Se envía a la familia? Mira a quién va (p. ej. "mis hermanos") y lo que ha contado la persona. */
const esFamilia = (destinatario: string | null | undefined, ctx: string) => FAMILIA.test(sinTildes(destinatario ?? "") + " " + ctx);

/** '+34 600 000 101' -> '600000101'. Compara los 9 últimos dígitos (números de España). */
export const numero = (telefono?: string | null): string => (telefono ?? "").replace(/\D/g, "").slice(-9);

function senalesDeTexto(ctx: string): Senal[] {
  return REGLAS.filter((r) => r.re.test(ctx)).map(({ id, peso, explicacion }) => ({ id, peso, explicacion }));
}

const nivelDe = (puntos: number) => (puntos >= 5 ? "alto" : puntos >= 3 ? "medio" : "bajo");

/**
 * `telefono`: el número de quien pide el dinero, si se sabe (por ejemplo, de un pantallazo).
 * `destinatario` puede ser vacío: en un pantallazo a veces no se ve quién escribe.
 * Entonces no decimos "nunca le has enviado dinero", porque no lo sabemos.
 */
export function evaluarPago(p: Persona, destinatario: string | null | undefined, importe: number, contexto = "", telefono?: string | null) {
  let senales: Senal[] = [];
  const contactos = p.contactos ?? [];
  const conocidos = new Set([...(p.destinatarios_conocidos ?? []).map(sinTildes), ...contactos.map((c) => sinTildes(c.nombre))]);
  const nombreConocido = !!destinatario && conocidos.has(sinTildes(destinatario));

  const num = numero(telefono);
  const contacto = num ? contactos.find((c) => numero(c.telefono) === num) : undefined;
  if (num && !contacto) {
    // "Hola, soy Ana, este es mi número nuevo": la estafa más típica por WhatsApp.
    senales.push(nombreConocido
      ? { id: "numero_desconocido", peso: 3, explicacion: `Dice que es ${destinatario}, pero no tienes guardado este número.` }
      : { id: "numero_desconocido", peso: 2, explicacion: "No tienes guardado este número." });
  }
  if (!destinatario && !num) {
    senales.push({ id: "remitente_desconocido", peso: 2, explicacion: "No se ve quién te lo pide. Antes de enviar nada, comprueba quién es." });
  } else if (!nombreConocido && !contacto && destinatario) {
    senales.push({ id: "destinatario_nuevo", peso: 2, explicacion: `Nunca has enviado dinero a ${destinatario}.` });
  }

  const libre = estadoHuchas(p).filter((h) => h.id === "mis_cosas" || h.id === "ocio").reduce((s, h) => s + h.quedan, 0);
  if (importe > Math.max(libre, 0))
    senales.push({ id: "importe_alto", peso: 2, explicacion: `Son ${euros(importe)}. Es más de lo que te queda este mes para tus cosas.` });

  const ctx = sinTildes(contexto);
  senales.push(...senalesDeTexto(ctx));

  // Dinero a la familia (un hermano, su madre…): no es "alguien nuevo". Solo si no hay otras
  // señales de engaño: "mi hijo me escribe desde un número nuevo" sigue siendo sospechoso.
  if (esFamilia(destinatario, ctx) && !senales.some((s) => SENALES_DE_ENGANO.has(s.id)))
    senales = senales.filter((s) => s.id !== "destinatario_nuevo");

  const puntos = senales.reduce((s, x) => s + x.peso, 0);
  const nivel = nivelDe(puntos);
  const preguntas = nivel === "bajo" ? [] : [
    destinatario ? `¿Conoces a ${destinatario} en persona?` : "¿Sabes seguro quién te lo pide?",
    "¿Te han pedido el dinero por teléfono o por mensaje?",
    "¿Quieres pensarlo un rato antes de enviarlo?",
  ];
  return {
    nivel_riesgo: nivel,
    puntos,
    senales,
    preguntas,
    texto_lectura_facil: texto(nivel, senales),
    bloquea: false, // La decisión siempre es de la persona.
    sugerir_aviso_apoyo: nivel === "alto",
  } as Record<string, any>;
}

const CORREO_GRATIS = /[\w.+-]+@(?:gmail|hotmail|outlook|yahoo|live|icloud|protonmail)\.[a-z]{2,}/;
const ES_OFICIAL = new RegExp(`${B_INI}(seguridad social|inss|hacienda|agencia tributaria|banco|policia|correos|dgt)${B_FIN}`, "u");

/** Solo las reglas del texto (sin pagos ni números). Para cartas que piden algo. */
export function evaluarTexto(t: string) {
  const ctx = sinTildes(t);
  const senales = senalesDeTexto(ctx);
  if (CORREO_GRATIS.test(ctx) && ES_OFICIAL.test(ctx))
    senales.push({ id: "correo_no_oficial", peso: 3, explicacion: "Dicen que son un organismo oficial, pero piden escribir a un correo normal." });
  const puntos = senales.reduce((s, x) => s + x.peso, 0);
  const nivel = nivelDe(puntos);
  return { nivel_riesgo: nivel, puntos, senales, texto_lectura_facil: texto(nivel, senales), bloquea: false } as Record<string, any>;
}

function texto(nivel: string, senales: Senal[]): string {
  if (nivel === "bajo") return "No he visto nada raro. Tú decides.";
  return ["Espera un momento.", "He visto algo raro.", ...senales.slice(0, 3).map((s) => s.explicacion), "Puedes enviarlo o esperar. Tú decides."].join(" ");
}
