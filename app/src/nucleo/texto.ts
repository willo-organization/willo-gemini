/** Utilidades de texto y números compartidas. */

/** Redondeo a céntimos, como round(x, 2) en Python. */
export const r2 = (x: number): number => Math.round((x + Number.EPSILON) * 100) / 100;

/** 'Compañía de la Luz' -> 'compania de la luz'. Para comparar sin tildes ni mayúsculas. */
export function sinTildes(t: string): string {
  return t.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "");
}

export const mayuscula = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const minuscula = (s: string): string => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** Escapa un texto para usarlo dentro de una expresión regular. */
export const escaparRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Límite de palabra que entiende letras con tilde y ñ (\b de JS solo entiende ASCII). */
export const B_INI = "(?<![\\p{L}\\p{N}_])";
export const B_FIN = "(?![\\p{L}\\p{N}_])";
export const palabra = (s: string): RegExp => new RegExp(`${B_INI}${s}${B_FIN}`, "u");
