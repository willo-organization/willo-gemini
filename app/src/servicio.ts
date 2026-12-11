/**
 * Operaciones de Willo que usan a la vez la API (pantallas y bancos) y las herramientas de Noa.
 * Así una pregunta por voz, por chat o desde la app del banco da siempre las mismas cifras.
 * Aquí no hay HTTP ni IA: solo el núcleo (nucleo/) aplicado a una persona.
 */

import { conPermiso } from "./nucleo/apoyo";
import { avisar, buscar as buscarAviso, mandarOtraVez } from "./nucleo/avisos";
import * as compras from "./nucleo/compras";
import { euros } from "./nucleo/easyread";
import * as estafas from "./nucleo/estafas";
import { ahora, hoy } from "./nucleo/fecha";
import * as huchas from "./nucleo/huchas";
import * as limites from "./nucleo/limites";
import { progresoMeta } from "./nucleo/huchas";
import { sinTildes } from "./nucleo/texto";
import { type Aviso, ErrorApi, type Miembro, type Persona } from "./nucleo/tipos";

/** ¿Puedo comprarlo? Cifras de las huchas + límites + pausa para pensar. No recomienda. */
export function evaluarCompra(p: Persona, importe: number, concepto: string, hucha?: string | null, antes: huchas.CompraPensada[] = []) {
  const r = huchas.evaluarCompra(p, importe, concepto, hucha, antes);
  // Más de 1.000 € hoy (con lo que ya ha pensado en la conversación): se puede, pero se avisa al círculo.
  r.pasa_limite_diario = r.alcanza && limites.revisar(p, importe + r.pensado_antes).pasa_limite_diario;
  if (r.pasa_limite_diario) r.texto_lectura_facil += " Con esto, hoy pasas de 1.000 €. Si lo compras, se lo diré a tu persona de apoyo.";
  const pausa = p.pausa_para_pensar;
  r.pausa_para_pensar = !!(pausa && pausa.activa && importe >= pausa.desde_importe);
  if (r.pausa_para_pensar) r.texto_lectura_facil += " Tú activaste la pausa para pensar. ¿Lo miramos otra vez en 10 minutos?";
  return r;
}

export interface Decision {
  concepto: string;
  importe: number;
  decision: "comprar" | "esperar" | "hablarlo";
  palabras_persona?: string;
  pidio_apoyo?: boolean;
  compartir?: boolean;
  hucha?: string | null;
  pagado?: boolean;
}

/** Guarda lo que decidió la persona y avisa a su círculo si ella quiere. La app respeta la decisión. */
export function registrarDecision(p: Persona, d: Decision) {
  const hucha = huchas.buscarHucha(p, d.hucha).id;
  let pendiente = null;
  let avisadosLimite: string[] = [];
  // Primero el dinero: si no se permite (limites), no se guarda nada.
  if (d.decision === "comprar" && d.importe > 0) {
    if (d.pagado) {
      // Ya está pagado: el dinero baja ahora. Si estaba en "Quiero comprar", sale de ahí.
      avisadosLimite = compras.pagar(p, d.concepto, d.importe, hucha).avisados_limite;
    } else {
      // Solo lo ha decidido: se apunta en "Quiero comprar". El dinero baja cuando lo pague.
      // Algo que no le llega no se apunta: después no lo podría pagar sin quedarse en negativo.
      const rev = limites.revisar(p, d.importe, hucha);
      if (rev.negativo) {
        const falta = euros(Math.round((d.importe - (rev.quedan ?? 0)) * 100) / 100);
        throw new limites.FueraDeLimite(`No te llega. Te faltan ${falta}. No lo apunto en Quiero comprar.`, "saldo_negativo",
          `${p.nombre} ha querido apuntar ${d.concepto} (${euros(d.importe)}), pero no le llega: le faltan ${falta}.`);
      }
      pendiente = compras.apuntar(p, d.concepto, d.importe, hucha);
    }
  }
  const reg = { concepto: d.concepto, importe: d.importe, decision: d.decision, palabras_persona: d.palabras_persona ?? "",
                pidio_apoyo: !!d.pidio_apoyo, compartir: d.compartir ?? true, hucha: d.hucha ?? null, pagado: !!d.pagado, fecha: ahora() };
  p.decisiones.push(reg);
  const avisados: Aviso[] = [];
  if (reg.compartir) {
    const verbo = { comprar: d.pagado ? "compró" : "ha decidido comprar", esperar: "decidió esperar para comprar", hablarlo: "quiere hablar de" }[d.decision];
    const texto = d.decision === "hablarlo"
      ? `${p.nombre} quiere hablar contigo de ${d.concepto}.`
      : `${p.nombre} ${verbo} ${d.concepto}. Lo decidió ${p.pronombre ?? "él"}.`;
    for (const m of conPermiso(p, "ver_decisiones")) avisados.push(avisar(p, m, "decision", texto));
  }
  let texto = pendiente
    ? "Lo he apuntado en Quiero comprar. Tu dinero no baja todavía. Baja cuando lo pagues. Es tu decisión."
    : "Lo he apuntado. Es tu decisión.";
  if (avisadosLimite.length) texto += ` Hoy pasas de 1.000 €: se lo he dicho a ${avisadosLimite.join(" y ")}.`;
  return { guardado: reg, avisados: avisados.map((a) => a.para_nombre), avisados_limite: avisadosLimite, compra_pendiente: pendiente,
           texto_lectura_facil: texto };
}

export interface Pago {
  destinatario?: string | null;
  importe: number;
  contexto?: string;
  telefono?: string | null;
}

function crearAvisoEstafa(p: Persona, pago: Pago, r: Record<string, any>, miembros: Miembro[], antes = ""): Aviso {
  const senales = r.senales as estafas.Senal[];
  const texto = `${antes}Aviso de Willo: puede que alguien esté intentando engañar a ${p.nombre}. `
    + `Le piden ${euros(pago.importe)} para ${pago.destinatario || "alguien desconocido"}. `
    + `Señales: ${senales.map((s) => s.explicacion.replace(/[. ]+$/, "")).join("; ")}. La decisión es suya. Llámale con calma.`;
  return avisar(p, miembros, "posible_estafa", texto, { destinatario: pago.destinatario || "alguien desconocido", importe: Number(pago.importe),
                                                       senales: senales.map((s) => s.explicacion) });
}

/** Un aviso de estafa de hoy, al mismo destinatario y por el mismo importe, que aún no tiene resultado. */
function avisoAbierto(p: Persona, pago: Pago): Aviso | undefined {
  const h = hoy().iso;
  const dest = (pago.destinatario || "alguien desconocido").trim().toLowerCase();
  return [...p.avisos].reverse().find((a) => a.tipo === "posible_estafa" && a.fecha.startsWith(h) && a.resultado == null
    && String(a.destinatario ?? "").trim().toLowerCase() === dest && a.importe === Number(pago.importe));
}

/** Reglas antiestafa + un solo aviso al círculo si el riesgo es alto. Lo usan la voz y la foto. */
export function riesgoYAviso(p: Persona, pago: Pago) {
  const r = estafas.evaluarPago(p, pago.destinatario ?? "", pago.importe, pago.contexto ?? "", pago.telefono);
  r.bloquea = false; // la decisión siempre es de la persona
  r.aviso_id = null;
  r.avisados = [];
  const miembros = conPermiso(p, "recibir_avisos_estafa");
  if (r.sugerir_aviso_apoyo && miembros.length) {
    const a = avisoAbierto(p, pago) ?? crearAvisoEstafa(p, pago, r, miembros);
    r.aviso_id = a.id;
    r.avisados = a.para_nombres;
  }
  return r;
}

/** Escudo antiestafas con el texto completo para la persona. Nunca bloquea. */
export function evaluarRiesgo(p: Persona, pago: Pago) {
  const r = riesgoYAviso(p, pago);
  if (r.avisados.length) r.texto_lectura_facil += ` Como acordaste, he avisado a ${r.avisados.join(" y ")}.`;
  return r;
}

function pideHablar(p: Persona, a: Aviso, mandar = true) {
  const texto = `${p.nombre} ha pedido hablar contigo.`;
  if (a.estado !== "javi_pide_hablar") { // pulsar dos veces no manda dos mensajes
    a.estado = "javi_pide_hablar";
    a.fecha_pide_hablar = ahora();
    if (mandar) mandarOtraVez(p, a, texto);
  }
  const nombres = a.para_nombres.join(" y ");
  const llamara = a.para_nombres.length === 1 ? "Te llamará." : "Te llamarán.";
  return { id: a.id, estado: a.estado, texto, texto_lectura_facil: `Se lo he dicho a ${nombres}. ${llamara}` };
}

/**
 * "Avisar a mi persona de apoyo" de un envío. Si ya había un aviso de este mismo envío, se usa ese. Nunca hay dos.
 * Con riesgo medio no se avisa a nadie solo: el aviso se crea cuando la persona lo pide.
 */
export function pedirHablarDeEnvio(p: Persona, pago: Pago) {
  const a = avisoAbierto(p, pago);
  if (a) return { ...pideHablar(p, a), creado: false };
  // Lo pide ella: basta con que la persona de apoyo pueda ver sus decisiones (nivel Compartir o más).
  const miembros = conPermiso(p, "recibir_avisos_estafa").length ? conPermiso(p, "recibir_avisos_estafa") : conPermiso(p, "ver_decisiones");
  if (!miembros.length) throw new ErrorApi(409, "No hay nadie en el círculo de apoyo para avisar");
  const r = estafas.evaluarPago(p, pago.destinatario ?? "", pago.importe, pago.contexto ?? "", pago.telefono);
  const nuevo = crearAvisoEstafa(p, pago, r, miembros, `${p.nombre} ha pedido hablar contigo. `);
  return { ...pideHablar(p, nuevo, false), creado: true }; // el mensaje ya ha salido al crearlo
}

export function aviso(p: Persona, id: string): Aviso {
  const a = buscarAviso(p, id);
  if (!a) throw new ErrorApi(404, `No existe el aviso ${id}`);
  return a;
}

export const pedirHablar = (p: Persona, avisoId: string) => pideHablar(p, aviso(p, avisoId));

/** La persona envió el dinero o no. Se apunta igual, sin juzgar. */
export function resultadoAviso(p: Persona, avisoId: string, enviado: boolean) {
  const a = aviso(p, avisoId);
  a.resultado = { enviado };
  a.fecha_resultado = ahora();
  return { id: a.id, estado: a.estado, resultado: a.resultado, texto_lectura_facil: "Lo he apuntado. Es tu decisión." };
}

/** Crea una hucha (meta de ahorro) nueva, vacía. El aporte mensual lo calcula el código: 6 meses. */
export function crearMeta(p: Persona, nombreDado: string, importe: number) {
  const nombre = nombreDado.split(/\s+/).filter(Boolean).join(" ");
  if (!nombre) throw new ErrorApi(400, "Ponle un nombre a la hucha");
  if (!(importe > 0 && importe <= 100000)) throw new ErrorApi(422, "Di cuánto dinero quieres juntar.");
  const metas = (p.metas ??= []);
  if (metas.some((m) => m.nombre.toLowerCase() === nombre.toLowerCase())) throw new ErrorApi(409, `Ya tienes una hucha que se llama ${nombre}`);
  const base = sinTildes(nombre).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "hucha";
  const ids = new Set(metas.map((m) => m.id));
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}_${n}`;
  const meta = { id, nombre, importe: Math.round(importe * 100) / 100, ahorrado: 0, aporte_mensual: Math.max(1, Math.round((importe / 6) * 100) / 100) };
  metas.push(meta);
  return progresoMeta(meta);
}
