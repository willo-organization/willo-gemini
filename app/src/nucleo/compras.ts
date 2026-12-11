/**
 * Compras de la persona: "Quiero comprar" (decidido, sin pagar) y "Ya pagado".
 *
 * Decidir comprar algo NO baja el dinero. El dinero baja cuando lo paga de verdad
 * (en la demo lo simula un botón; en la app real lo diría el banco).
 * Si pasan 7 días y no lo ha pagado, la compra sale sola de "Quiero comprar".
 * Willo no paga nada y no bloquea nada: solo apunta.
 */

import { desdeIso, diasEntre, hoy, sumarDias } from "./fecha";
import * as limites from "./limites";
import { mayuscula, sinTildes } from "./texto";
import type { CompraPendiente, Persona } from "./tipos";

export const DIAS_CADUCIDAD = 7;

/** "La entrada del concierto" y "entrada del concierto" son la misma compra. */
const clave = (concepto: string) =>
  sinTildes(concepto).trim().replace(/^(la|el|los|las|un|una|unos|unas)\s+/, "").replace(/\s+/g, " ");

/** Las compras decididas que siguen vivas. Las caducadas se quitan aquí. */
function lista(p: Persona): CompraPendiente[] {
  const h = hoy().iso;
  p.compras_pendientes = (p.compras_pendientes ?? []).filter((c) => c.caduca >= h);
  return p.compras_pendientes;
}

export const pendientes = (p: Persona) =>
  lista(p).map((c) => ({ ...c, dias_restantes: diasEntre(hoy(), desdeIso(c.caduca)) }));

export const buscar = (p: Persona, id: string) => lista(p).find((c) => c.id === id);

/** Ha decidido comprar algo. Si ya estaba apuntado, no se apunta dos veces. */
export function apuntar(p: Persona, concepto: string, importe: number, hucha: string): CompraPendiente {
  const l = lista(p);
  const ya = l.find((c) => clave(c.concepto) === clave(concepto) && c.importe === importe);
  if (ya) return ya;
  p.compras_seq = (p.compras_seq ?? 0) + 1;
  const h = hoy();
  const c = { id: `co_${p.compras_seq}`, concepto, importe, hucha, fecha: h.iso, caduca: sumarDias(h, DIAS_CADUCIDAD).iso };
  l.push(c);
  return c;
}

export function quitar(p: Persona, id: string): boolean {
  const l = lista(p);
  p.compras_pendientes = l.filter((c) => c.id !== id);
  return p.compras_pendientes.length < l.length;
}

/**
 * Ya lo ha pagado: se apunta el gasto (el dinero baja) y sale de "Quiero comprar".
 * Antes, los límites: si deja la hucha en negativo o pasa de 1.000.000 €, no se apunta (FueraDeLimite).
 * Si pasa de 1.000 € hoy, se avisa al círculo: van en avisados_limite.
 */
export function pagar(p: Persona, concepto: string, importe: number, hucha: string, compraId?: string | null) {
  const avisados = limites.comprobar(p, importe, concepto, hucha);
  const l = lista(p);
  let pendiente = compraId ? l.find((c) => c.id === compraId) : undefined;
  pendiente ??= l.find((c) => clave(c.concepto) === clave(concepto) && c.importe === importe)
    ?? l.find((c) => c.importe === importe && c.hucha === hucha);
  if (pendiente) p.compras_pendientes = l.filter((c) => c !== pendiente);
  const mov = { fecha: hoy().iso, concepto: mayuscula(concepto), importe, tipo: "gasto" as const, hucha,
                destinatario: null, registrado_por: "persona" };
  p.movimientos.push(mov);
  return { ...mov, avisados_limite: avisados };
}

/** Lo que ya ha pagado este mes con el dinero de sus cosas. Lo más nuevo, primero. */
export function pagadasEsteMes(p: Persona, hucha = "mis_cosas") {
  const mes = hoy().iso.slice(0, 7);
  return p.movimientos
    .filter((m) => m.tipo === "gasto" && m.hucha === hucha && m.fecha.slice(0, 7) === mes && !m.meta) // meter dinero en una hucha no es una compra
    .map((m) => ({ concepto: m.concepto, importe: m.importe, fecha: m.fecha }))
    .reverse();
}
