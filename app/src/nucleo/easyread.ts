/**
 * Lectura fácil: formato de cifras y comprobador de legibilidad.
 *
 * Índice Fernández-Huerta (adaptación de Flesch al español):
 *     L = 206,84 - 0,60 * P - 1,02 * F
 * P = sílabas por cada 100 palabras, F = palabras por frase.
 * Más alto = más fácil. Por encima de 80 se considera fácil.
 *
 * Ojo: la fórmula de 1959 definía F como "frases por cada 100 palabras". Con esa F,
 * más frases cortas daban peor nota (al revés de lo que debe). Aquí se usa la versión
 * corregida, con palabras por frase, que es la equivalente a la de Flesch.
 */

export const UMBRAL_FACIL = 80.0;
export const MAX_PALABRAS_POR_FRASE = 15;

const VOCALES = "aeiouáéíóúü";
const FUERTES = new Set([..."aeoáéó", ..."íú"]); // í y ú acentuadas rompen el diptongo

/** 80 -> '80 €'; 12.5 -> '12,50 €'; 4800 -> '4.800 €'. Sin decimales cuando no hacen falta. */
export function euros(importe: number): string {
  const entero = Number.isInteger(importe);
  const [ent, dec] = Math.abs(importe).toFixed(entero ? 0 : 2).split(".");
  const miles = ent.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${importe < 0 ? "-" : ""}${miles}${dec ? "," + dec : ""} €`;
}

export function silabas(palabra: string): number {
  palabra = palabra.toLowerCase();
  if (/^\d+$/.test(palabra)) return Math.max(1, palabra.length); // aproximación: "120" se lee "ciento veinte"
  // Cada grupo de vocales es una sílaba, salvo dos vocales fuertes seguidas (hiato).
  let n = 0;
  let previa = "";
  for (const c of palabra) {
    if (VOCALES.includes(c) && (!previa || (FUERTES.has(previa) && FUERTES.has(c)))) n++;
    previa = VOCALES.includes(c) ? c : "";
  }
  return Math.max(n, 1);
}

const palabras = (t: string): string[] => t.toLowerCase().match(/[a-záéíóúüñ0-9]+/g) ?? [];
const frases = (t: string): string[] => t.split(/[.!?¿¡]+/).filter((f) => palabras(f).length > 0);

export function fernandezHuerta(texto: string): number {
  const ps = palabras(texto);
  if (!ps.length) return 0;
  const n = ps.length;
  const p = (ps.reduce((s, w) => s + silabas(w), 0) * 100) / n;
  const f = n / Math.max(frases(texto).length, 1); // palabras por frase
  // La escala va de 0 a 100. Frases muy cortas y simples pueden pasarse de 100: se deja en 100.
  return Math.round(Math.min(Math.max(206.84 - 0.6 * p - 1.02 * f, 0), 100) * 10) / 10;
}

export function comprobar(texto: string) {
  const largas = frases(texto).filter((f) => palabras(f).length > MAX_PALABRAS_POR_FRASE).map((f) => f.trim());
  const tienePorcentaje = texto.includes("%") || texto.toLowerCase().includes("por ciento");
  const indice = fernandezHuerta(texto);
  const problemas: string[] = [];
  if (indice < UMBRAL_FACIL) problemas.push(`Índice ${indice} por debajo de ${UMBRAL_FACIL.toFixed(1)}.`);
  if (largas.length) problemas.push(`${largas.length} frase(s) con más de ${MAX_PALABRAS_POR_FRASE} palabras.`);
  if (tienePorcentaje) problemas.push("Usa porcentajes. En lectura fácil, mejor euros.");
  return { indice_fernandez_huerta: indice, es_facil: problemas.length === 0, problemas, frases_largas: largas };
}
