/**
 * Círculo de apoyo (sustituye al "control parental").
 *
 * Niveles, de menos a más. Cada nivel incluye lo de los anteriores:
 *   N0  Por defecto: solo la persona usa la app y decide.
 *   N1  Compartir: la persona de apoyo ve lo que ella elige. Se puede retirar.
 *   N2  Apoyo: avisos de posible estafa (con consentimiento previo) y
 *       "pausa para pensar" que activa la propia persona. Nunca bloqueo.
 *   N3  Guardador de hecho: registra gastos y prepara la rendición de cuentas.
 *   N4  Poder preventivo o curatela: solo lo que diga el documento, nada más.
 *
 * Los niveles N0 a N2 los da la persona (otorgado_por = "persona") y los puede
 * quitar. N3 y N4 vienen de la ley o de un documento.
 */

import { ErrorApi, type Miembro, type Persona } from "./tipos";

export const NIVELES: Record<number, string> = {
  0: "Por defecto",
  1: "Compartir",
  2: "Apoyo",
  3: "Guardador de hecho",
  4: "Poder preventivo o curatela",
};

/** Permiso -> nivel mínimo */
const PERMISOS: Record<string, number> = {
  ver_decisiones: 1,
  recibir_avisos_estafa: 2,
  registrar_gastos: 3,
  preparar_rendicion_cuentas: 3,
};

export type Permiso = keyof typeof PERMISOS | string;

export function puede(m: Miembro, permiso: Permiso): boolean {
  const nivel = m.nivel;
  if (nivel === 4) {
    // N4: lo que diga el documento, nada más. Ver decisiones va incluido en ver movimientos.
    const alcance = new Set(m.alcance_documento ?? []);
    if (permiso === "ver_decisiones") return alcance.has("ver_movimientos");
    if (permiso === "recibir_avisos_estafa") return !!m.consiente_avisos_estafa;
    return alcance.has(permiso);
  }
  if (permiso === "recibir_avisos_estafa") return nivel >= 2 && !!m.consiente_avisos_estafa;
  return nivel >= (PERMISOS[permiso] ?? 99);
}

export const miembro = (p: Persona, id: string): Miembro | undefined => p.circulo_apoyo.find((m) => m.id === id);

export const conPermiso = (p: Persona, permiso: Permiso): Miembro[] => p.circulo_apoyo.filter((m) => puede(m, permiso));

export function describir(p: Persona) {
  return p.circulo_apoyo.map((m) => ({
    ...m,
    nivel_nombre: NIVELES[m.nivel],
    puede_retirarlo_la_persona: m.otorgado_por === "persona",
    permisos: Object.keys(PERMISOS).filter((x) => puede(m, x)),
  }));
}

/** La persona cambia (o retira, nivel 0) el apoyo que ella dio. Solo N0 a N2. */
export function cambiarNivel(p: Persona, miembroId: string, nivel: number): Miembro {
  const m = miembro(p, miembroId);
  if (!m) throw new ErrorApi(404, "No está en el círculo");
  if (m.otorgado_por !== "persona") throw new ErrorApi(403, "Este apoyo viene de un documento legal. No se cambia desde la app.");
  if (!(nivel >= 0 && nivel <= 2)) throw new ErrorApi(403, "La persona puede dar los niveles 0, 1 o 2.");
  m.nivel = nivel;
  return m;
}

// Personas de confianza: las que reciben los avisos (posibles estafas, pagos que no se pueden,
// más de 1.000 € en un día). Son las que tienen el permiso "recibir_avisos_estafa". Puede haber varias.

function marcar(m: Miembro, elegida: boolean): void {
  if (elegida) {
    m.nivel = Math.max(m.nivel, 2); // Apoyo como mínimo
    m.consiente_avisos_estafa = true;
  } else {
    m.consiente_avisos_estafa = false;
    if (m.otorgado_por === "persona" && m.nivel <= 2) m.nivel = 0; // la dio la persona: la quita. N3-N4 no se tocan
  }
}

const unirEspacios = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
const conMayuscula = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Añade a alguien (nuevo o de su círculo) a sus personas de confianza. Las demás siguen igual. */
export function anadirConfianza(p: Persona, nombre: string, telefono?: string | null, relacion?: string | null): Miembro {
  const circulo = p.circulo_apoyo;
  nombre = unirEspacios(nombre);
  let m = circulo.find((x) => x.nombre.toLowerCase() === nombre.toLowerCase());
  if (!m) {
    const base = [...nombre.toLowerCase()].map((c) => (/[\p{L}\p{N}]/u.test(c) ? c : "_")).join("").replace(/^_+|_+$/g, "") || "confianza";
    const ids = new Set(circulo.map((x) => x.id));
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}_${n}`;
    m = { id, nombre: conMayuscula(nombre), relacion: (relacion || "persona de confianza").trim(), nivel: 2,
          otorgado_por: "persona", consiente_avisos_estafa: true };
    circulo.push(m);
  }
  if (telefono) m.telefono = telefono.trim();
  marcar(m, true);
  return m;
}

/** Cambia el nombre, el teléfono o la relación de alguien del círculo. No toca su nivel ni sus permisos. */
export function editarMiembro(p: Persona, miembroId: string, cambios: { nombre?: string | null; telefono?: string | null; relacion?: string | null }): Miembro {
  const m = miembro(p, miembroId);
  if (!m) throw new ErrorApi(404, "No está en tu círculo");
  if (cambios.nombre != null) {
    const nombre = unirEspacios(cambios.nombre);
    if (!nombre) throw new ErrorApi(422, "Escribe cómo se llama.");
    if (p.circulo_apoyo.some((x) => x.id !== miembroId && x.nombre.toLowerCase() === nombre.toLowerCase()))
      throw new ErrorApi(422, `Ya tienes a ${nombre} en tu círculo.`);
    m.nombre = conMayuscula(nombre);
  }
  if (cambios.relacion != null) m.relacion = cambios.relacion.trim() || "persona de confianza";
  if (cambios.telefono != null) {
    if (cambios.telefono.trim()) m.telefono = cambios.telefono.trim();
    else delete m.telefono;
  }
  return m;
}

/** Las personas de confianza son exactamente estas (ids de su círculo). Al menos una. */
export function fijarConfianza(p: Persona, ids: string[]): Miembro[] {
  const elegidas = new Set(ids);
  if (!elegidas.size) throw new ErrorApi(422, "Elige al menos a una persona.");
  const conocidos = new Set(p.circulo_apoyo.map((m) => m.id));
  const desconocidas = [...elegidas].filter((i) => !conocidos.has(i)).sort();
  if (desconocidas.length) throw new ErrorApi(404, `No están en tu círculo: ${desconocidas.join(", ")}`);
  for (const m of p.circulo_apoyo) marcar(m, elegidas.has(m.id));
  return p.circulo_apoyo.filter((m) => elegidas.has(m.id));
}
