/** La voz de Noa: qué voz de Gemini y con qué estilo, según el banco y lo que eligió la persona. */

import type { ConfigBanco } from "../bancos/config";

export type TipoVoz = "femenina" | "masculina";

export interface PreferenciasVoz {
  voz?: TipoVoz;
  /** 0,7 (más despacio) a 1,2 (más rápido). 1 = normal. */
  velocidad?: number;
  /** "wav" para apps y navegador; "mulaw" (8 kHz) para llamadas de teléfono. */
  formato?: "wav" | "mulaw";
}

export function vozDe(banco: ConfigBanco, p: PreferenciasVoz = {}): string {
  return banco.voces[p.voz === "masculina" ? "masculina" : "femenina"];
}

/** Gemini TTS no tiene un número de velocidad: se le dice con palabras cómo hablar. */
export function estiloDe(banco: ConfigBanco, p: PreferenciasVoz = {}): string {
  const v = p.velocidad ?? 1;
  const ritmo = v <= 0.9 ? "Habla despacio, con pausas entre frases." : v >= 1.1 ? "Habla a un ritmo algo más ágil, sin correr." : "Ritmo pausado.";
  return `${banco.estiloVoz} ${ritmo}`;
}
