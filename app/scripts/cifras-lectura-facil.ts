/**
 * Cifras de lectura fácil: texto original frente a lo que dice Noa (las de la presentación).
 *
 * Uso, desde la carpeta app:
 *     npm run cifras
 *     npm run cifras -- "Pega aquí el texto de un papel real"
 *
 * Los textos originales de abajo están escritos por el equipo, al estilo de los papeles
 * reales (no son copias de documentos de nadie). Las frases de Noa son las que devuelve la API.
 */

import { comprobar } from "../src/nucleo/easyread";

export const EJEMPLOS: [string, string, string][] = [
  ["Carta falsa de la Seguridad Social",
   "Le comunicamos que, tras la revisión de su expediente de prestaciones, se ha detectado un pago indebido que deberá regularizar mediante transferencia bancaria en el plazo improrrogable de 48 horas, a fin de evitar la suspensión cautelar de su prestación y el inicio del correspondiente procedimiento sancionador.",
   "Cuidado. Este papel puede ser una estafa. Los bancos nunca te piden tu clave ni tu PIN. Tú decides qué hacer. ¿Quieres hablarlo con Ana?"],
  ["Multa de aparcamiento",
   "Se le notifica la denuncia formulada por infracción del artículo 94.2 del Reglamento General de Circulación, consistente en estacionar en zona reservada para carga y descarga, sancionada con multa de 90 euros, pudiendo acogerse a la reducción del importe si efectúa el pago dentro del plazo de veinte días naturales contados desde el siguiente a la notificación.",
   "He leído: multa de aparcamiento. 90 €. Hay que pagar antes del 20 de diciembre. ¿Es correcto?"],
  ["Factura de la luz",
   "El importe correspondiente al periodo de facturación indicado será cargado en la cuenta bancaria designada a tal efecto en la fecha de vencimiento señalada, de conformidad con las condiciones generales del contrato de suministro eléctrico suscrito por el titular.",
   "Ya estaba en tu plan. Se paga solo el día 20. No tienes que hacer nada."],
];

const args = process.argv.slice(2);
if (args.length) {
  const r = comprobar(args.join(" "));
  console.log(`Nota: ${r.indice_fernandez_huerta} · fácil: ${r.es_facil ? "sí" : "no"}`);
  for (const p of r.problemas) console.log(`- ${p}`);
} else {
  console.log("| Papel | Original | Noa |\n|---|---|---|");
  for (const [nombre, original, noa] of EJEMPLOS)
    console.log(`| ${nombre} | ${comprobar(original).indice_fernandez_huerta} | ${comprobar(noa).indice_fernandez_huerta} |`);
  console.log("\nEscala: 0-30 muy difícil · 30-50 difícil · 50-60 algo difícil · 60-70 normal · 70-80 bastante fácil · 80-90 fácil · 90-100 muy fácil.");
}
