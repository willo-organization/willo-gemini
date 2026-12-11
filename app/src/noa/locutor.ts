/**
 * El locutor pone voz a lo que dice Noa mientras el turno sigue en marcha, con el motor de voz que toque
 * (Gemini o ElevenLabs, ver voz.ts).
 *
 * - Cada respuesta del modelo se pide en streaming, de una vez, y se va mandando a la app según llega
 *   (PCM de 16 bits): empieza a sonar enseguida y conserva la entonación de un párrafo.
 *   Una sola petición por respuesta: las cuotas de voz van por peticiones por minuto y por día.
 * - Las respuestas salen siempre en orden, aunque una termine antes que otra.
 * - Lo que ya se ha dicho antes con la misma voz (saludos, frases fijas) sale de la caché, sin gastar nada.
 * - Si un motor se queda sin cuota, se usa el siguiente (voz.ts). Si el streaming falla, se pide la frase entera
 *   de una vez. Si ningún motor tiene cuota, va sin voz al momento (la app la lee con la voz del dispositivo).
 */

import { aBase64, ErrorGemini, pcmAWav } from "./gemini";
import type { MotorVoz, PreferenciasVoz, Voces } from "./voz";

export interface CacheVoz {
  leer(clave: string): Promise<Uint8Array | undefined>;
  guardar(clave: string, wav: Uint8Array): Promise<void>;
}

export type EventoAudio =
  | { tipo: "audio"; frase: number; formato: "pcm16"; frecuencia: number; base64: string }
  | { tipo: "audio"; frase: number; formato: "wav"; base64: string }
  | { tipo: "sin_voz"; frase: number; texto: string };

/** Lo que se cachea: respuestas cortas. Las largas casi nunca se repiten. */
const MAX_CACHE = 300;
/** Se juntan los trozos hasta ~0,25 s de audio antes de mandarlos: menos eventos, el mismo retraso. */
const BYTES_POR_ENVIO = 12_000;

/** Clave de la caché: el motor con su modelo y su voz (MotorVoz.id) y el texto. */
export async function claveVoz(idMotor: string, texto: string): Promise<string> {
  const datos = new TextEncoder().encode(`${idMotor}\u0000${texto}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", datos));
  return [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** El texto tal como se manda a la voz: una línea, sin espacios de más. */
export const limpiarParaVoz = (texto: string) => texto.replace(/\s+/g, " ").trim();

interface Pieza {
  texto: string;
  trozos: EventoAudio[];
  hecho: boolean;
  avisar?: () => void;
}

export class Locutor {
  private frase = 0;
  private cola: Promise<void> = Promise.resolve();

  constructor(
    private voces: Voces,
    private pref: PreferenciasVoz,
    private cache: CacheVoz | undefined,
    private enviar: (e: EventoAudio) => void,
    private cancelar?: AbortSignal,
  ) {}

  /** Empieza a generar la voz de este texto. Suena después de lo anterior. */
  decir(texto: string): void {
    const t = limpiarParaVoz(texto);
    if (!t) return;
    const pieza: Pieza = { texto: t, trozos: [], hecho: false };
    const n = this.frase++;
    this.producir(pieza, n); // empieza ya, en paralelo con lo anterior
    this.cola = this.cola.then(() => this.vaciar(pieza));
  }

  /** Espera a que se haya mandado toda la voz. */
  terminar(): Promise<void> {
    return this.cola;
  }

  private meter(p: Pieza, e: EventoAudio) {
    p.trozos.push(e);
    p.avisar?.();
  }

  private async vaciar(p: Pieza): Promise<void> {
    let i = 0;
    for (;;) {
      while (i < p.trozos.length) this.enviar(p.trozos[i++]);
      if (p.hecho || this.cancelar?.aborted) return;
      await new Promise<void>((r) => (p.avisar = r));
    }
  }

  /** ¿Ya se ha dicho esta frase con la voz de alguno de los motores que se pueden usar ahora? */
  private async deLaCache(texto: string): Promise<Uint8Array | undefined> {
    if (!this.cache || texto.length > MAX_CACHE) return undefined;
    for (const m of this.voces.candidatos()) {
      const wav = await this.cache.leer(await claveVoz(m.id(this.pref), texto)).catch(() => undefined);
      if (wav) return wav;
    }
    return undefined;
  }

  private async guardar(m: MotorVoz, texto: string, wav: Uint8Array) {
    if (this.cache && texto.length <= MAX_CACHE) await this.cache.guardar(await claveVoz(m.id(this.pref), texto), wav).catch(() => {});
  }

  private async producir(p: Pieza, frase: number): Promise<void> {
    const terminar = () => { p.hecho = true; p.avisar?.(); };
    try {
      const guardada = await this.deLaCache(p.texto);
      if (guardada) {
        this.meter(p, { tipo: "audio", frase, formato: "wav", base64: aBase64(guardada) });
        return terminar();
      }
      const todo: Uint8Array[] = [];
      let monton: Uint8Array[] = [];
      let bytes = 0;
      let frecuencia = 24000;
      let motor: MotorVoz | undefined;
      const soltar = () => {
        if (!bytes) return;
        const junto = unir(monton, bytes);
        this.meter(p, { tipo: "audio", frase, formato: "pcm16", frecuencia, base64: aBase64(junto) });
        monton = [];
        bytes = 0;
      };
      try {
        for await (const trozo of this.voces.hablarEnDirecto(p.texto, this.pref, this.cancelar, (m) => (motor = m))) {
          frecuencia = trozo.frecuencia;
          todo.push(trozo.pcm);
          monton.push(trozo.pcm);
          bytes += trozo.pcm.length;
          // El primer trozo sale ya (que empiece a sonar cuanto antes); los demás, juntos.
          if (todo.length === 1 || bytes >= BYTES_POR_ENVIO) soltar();
        }
        soltar();
        if (!todo.length) throw new ErrorGemini(502, "No ha llegado audio");
      } catch (e) {
        if (this.cancelar?.aborted) return terminar();
        if (todo.length) { soltar(); return terminar(); } // ha sonado una parte: mejor no repetirla
        if (e instanceof ErrorGemini && e.status === 429) throw e; // ningún motor de voz tiene cuota: sin voz ya
        // Sin streaming: la frase entera de una vez.
        const r = await this.voces.hablar(p.texto, this.pref);
        this.meter(p, { tipo: "audio", frase, formato: "wav", base64: aBase64(r.audio) });
        await this.guardar(r.motor, p.texto, r.audio);
        return terminar();
      }
      if (motor && todo.length) await this.guardar(motor, p.texto, pcmAWav(unir(todo), frecuencia));
      terminar();
    } catch (e) {
      if (!this.cancelar?.aborted) {
        console.error("Sin voz para una respuesta:", (e as Error).message);
        this.meter(p, { tipo: "sin_voz", frase, texto: p.texto });
      }
      terminar();
    }
  }
}

function unir(trozos: Uint8Array[], total = trozos.reduce((s, t) => s + t.length, 0)): Uint8Array {
  const out = new Uint8Array(total);
  let o = 0;
  for (const t of trozos) { out.set(t, o); o += t.length; }
  return out;
}
