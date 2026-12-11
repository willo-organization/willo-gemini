/**
 * Estado de las personas de un banco, construido a partir de un archivo de datos (data/seed.json en la demo).
 *
 * Genera el historial del año (enero hasta el mes actual) a partir de los ingresos y gastos
 * recurrentes, para que el informe anual tenga datos. Todo es inventado: no hay conexión con ningún banco.
 *
 * El estado es un objeto JSON normal: el Durable Object del banco lo guarda tal cual después de cada cambio.
 */

import { dia, hoy } from "./fecha";
import type { Movimiento, Persona } from "./tipos";

export interface Semilla {
  personas: Partial<Persona>[];
  [extra: string]: unknown;
}

const copia = <T>(x: T): T => structuredClone(x);

function historial(p: Partial<Persona>): Movimiento[] {
  const h = hoy();
  const movs: Movimiento[] = [];
  for (let mes = 1; mes <= h.mes; mes++) {
    const ultimoDia = mes === h.mes ? h.dia : 28;
    for (const ing of p.ingresos_mensuales ?? []) {
      if (ing.dia <= ultimoDia)
        movs.push({ fecha: dia(h.anio, mes, ing.dia).iso, concepto: ing.concepto, importe: ing.importe, tipo: "ingreso",
                    hucha: null, destinatario: null, registrado_por: "banco" });
    }
    for (const g of p.gastos_recurrentes ?? []) {
      if (g.dia <= ultimoDia)
        movs.push({ fecha: dia(h.anio, mes, g.dia).iso, concepto: g.concepto, importe: g.importe, tipo: "gasto",
                    hucha: g.hucha, destinatario: g.destinatario ?? null, registrado_por: "banco" });
    }
  }
  for (const m of p.movimientos_mes_actual ?? []) {
    if (m.fecha_dia <= h.dia)
      movs.push({ fecha: dia(h.anio, h.mes, m.fecha_dia).iso, concepto: m.concepto, importe: m.importe, tipo: "gasto",
                  hucha: m.hucha, destinatario: m.destinatario ?? null, registrado_por: "banco" });
  }
  // sort estable, como sorted() de Python
  return movs.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));
}

export class Estado {
  personas: Record<string, Persona> = {};

  constructor(private semilla: Semilla, guardado?: Record<string, Persona>) {
    if (guardado) this.personas = guardado;
    else this.reset();
  }

  reset(): void {
    this.personas = {};
    for (const base of this.semilla.personas) {
      const p = copia(base) as Persona;
      p.movimientos = historial(base);
      p.decisiones = [];
      p.avisos = [];
      p.compras_pendientes = [];
      this.personas[p.id] = p;
    }
  }

  /** Demo: el círculo de apoyo vuelve a ser el de los datos iniciales. Lo demás (dinero, avisos) no cambia. */
  reiniciarCirculo(personaId: string): void {
    const inicial = this.semilla.personas.find((p) => p.id === personaId);
    if (inicial && this.personas[personaId]) this.personas[personaId].circulo_apoyo = copia(inicial.circulo_apoyo ?? []);
  }

  persona(id: string): Persona | undefined {
    return Object.prototype.hasOwnProperty.call(this.personas, id) ? this.personas[id] : undefined;
  }
}
