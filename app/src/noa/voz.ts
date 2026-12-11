/**
 * La voz de Noa. Puede salir de Gemini TTS o de ElevenLabs: cada banco elige el orden de los "motores de voz".
 * Si el primero se queda sin cuota o falla, se usa el siguiente, y el agotado descansa 10 minutos
 * (no se gastan peticiones en balde). Solo si ninguno puede, la frase va sin voz (la del dispositivo).
 */

import type { ConfigBanco } from "../bancos/config";
import type { ElevenLabs } from "./elevenlabs";
import { ErrorGemini, type Gemini, pcmAWav } from "./gemini";

export type TipoVoz = "femenina" | "masculina";

export interface PreferenciasVoz {
  voz?: TipoVoz;
  /** 0,7 (más despacio) a 1,2 (más rápido). 1 = normal. */
  velocidad?: number;
  /** "wav" para apps y navegador; "mulaw" (8 kHz) para llamadas de teléfono. */
  formato?: "wav" | "mulaw";
}

export type NombreMotor = "gemini" | "elevenlabs";

export interface MotorVoz {
  nombre: NombreMotor;
  /** Identifica el motor, su modelo y su voz: va en la clave de la caché (cada voz se guarda aparte). */
  id(pref: PreferenciasVoz): string;
  disponible: boolean;
  hablar(texto: string, pref: PreferenciasVoz): Promise<{ audio: Uint8Array; mime: string }>;
  hablarEnDirecto(texto: string, pref: PreferenciasVoz, cancelar?: AbortSignal): AsyncGenerator<{ pcm: Uint8Array; frecuencia: number }>;
}

const tipo = (p: PreferenciasVoz): TipoVoz => (p.voz === "masculina" ? "masculina" : "femenina");

/** Gemini TTS no tiene un número de velocidad: se le dice con palabras cómo hablar. */
export function estiloDe(banco: ConfigBanco, p: PreferenciasVoz = {}): string {
  const v = p.velocidad ?? 1;
  const ritmo = v <= 0.9 ? "Habla despacio, con pausas entre frases." : v >= 1.1 ? "Habla a un ritmo algo más ágil, sin correr." : "Ritmo pausado.";
  return `${banco.estiloVoz} ${ritmo}`;
}

export function motorGemini(gemini: Gemini, banco: ConfigBanco): MotorVoz {
  const voz = (p: PreferenciasVoz) => banco.voces.gemini[tipo(p)];
  return {
    nombre: "gemini",
    disponible: gemini.disponible,
    id: (p) => `gemini|${gemini.modeloVoz}|${voz(p)}|${estiloDe(banco, p)}`,
    hablar: (t, p) => gemini.hablar(t, voz(p), estiloDe(banco, p), p.formato ?? "wav"),
    hablarEnDirecto: (t, p, c) => gemini.hablarEnDirecto(t, voz(p), estiloDe(banco, p), c),
  };
}

export function motorElevenLabs(eleven: ElevenLabs, banco: ConfigBanco): MotorVoz {
  const voz = (p: PreferenciasVoz) => banco.voces.elevenlabs[tipo(p)];
  return {
    nombre: "elevenlabs",
    disponible: eleven.disponible,
    id: (p) => `elevenlabs|${eleven.modelo}|${voz(p)}|${p.velocidad ?? 1}`,
    hablar: async (t, p) => {
      if (p.formato === "mulaw") return { audio: await eleven.hablar(t, voz(p), p.velocidad ?? 1, "mulaw"), mime: "audio/basic" };
      return { audio: pcmAWav(await eleven.hablar(t, voz(p), p.velocidad ?? 1), 24000), mime: "audio/wav" };
    },
    hablarEnDirecto: (t, p, c) => eleven.hablarEnDirecto(t, voz(p), p.velocidad ?? 1, c),
  };
}

/** Un motor sin cuota no se vuelve a probar en este tiempo. */
const DESCANSO_MS = 10 * 60_000;
const agotados = new Map<string, number>();
/** Para los tests. */
export const olvidarAgotados = () => agotados.clear();

const esSinCuota = (e: unknown) => e instanceof ErrorGemini && e.status === 429;

/** Los motores de voz de un banco, en orden. */
export class Voces {
  constructor(private motores: MotorVoz[]) {}

  get disponible(): boolean {
    return this.motores.some((m) => m.disponible);
  }

  /** Los motores configurados (con clave), en orden. */
  get nombres(): NombreMotor[] {
    return this.motores.filter((m) => m.disponible).map((m) => m.nombre);
  }

  /** Los que se pueden probar ahora, en orden: con clave y sin estar descansando por falta de cuota. */
  candidatos(): MotorVoz[] {
    const ahora = Date.now();
    return this.motores.filter((m) => m.disponible && (agotados.get(m.nombre) ?? 0) <= ahora);
  }

  private agotar(m: MotorVoz, e: unknown) {
    agotados.set(m.nombre, Date.now() + DESCANSO_MS);
    console.error(`Voz de ${m.nombre} sin cuota; se prueba el siguiente motor. ${(e as Error).message}`);
  }

  /** La voz entera, del primer motor que pueda. Devuelve también qué motor ha hablado (para la caché). */
  async hablar(texto: string, pref: PreferenciasVoz): Promise<{ audio: Uint8Array; mime: string; motor: MotorVoz }> {
    let ultimo: unknown = new ErrorGemini(429, "Ningún motor de voz tiene cuota");
    for (const m of this.candidatos()) {
      try {
        return { ...(await m.hablar(texto, pref)), motor: m };
      } catch (e) {
        ultimo = e;
        if (esSinCuota(e)) this.agotar(m, e);
        else console.error(`Voz de ${m.nombre} falló: ${(e as Error).message}`);
      }
    }
    throw ultimo;
  }

  /**
   * La voz en streaming, del primer motor que empiece a dar audio. Si uno falla antes del primer trozo,
   * se pasa al siguiente; si falla a mitad, se para ahí (lo que ya ha sonado no se repite).
   */
  async *hablarEnDirecto(texto: string, pref: PreferenciasVoz, cancelar?: AbortSignal, alElegir?: (m: MotorVoz) => void):
      AsyncGenerator<{ pcm: Uint8Array; frecuencia: number }> {
    let ultimo: unknown = new ErrorGemini(429, "Ningún motor de voz tiene cuota");
    for (const m of this.candidatos()) {
      let empezado = false;
      try {
        for await (const trozo of m.hablarEnDirecto(texto, pref, cancelar)) {
          if (!empezado) { empezado = true; alElegir?.(m); }
          yield trozo;
        }
        if (empezado) return;
        ultimo = new ErrorGemini(502, `${m.nombre} no ha devuelto audio`);
      } catch (e) {
        if (empezado || cancelar?.aborted) throw e;
        ultimo = e;
        if (esSinCuota(e)) this.agotar(m, e);
        else console.error(`Voz en directo de ${m.nombre} falló: ${(e as Error).message}`);
      }
    }
    throw ultimo;
  }
}
