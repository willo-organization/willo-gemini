/**
 * Informe anual de rendición de cuentas para el juzgado, en PDF.
 *
 * Es un borrador que prepara la persona de apoyo (N3 o N4). Cada resolución
 * judicial puede pedir cosas distintas: revisad la plantilla con P6.
 *
 * El PDF se dibuja con pdf-lib (JavaScript puro): funciona dentro de un Worker de Cloudflare.
 */

import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import { euros } from "./easyread";
import { hoy } from "./fecha";
import { r2 } from "./texto";
import type { Aviso, Miembro, Persona } from "./tipos";

export function resumen(p: Persona, anio: number) {
  const a = String(anio);
  const movs = p.movimientos.filter((m) => m.fecha.startsWith(a));
  const ingresos: Record<string, number> = {};
  const gastos: Record<string, number> = {};
  const nombres = Object.fromEntries(p.huchas.map((h) => [h.id, h.nombre]));
  let ahorro = 0;
  for (const m of movs) {
    if (m.tipo === "ingreso") ingresos[m.concepto] = (ingresos[m.concepto] ?? 0) + m.importe;
    else if (m.hucha === "ahorro" || m.meta) ahorro += m.importe; // Traspaso a la cuenta de ahorro: no es un gasto.
    else {
      const k = (m.hucha && nombres[m.hucha]) || m.hucha || "Otros";
      gastos[k] = (gastos[k] ?? 0) + m.importe;
    }
  }
  const redondear = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v)]));
  const totalIng = r2(Object.values(ingresos).reduce((s, v) => s + v, 0));
  const totalGas = r2(Object.values(gastos).reduce((s, v) => s + v, 0));
  const inicial = p.saldo_inicial_anio ?? 0;
  return {
    anio,
    saldo_inicial: inicial,
    ingresos: redondear(ingresos),
    gastos_por_hucha: redondear(gastos),
    total_ingresos: totalIng,
    total_gastos: totalGas,
    traspasado_a_ahorro: r2(ahorro),
    saldo_final: r2(inicial + totalIng - totalGas),
    decisiones: p.decisiones.filter((d) => String(d.fecha).startsWith(a)),
    avisos_estafa: p.avisos.filter((x) => x.tipo === "posible_estafa" && x.fecha.startsWith(a)).length,
    registrados_por_apoyo: movs.filter((m) => m.registrado_por !== "banco" && m.registrado_por !== "persona"),
    hasta: hoy().iso,
  };
}

/** Lo que hizo la persona, dicho tal cual. Sin juzgar si envió el dinero. */
export function queDecidio(a: Aviso): string {
  const pidio = a.estado === "javi_pide_hablar";
  const conQuien = (a.para_nombres?.length ? a.para_nombres : [a.para_nombre ?? "su apoyo"]).join(" y ");
  if (a.resultado == null) return pidio ? `Pidió hablar con ${conQuien}. Sin decisión registrada.` : "Sin decisión registrada.";
  if (a.resultado.enviado) return pidio ? `Habló con ${conQuien} y envió el dinero.` : "Envió el dinero.";
  return pidio ? `Avisó a ${conQuien}. Dinero no enviado.` : "Dinero no enviado.";
}

export const avisosEstafa = (p: Persona, anio: number) =>
  p.avisos.filter((a) => a.tipo === "posible_estafa" && a.fecha.startsWith(String(anio)));

// ---------- Dibujo del PDF ----------

const CM = 28.3465;
const A4 = { ancho: 595.28, alto: 841.89 };
const MARGEN = 2 * CM;
const GRIS = rgb(0.5, 0.5, 0.5);
const CABECERA = rgb(0xe8 / 255, 0xee / 255, 0xf7 / 255);

interface Fuentes { normal: PDFFont; negrita: PDFFont; cursiva: PDFFont }

class Lienzo {
  pagina!: PDFPage;
  y = 0;
  constructor(private doc: PDFDocument, public f: Fuentes) {
    this.nuevaPagina();
  }
  get ancho() { return A4.ancho - 2 * MARGEN; }
  nuevaPagina() {
    this.pagina = this.doc.addPage([A4.ancho, A4.alto]);
    this.y = A4.alto - MARGEN;
  }
  /** Asegura sitio; si no cabe, página nueva. */
  sitio(alto: number) {
    if (this.y - alto < MARGEN) this.nuevaPagina();
  }
  espacio(alto: number) { this.y -= alto; }

  /** Párrafo con saltos de línea automáticos. Cada trozo puede ir en negrita. */
  parrafo(trozos: (string | [string, "negrita"])[], tam = 10, fuente: PDFFont = this.f.normal, centrado = false) {
    const lineas = partirTrozos(trozos.map((t) => (typeof t === "string" ? { t: limpio(t, fuente), f: fuente } : { t: limpio(t[0], this.f.negrita), f: this.f.negrita })), tam, this.ancho);
    const alto = tam * 1.25;
    for (const linea of lineas) {
      this.sitio(alto);
      const anchoLinea = linea.reduce((s, x) => s + x.f.widthOfTextAtSize(x.t, tam), 0);
      let x = MARGEN + (centrado ? (this.ancho - anchoLinea) / 2 : 0);
      this.y -= tam;
      for (const p of linea) {
        this.pagina.drawText(p.t, { x, y: this.y, size: tam, font: p.f });
        x += p.f.widthOfTextAtSize(p.t, tam);
      }
      this.y -= alto - tam;
    }
  }

  titulo(t: string) { this.espacio(6); this.parrafo([t], 18, this.f.negrita, true); this.espacio(8); }
  seccion(t: string) { this.espacio(10); this.sitio(30); this.parrafo([t], 14, this.f.negrita); this.espacio(4); }

  /** Tabla con bordes grises. Las celdas largas se parten en varias líneas. */
  tabla(filas: string[][], opciones: { cabecera?: boolean; anchos?: number[]; derecha?: number[]; tam?: number } = {}) {
    const tam = opciones.tam ?? 10;
    const pad = 4;
    const nCols = filas[0].length;
    const anchos = opciones.anchos?.map((w) => w * CM) ?? anchosAutomaticos(filas, this.f, tam, this.ancho, pad);
    const derecha = new Set(opciones.derecha ?? [nCols - 1]);
    const dibujarFila = (fila: string[], esCabecera: boolean) => {
      const fuente = esCabecera ? this.f.negrita : this.f.normal;
      const celdas = fila.map((c, i) => partir(limpio(c, fuente).replace(/\n/g, " "), fuente, tam, anchos[i] - 2 * pad));
      const alto = Math.max(...celdas.map((l) => l.length)) * tam * 1.2 + 2 * pad;
      if (this.y - alto < MARGEN) {
        this.nuevaPagina();
        if (opciones.cabecera && !esCabecera) dibujarFila(filas[0], true); // repite la cabecera
      }
      let x = MARGEN;
      celdas.forEach((lineas, i) => {
        this.pagina.drawRectangle({ x, y: this.y - alto, width: anchos[i], height: alto, borderColor: GRIS, borderWidth: 0.5,
                                    color: esCabecera ? CABECERA : undefined });
        lineas.forEach((l, j) => {
          const w = fuente.widthOfTextAtSize(l, tam);
          const tx = derecha.has(i) && !esCabecera ? x + anchos[i] - pad - w : x + pad;
          this.pagina.drawText(l, { x: tx, y: this.y - pad - tam * (j + 1) * 1.2 + tam * 0.2, size: tam, font: fuente });
        });
        x += anchos[i];
      });
      this.y -= alto;
    };
    filas.forEach((f, i) => dibujarFila(f, !!opciones.cabecera && i === 0));
    this.espacio(6);
  }
}

/** Quita los caracteres que la fuente estándar no sabe escribir (emojis...), en vez de romper el PDF. */
function limpio(t: string, f: PDFFont): string {
  let s = "";
  for (const c of t.replace(/\r/g, "")) {
    if (c === "\n") { s += c; continue; } // los saltos de línea los usa el párrafo
    try { f.encodeText(c); s += c; } catch { /* fuera de WinAnsi */ }
  }
  return s;
}

function partir(texto: string, f: PDFFont, tam: number, ancho: number): string[] {
  const lineas: string[] = [];
  let actual = "";
  for (const palabra of texto.split(" ")) {
    const prueba = actual ? `${actual} ${palabra}` : palabra;
    if (f.widthOfTextAtSize(prueba, tam) <= ancho || !actual) actual = prueba;
    else { lineas.push(actual); actual = palabra; }
  }
  lineas.push(actual);
  return lineas;
}

function partirTrozos(trozos: { t: string; f: PDFFont }[], tam: number, ancho: number) {
  const lineas: { t: string; f: PDFFont }[][] = [[]];
  let usado = 0;
  for (const { t, f } of trozos) {
    for (const [i, parte] of t.split("\n").entries()) {
      if (i > 0) { lineas.push([]); usado = 0; }
      for (const palabra of parte.split(/(?<= )/)) {
        const w = f.widthOfTextAtSize(palabra, tam);
        if (usado + w > ancho && usado > 0) { lineas.push([]); usado = 0; }
        lineas[lineas.length - 1].push({ t: palabra, f });
        usado += w;
      }
    }
  }
  return lineas;
}

function anchosAutomaticos(filas: string[][], f: Fuentes, tam: number, maximo: number, pad: number): number[] {
  const n = filas[0].length;
  const natural = Array.from({ length: n }, (_, i) => Math.max(...filas.map((fila) => f.negrita.widthOfTextAtSize(limpio(fila[i], f.negrita), tam))) + 2 * pad);
  const total = natural.reduce((s, w) => s + w, 0);
  return total <= maximo ? natural : natural.map((w) => (w / total) * maximo);
}

export async function generarPdf(p: Persona, preparadoPor: Miembro, anio: number): Promise<Uint8Array> {
  const r = resumen(p, anio);
  const doc = await PDFDocument.create();
  doc.setTitle(`Rendición de cuentas ${anio} - ${p.nombre}`);
  doc.setProducer("Willo");
  const c = new Lienzo(doc, {
    normal: await doc.embedFont(StandardFonts.Helvetica),
    negrita: await doc.embedFont(StandardFonts.HelveticaBold),
    cursiva: await doc.embedFont(StandardFonts.HelveticaOblique),
  });

  c.titulo(`Rendición de cuentas del ejercicio ${anio}`);
  c.parrafo(["Persona: ", [p.nombre, "negrita"], "\nPreparado por: ", [preparadoPor.nombre, "negrita"], ` (${preparadoPor.relacion})`,
             `\nMedida de apoyo: ${preparadoPor.documento ?? "Guarda de hecho"}`, `\nPeriodo: 1 de enero de ${anio} a ${r.hasta}`]);
  c.espacio(14);

  c.seccion("1. Resumen");
  c.tabla([
    ["Saldo al inicio del periodo", euros(r.saldo_inicial)],
    ["Total de ingresos", euros(r.total_ingresos)],
    ["Total de gastos", euros(r.total_gastos)],
    ["De ese saldo, guardado en la cuenta de ahorro", euros(r.traspasado_a_ahorro)],
    ["Saldo al final del periodo (cuentas + ahorro)", euros(r.saldo_final)],
  ]);

  c.seccion("2. Ingresos");
  c.tabla([["Concepto", "Importe"], ...Object.entries(r.ingresos).map(([k, v]) => [k, euros(v)])], { cabecera: true });

  c.seccion("3. Gastos por categoría");
  c.tabla([["Categoría", "Importe"], ...Object.entries(r.gastos_por_hucha).map(([k, v]) => [k, euros(v)])], { cabecera: true });

  c.seccion("4. Decisiones tomadas por la persona");
  c.parrafo(["Registro de las decisiones que la persona tomó con ayuda del asistente, como constancia de su voluntad y preferencias (Ley 8/2021)."]);
  c.espacio(4);
  if (r.decisiones.length) {
    c.tabla([["Fecha", "Qué", "Importe", "Decisión", "Pidió apoyo"],
             ...r.decisiones.map((d) => [String(d.fecha).slice(0, 10), String(d.concepto), euros(d.importe), String(d.decision), d.pidio_apoyo ? "Sí" : "No"])],
            { cabecera: true, derecha: [2] });
  } else c.parrafo(["Sin decisiones registradas en el periodo."], 10, c.f.cursiva);

  c.seccion("5. Avisos de posible estafa");
  c.parrafo(["Veces en que Willo hizo una pausa para pensar antes de enviar dinero. Willo nunca bloquea un pago: la decisión fue siempre de la persona y se recoge tal cual."]);
  c.espacio(4);
  const avisos = avisosEstafa(p, anio);
  if (avisos.length) {
    c.tabla([["Fecha", "A quién", "Importe", "Lo que Willo le explicó", "Qué decidió"],
             ...avisos.map((a) => [a.fecha.slice(0, 10), String(a.destinatario ?? "—"), a.importe != null ? euros(Number(a.importe)) : "—",
                                   ((a.senales as string[] | undefined) ?? []).map((s) => "• " + s).join(" ") || "—", queDecidio(a)])],
            { cabecera: true, anchos: [2.1, 2.4, 1.9, 6.4, 4.2], derecha: [2], tam: 9 });
  } else c.parrafo(["Sin avisos de posible estafa en el periodo."], 10, c.f.cursiva);

  if (r.registrados_por_apoyo.length) {
    c.seccion("6. Gastos registrados por la persona de apoyo");
    c.tabla([["Fecha", "Concepto", "Importe", "Registrado por"],
             ...r.registrados_por_apoyo.map((m) => [m.fecha, m.concepto, euros(m.importe), m.registrado_por])], { cabecera: true, derecha: [2] });
  }

  c.espacio(20);
  c.parrafo(["Borrador generado por Willo. Revíselo y adáptelo a lo que pida la resolución judicial antes de presentarlo. Demo con datos inventados."], 10, c.f.cursiva);
  return doc.save();
}
