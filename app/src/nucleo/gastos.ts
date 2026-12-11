/**
 * Registro de gastos dictados por la persona de apoyo.
 *
 * El audio lo transcribe Gemini (POST /gastos/transcribir).
 * Aquí convertimos la frase en un gasto: importe, hucha y concepto.
 * Ejemplo: "He pagado 45 euros de luz de Javi" -> 45 €, hucha casa, "Luz".
 */

import { ErrorApi } from "./tipos";
import { palabra, sinTildes } from "./texto";

const CATEGORIAS: Record<string, string[]> = {
  casa: ["luz", "agua", "gas", "alquiler", "internet", "telefono", "movil", "comunidad", "abono", "transporte", "metro", "autobus"],
  comida: ["supermercado", "mercadona", "compra", "comida", "fruta", "carniceria", "panaderia"],
  mis_cosas: ["ropa", "zapatillas", "camiseta", "regalo", "peluqueria", "farmacia", "gafas"],
  ocio: ["cine", "bar", "cafe", "cena", "concierto", "excursion", "entrada", "futbol"],
};

const IMPORTE = /(\d+(?:[.,]\d{1,2})?)\s*(?:€|euros?(?![\p{L}])|eur(?![\p{L}]))/iu;
const NUM_SUELTO = /(?<![\p{L}\p{N}])(\d+(?:[.,]\d{1,2})?)(?![\p{L}\p{N}])/u;

export function interpretar(texto: string) {
  const m = IMPORTE.exec(texto) ?? NUM_SUELTO.exec(texto);
  if (!m) throw new ErrorApi(422, "No encuentro el importe. Di, por ejemplo: «45 euros de luz».");
  const importe = parseFloat(m[1].replace(",", "."));
  const t = sinTildes(texto);
  let hucha = "mis_cosas";
  let concepto: string | null = null;
  buscar: for (const [h, ps] of Object.entries(CATEGORIAS)) {
    for (const p of ps) {
      if (palabra(p).test(t)) {
        hucha = h;
        concepto = p[0].toUpperCase() + p.slice(1);
        break buscar;
      }
    }
  }
  if (!concepto) {
    // Lo que va después de "de"/"en" tras el importe, como concepto aproximado.
    const resto = texto.slice(m.index + m[0].length);
    const cm = /(?<![\p{L}])(?:de|en|para)\s+(.+?)(?:\s+de\s+[\p{L}\p{N}_]+)?[.]?$/iu.exec(resto);
    concepto = cm ? cm[1].trim() : "Gasto";
    concepto = concepto[0].toUpperCase() + concepto.slice(1); // no "capitalize": pasaría "Marta" a "marta"
  }
  return { importe, hucha, concepto, texto_original: texto };
}
