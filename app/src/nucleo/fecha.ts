/** Fecha de "hoy". Se puede fijar (WILLO_HOY=AAAA-MM-DD) para que la demo y los tests sean siempre iguales. */

let fijada: string | undefined;

export function fijarHoy(iso?: string | null): void {
  fijada = iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : undefined;
}

export interface Dia {
  anio: number;
  mes: number; // 1-12
  dia: number;
  iso: string; // AAAA-MM-DD
}

const dos = (n: number) => String(n).padStart(2, "0");

export function dia(anio: number, mes: number, d: number): Dia {
  return { anio, mes, dia: d, iso: `${anio}-${dos(mes)}-${dos(d)}` };
}

export function desdeIso(iso: string): Dia {
  const [a, m, d] = iso.slice(0, 10).split("-").map(Number);
  return dia(a, m, d);
}

export function hoy(): Dia {
  if (fijada) return desdeIso(fijada);
  const n = new Date();
  return dia(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate());
}

export function diasDelMes(anio: number, mes: number): number {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

export function sumarDias(d: Dia, n: number): Dia {
  const t = new Date(Date.UTC(d.anio, d.mes - 1, d.dia + n));
  return dia(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function diasEntre(desde: Dia, hasta: Dia): number {
  return Math.round((Date.UTC(hasta.anio, hasta.mes - 1, hasta.dia) - Date.UTC(desde.anio, desde.mes - 1, desde.dia)) / 86_400_000);
}

/** Fecha y hora (AAAA-MM-DDTHH:MM:SS). El día sale de hoy(); la hora, del reloj. */
export function ahora(): string {
  const n = new Date();
  return `${hoy().iso}T${dos(n.getUTCHours())}:${dos(n.getUTCMinutes())}:${dos(n.getUTCSeconds())}`;
}

export function esFechaValida(iso: unknown): iso is string {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = desdeIso(iso);
  return d.mes >= 1 && d.mes <= 12 && d.dia >= 1 && d.dia <= diasDelMes(d.anio, d.mes);
}
