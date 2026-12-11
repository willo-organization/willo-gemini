/**
 * Límites del dinero. Los comprueba el código antes de apuntar cualquier movimiento.
 *
 * 1. Nada deja una hucha en negativo: si no llega, no se apunta.
 * 2. Más de 1.000 € en un día (gastado o recibido): se puede, pero se avisa siempre al círculo de apoyo.
 *    Si no hay nadie a quien avisar, no se apunta.
 * 3. Nada pasa de 1.000.000 € en Willo: es un error, no un movimiento de verdad.
 */

import { conPermiso } from "./apoyo";
import { avisar } from "./avisos";
import { euros } from "./easyread";
import { hoy } from "./fecha";
import { estadoHuchas } from "./huchas";
import { r2 } from "./texto";
import type { Persona } from "./tipos";

export const LIMITE_DIARIO = 1000.0;
export const LIMITE_APP = 1_000_000.0;
export const TEXTO_LIMITE_APP = "Error en la operación. El importe no es válido. Revisa la cantidad e inténtalo de nuevo.";

/** El movimiento no se apunta. `texto`: la frase para la persona. `paraApoyo`: la de su círculo (se le manda al momento). */
export class FueraDeLimite extends Error {
  /** 409: no se puede apuntar. 422: el importe ni siquiera es válido (más de 1.000.000 €). */
  constructor(public texto: string, public codigo: string, public paraApoyo?: string, public status = 409) {
    super(texto);
  }
}

/** Un pago que no se ha podido apuntar: se avisa al círculo (sus personas de confianza). Devuelve a quién. */
export function avisarBloqueo(p: Persona, texto: string): string[] {
  const miembros = conPermiso(p, "recibir_avisos_estafa");
  if (!miembros.length) return [];
  return avisar(p, miembros, "pago_no_permitido", `Aviso de Willo: ${texto} No se ha apuntado. Llámale con calma.`).para_nombres;
}

/** Lo que ha salido (gasto) o entrado (ingreso) hoy. */
export function movidoHoy(p: Persona, tipo: "gasto" | "ingreso" = "gasto"): number {
  const h = hoy().iso;
  return r2(p.movimientos.filter((m) => m.fecha === h && (m.tipo === "ingreso") === (tipo === "ingreso")).reduce((s, m) => s + m.importe, 0));
}

/** Cifras para avisar antes (no apunta ni avisa a nadie). Lo usan Noa y la pantalla. */
export function revisar(p: Persona, importe: number, hucha?: string | null, tipo: "gasto" | "ingreso" = "gasto") {
  let quedan: number | null = null;
  if (tipo === "gasto" && hucha) quedan = estadoHuchas(p).find((h) => h.id === hucha)?.quedan ?? null;
  const hoyMovido = movidoHoy(p, tipo);
  return {
    fuera_de_app: importe > LIMITE_APP,
    negativo: quedan !== null && r2(quedan - importe) < 0,
    quedan,
    pasa_limite_diario: hoyMovido + importe > LIMITE_DIARIO,
    movido_hoy: hoyMovido,
  };
}

/**
 * Llamar justo antes de apuntar un movimiento. Si no se puede, lanza FueraDeLimite.
 * yaPagado: un gasto que ya ha ocurrido y la persona de apoyo apunta para las cuentas del juzgado.
 * No se bloquea por saldo (si no se apuntara, el informe estaría mal), pero sí los otros límites.
 * Si pasa de 1.000 € hoy, avisa al círculo y devuelve a quién (para decírselo a la persona).
 */
export function comprobar(p: Persona, importe: number, concepto: string, hucha?: string | null,
                          tipo: "gasto" | "ingreso" = "gasto", yaPagado = false): string[] {
  const r = revisar(p, importe, hucha, tipo);
  const nombre = p.nombre;
  if (r.fuera_de_app)
    throw new FueraDeLimite(TEXTO_LIMITE_APP, "limite_app", `${nombre} ha intentado una operación de ${euros(importe)} (${concepto}). El importe no es válido.`);
  if (r.negativo && !yaPagado) {
    const falta = r2(importe - (r.quedan ?? 0));
    throw new FueraDeLimite(`No te llega. Te faltan ${euros(falta)}. No lo apunto: tu hucha se quedaría en negativo.`, "saldo_negativo",
                            `${nombre} ha intentado pagar ${euros(importe)} (${concepto}), pero no le llega: le faltan ${euros(falta)}.`);
  }
  if (!r.pasa_limite_diario) return [];
  const miembros = conPermiso(p, "recibir_avisos_estafa");
  if (!miembros.length)
    throw new FueraDeLimite(`Hoy pasarías de ${euros(LIMITE_DIARIO)}. Para eso tiene que saberlo una persona de confianza, y no tienes a nadie.`, "limite_diario");
  const verbo = tipo === "ingreso" ? "recibir" : "gastar";
  const total = euros(r2(r.movido_hoy + importe));
  return avisar(p, miembros, "limite_diario",
                `Aviso de Willo: ${nombre} va a ${verbo} ${euros(importe)} (${concepto}). Hoy suma ${total}: pasa del límite de ${euros(LIMITE_DIARIO)} al día. La decisión es suya.`).para_nombres;
}
