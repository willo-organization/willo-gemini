/** Cuentas de las huchas. Las cuentas las hace este código, nunca el modelo de lenguaje. */

import { euros } from "./easyread";
import { diasDelMes, hoy } from "./fecha";
import { mayuscula, r2 } from "./texto";
import { ErrorApi, type Hucha, type Meta, type Persona } from "./tipos";

export interface EstadoHucha extends Hucha {
  gastado: number;
  quedan: number;
}

const delMesActual = (fechaIso: string) => fechaIso.slice(0, 7) === hoy().iso.slice(0, 7);

export function estadoHuchas(p: Persona): EstadoHucha[] {
  const gastado: Record<string, number> = {};
  for (const m of p.movimientos)
    if (m.tipo === "gasto" && m.hucha && delMesActual(m.fecha)) gastado[m.hucha] = (gastado[m.hucha] ?? 0) + m.importe;
  return p.huchas.map((h) => {
    const g = r2(gastado[h.id] ?? 0);
    return { ...h, gastado: g, quedan: r2(h.limite_mensual - g) };
  });
}

/** "Para tus cosas" -> "tus cosas"; "Mis cosas" -> "mis cosas". */
export function nombreEnFrase(h: { nombre: string }): string {
  const n = h.nombre.toLowerCase();
  return n.startsWith("para ") ? n.slice(5) : n;
}

/** Pagos fijos del mes (alquiler, luz...). Los hace el banco solo; Willo nunca paga. */
export function pagosDelMes(p: Persona) {
  const h = hoy();
  const pagos = [...(p.gastos_recurrentes ?? [])]
    .sort((a, b) => a.dia - b.dia)
    .filter((g) => g.hucha !== "ahorro") // las huchas de ahorro salen en "Tus huchas", no aquí
    .map((g) => ({ concepto: g.concepto, importe: g.importe, dia: g.dia, corto: g.corto ?? g.concepto.toLowerCase(),
                   pictograma: g.pictograma ?? g.hucha, pagado: g.dia <= h.dia }));
  const pagados = pagos.filter((x) => x.pagado);
  const faltan = pagos.filter((x) => !x.pagado);
  // Una idea por frase (lectura fácil).
  const frases = pagados.map((x) => `Ya has pagado ${x.corto}: ${euros(x.importe)}.`);
  frases.push(...faltan.map((x) => `${mayuscula(x.corto)} se paga el día ${x.dia}: ${euros(x.importe)}.`));
  if (faltan.length) frases.push("Ese dinero ya está guardado. Se paga solo.");
  if (!pagos.length) frases.push("Este mes no tienes pagos fijos.");
  return { pagos, texto_lectura_facil: frases.join(" ") };
}

/** Lo que dice Noa cuando preguntan cuánto dinero queda. */
export function presupuesto(p: Persona) {
  const huchas = estadoHuchas(p);
  // La persona solo piensa en lo que puede gastar. Casa, comida y ahorro ya están apartados.
  const frases = huchas.filter((h) => !["casa", "comida", "ahorro"].includes(h.id))
    .map((h) => `Te quedan ${euros(h.quedan)} para ${nombreEnFrase(h)}.`);
  if ((p.gastos_recurrentes ?? []).some((g) => g.hucha === "casa" || g.hucha === "comida")) frases.push("Lo de casa y comida ya está guardado.");
  return { persona: p.nombre, fecha: hoy().iso, huchas, texto_lectura_facil: frases.join(" ") };
}

export function buscarHucha(p: Persona, huchaId?: string | null): EstadoHucha {
  const huchas = estadoHuchas(p);
  if (huchaId) {
    const h = huchas.find((x) => x.id === huchaId);
    if (!h) throw new ErrorApi(400, `No existe la hucha ${huchaId}`);
    return h;
  }
  // Por defecto, las compras personales salen de "Mis cosas".
  return huchas.find((x) => x.id === "mis_cosas") ?? huchas[0];
}

function diasHastaFinDeMes(): number {
  const h = hoy();
  return diasDelMes(h.anio, h.mes) - h.dia + 1;
}

export interface CompraPensada {
  concepto: string;
  importe: number;
}

/**
 * Devuelve las cifras y un texto en lectura fácil. No recomienda nada.
 * `antes`: lo que ya ha pensado comprar en esta conversación. Se resta primero, así
 * "y otros zapatos de 45 €" no vuelve a contar desde el dinero de la hucha.
 */
export function evaluarCompra(p: Persona, importe: number, concepto: string, huchaId?: string | null, antes: CompraPensada[] = []) {
  const h = buscarHucha(p, huchaId);
  const pensado = r2(antes.reduce((s, a) => s + a.importe, 0));
  const quedanAntes = r2(h.quedan - pensado);
  const quedanDespues = r2(quedanAntes - importe);
  const alcanza = quedanDespues >= 0;
  const frases = [`En la hucha de ${nombreEnFrase(h)} te quedan ${euros(h.quedan)}.`];
  if (antes.length) {
    frases.push(`Antes has pensado en ${antes.map((a) => `${a.concepto} (${euros(a.importe)})`).join(" y ")}.`);
    frases.push(`Con eso, te quedarían ${euros(quedanAntes)}.`);
  }
  if (alcanza) {
    frases.push(`Si compras${antes.length ? " también" : ""} ${concepto}, te quedan ${euros(quedanDespues)}.`);
  } else {
    frases.push(`${mayuscula(concepto)} cuesta ${euros(importe)}.`);
    frases.push(`Te faltan ${euros(r2(-quedanDespues))}.`);
    frases.push(`El mes que viene la hucha se llena otra vez. Faltan ${diasHastaFinDeMes()} días.`);
  }
  // La comida tiene su propia hucha: comprar algo de "tus cosas" no la toca. Se dice para que
  // no piense que se queda sin comer (y para no decir lo contrario, que sería falso).
  let fraseComida: string | null = null;
  if (h.id !== "comida" && p.huchas.some((x) => x.id === "comida")) {
    fraseComida = "El dinero de la comida está aparte.";
    frases.push(fraseComida);
  }
  // Si no llega, no se puede (limites no lo dejará apuntar): no se dice "Tú decides".
  frases.push(alcanza ? "Tú decides." : "Con este dinero no se puede: tu hucha se quedaría en negativo.");
  return {
    hucha: h.id,
    hucha_nombre: h.nombre,
    quedan_antes: quedanAntes,
    pensado_antes: pensado,
    importe,
    quedan_despues: quedanDespues,
    alcanza,
    frase_comida: fraseComida,
    texto_lectura_facil: frases.join(" "),
    pictograma: h.pictograma,
  } as Record<string, any>;
}

export function progresoMeta(meta: Meta) {
  const falta = r2(Math.max(meta.importe - meta.ahorrado, 0));
  const meses = falta === 0 ? 0 : Math.ceil(falta / meta.aporte_mensual);
  const frases = [`${meta.nombre}: tienes ${euros(meta.ahorrado)}.`];
  if (falta === 0) frases.push("Ya tienes todo el dinero.");
  else frases.push(`Te faltan ${euros(falta)}.`,
                   `Si guardas ${euros(meta.aporte_mensual)} cada mes, lo consigues en ${meses === 1 ? "1 mes" : `${meses} meses`}.`);
  return { ...meta, falta, meses_restantes: meses, texto_lectura_facil: frases.join(" ") };
}

/**
 * Pasa dinero de "Para tus cosas" a una hucha de ahorro (viaje, móvil...).
 * - No se puede meter más de lo que te queda este mes para tus cosas.
 * - No se puede meter más de lo que le falta a la hucha.
 * El dinero baja de "Para tus cosas" y sube en la hucha. No es un gasto: sigue siendo tuyo.
 */
export function meterEnMeta(p: Persona, metaId: string, importe: number) {
  const meta = (p.metas ?? []).find((m) => m.id === metaId);
  if (!meta) throw new ErrorApi(404, "No existe esa hucha");
  importe = r2(importe);
  if (importe <= 0) throw new ErrorApi(400, "Escribe cuánto dinero quieres meter.");
  const tusCosas = buscarHucha(p, "mis_cosas");
  const tienes = Math.max(tusCosas.quedan, 0);
  const falta = r2(Math.max(meta.importe - meta.ahorrado, 0));
  if (falta === 0) throw new ErrorApi(400, "Esta hucha ya está llena.");
  if (importe > tienes) throw new ErrorApi(400, `Este mes te quedan ${euros(tienes)}. No puedes meter ${euros(importe)}.`);
  if (importe > falta) throw new ErrorApi(400, `A esta hucha solo le faltan ${euros(falta)}.`);
  meta.ahorrado = r2(meta.ahorrado + importe);
  p.movimientos.push({
    fecha: hoy().iso, concepto: `A la hucha ${meta.nombre}`, importe, tipo: "gasto", hucha: "mis_cosas",
    destinatario: "Hucha", registrado_por: "persona",
    meta: meta.id, // traspaso a una hucha de ahorro: baja de tus cosas, pero no es un gasto
  });
  const quedan = r2(tienes - importe);
  const frases = [`Has metido ${euros(importe)} en la hucha ${meta.nombre}.`, `En la hucha tienes ${euros(meta.ahorrado)}.`,
                  `Este mes te quedan ${euros(quedan)} para ${nombreEnFrase(tusCosas)}.`];
  return { meta: progresoMeta(meta), quedan, texto_lectura_facil: frases.join(" ") };
}
