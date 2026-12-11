/**
 * Avisos al círculo de apoyo.
 *
 * Se guardan con la persona (los lee la pantalla "móvil de Ana" en /demo/apoyo).
 * Además se mandan por el canal que tenga configurado el banco (Telegram en la demo):
 * quien monta el Worker registra la función con fijarMensajero().
 */

import { ahora } from "./fecha";
import type { Aviso, Miembro, Persona } from "./tipos";

export type Mensajero = (miembro: Miembro, texto: string) => void;

let mensajero: Mensajero = () => {};

/** El canal de salida de los avisos (Telegram, push del banco, SMS...). Por defecto, ninguno. */
export function fijarMensajero(m: Mensajero | null): void {
  mensajero = m ?? (() => {});
}

/**
 * Crea UN aviso, aunque vaya a varias personas del círculo, y lo manda a cada una.
 * Cada aviso tiene id ("av_1", "av_2"...), estado ("nuevo") y resultado (null hasta que se sepa).
 * `datos` son campos extra, por ejemplo destinatario, importe y señales de una posible estafa.
 */
export function avisar(p: Persona, miembros: Miembro | Miembro[], tipo: string, texto: string, datos: Record<string, unknown> = {}): Aviso {
  const lista = Array.isArray(miembros) ? miembros : [miembros];
  const aviso: Aviso = {
    id: `av_${p.avisos.length + 1}`,
    fecha: ahora(),
    para: lista[0].id,
    para_nombre: lista[0].nombre,
    para_ids: lista.map((m) => m.id),
    para_nombres: lista.map((m) => m.nombre),
    tipo,
    estado: "nuevo",
    resultado: null,
    texto,
    ...datos,
  };
  p.avisos.push(aviso);
  for (const m of lista) mandar(m, texto);
  return aviso;
}

export const buscar = (p: Persona, id: string): Aviso | undefined => p.avisos.find((a) => a.id === id);

export const esPara = (a: Aviso, miembroId: string): boolean => (a.para_ids ?? [a.para]).includes(miembroId);

/** Manda un mensaje nuevo sobre un aviso que ya existe. No crea otro aviso. */
export function mandarOtraVez(p: Persona, a: Aviso, texto: string): void {
  for (const m of p.circulo_apoyo) if (esPara(a, m.id)) mandar(m, texto);
}

function mandar(m: Miembro, texto: string): void {
  try {
    mensajero(m, texto);
  } catch {
    // Un fallo del canal de avisos no debe romper nada.
  }
}
