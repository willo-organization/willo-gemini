/**
 * Bancos que usan Willo. Willo es de marca blanca: cada banco tiene su asistente (nombre y voz),
 * sus datos y su forma de entrar en la API. Para añadir un banco, añadid una entrada aquí
 * (y su clave en el secreto WILLO_CLAVES_BANCOS, ver README).
 *
 * Cada banco vive en su propio Durable Object: sus datos nunca se mezclan con los de otro banco.
 */

import semillaDemo from "../../data/seed.json";
import type { Semilla } from "../nucleo/estado";

export interface ConfigBanco {
  id: string;
  /** Nombre del banco, para los textos. */
  nombre: string;
  /** Cómo se llama el asistente de voz en este banco. */
  asistente: string;
  /** Voces de cada motor de voz (ver README). La persona elige mujer u hombre en ajustes. */
  voces: { gemini: { femenina: string; masculina: string }; elevenlabs: { femenina: string; masculina: string } };
  /**
   * Motores de voz en orden de preferencia. Si el primero se queda sin cuota o falla, se usa el siguiente.
   * Se puede cambiar sin tocar el código con la variable VOZ_MOTORES (por ejemplo "elevenlabs,gemini").
   */
  motoresVoz: ("gemini" | "elevenlabs")[];
  /** Cómo habla: se le pasa al modelo de voz como estilo. */
  estiloVoz: string;
  /**
   * Frases cortas que dice el asistente nada más terminar de hablar la persona, mientras piensa la respuesta
   * (así no hay un silencio). Se generan una vez con su voz y se guardan.
   */
  muletillas: string[];
  /** Datos con los que arranca (en un banco real, vienen de su sistema). */
  semilla: Semilla;
  /** Demo abierta: no pide clave. Un banco real siempre pide clave o token. */
  publico: boolean;
  /** Webs del banco que pueden llamar a la API desde el navegador (CORS). "*" = cualquiera. */
  origenes: string[];
}

export const BANCOS: Record<string, ConfigBanco> = {
  demo: {
    id: "demo",
    nombre: "Banco de demostración",
    asistente: "Noa",
    voces: {
      // Gemini: Sulafat (cálida) y Achird (cercana). Las dos hablan español.
      gemini: { femenina: "Sulafat", masculina: "Achird" },
      // ElevenLabs: las de la demo de siempre (se pueden cambiar con ELEVENLABS_VOICE_ID y ELEVENLABS_VOICE_ID_MASCULINA).
      elevenlabs: { femenina: "dNjJKg63Fr5AXwIdkATa", masculina: "pNInz6obpgDQGcFmaJgB" },
    },
    motoresVoz: ["gemini", "elevenlabs"],
    estiloVoz: "Voz cálida, clara y tranquila, en español de España. Habla con calma y respeto, sin prisa.",
    muletillas: ["Un momento.", "Vale, lo miro.", "A ver.", "Déjame ver."],
    semilla: semillaDemo as unknown as Semilla,
    publico: true,
    origenes: ["*"],
  },
};

export const banco = (id: string): ConfigBanco | undefined => (Object.prototype.hasOwnProperty.call(BANCOS, id) ? BANCOS[id] : undefined);
