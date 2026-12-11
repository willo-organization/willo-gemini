/**
 * El locutor pone voz a lo que dice Noa mientras el turno sigue en marcha.
 *
 * - Parte cada respuesta en dos trozos: la primera frase y el resto. La primera frase empieza a
 *   sonar enseguida; el resto se genera a la vez y suena justo después, con la entonación de un párrafo.
 * - Cada trozo se pide a Gemini en streaming y se va mandando a la app según llega (PCM de 16 bits).
 * - Los trozos salen siempre en orden, aunque uno termine antes que otro.
 * - Lo que ya se ha dicho antes con la misma voz (saludos, frases fijas) sale de la caché, sin gastar modelo.
 * - Si el streaming falla, se pide el trozo entero de una vez. Si eso también falla, ese trozo va sin voz
 *   (la app lo lee con la voz del dispositivo).
 */

import { aBase64, type Gemini, pcmAWav } from "./gemini";

export interface CacheVoz {
  leer(clave: string): Promise<Uint8Array | undefined>;
  guardar(clave: string, wav: Uint8Array): Promise<void>;
}

export type EventoAudio =
  | { tipo: "audio"; frase: number; formato: "pcm16"; frecuencia: number; base64: string }
  | { tipo: "audio"; frase: number; formato: "wav"; base64: string }
  | { tipo: "sin_voz"; frase: number; texto: string };

/** Lo que se cachea: frases cortas. Las largas casi nunca se repiten. */
const MAX_CACHE = 220;
/** Se juntan los trozos hasta ~0,25 s de audio antes de mandarlos: menos eventos, el mismo retraso. */
const BYTES_POR_ENVIO = 12_000;

export async function claveVoz(modelo: string, voz: string, estilo: string, texto: string): Promise<string> {
  const datos = new TextEncoder().encode(`${modelo}\u0000${voz}\u0000${estilo}\u0000${texto}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", datos));
  return [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "Vale. Te quedan 210 €. Tú decides." -> ["Vale.", "Te quedan 210 €. Tú decides."] */
export function trocear(texto: string): string[] {
  const t = texto.replace(/\s+/g, " ").trim();
  if (!t) return [];
  const m = /^(.{2,160}?[.!?…])\s+(?=[¿¡"«A-ZÁÉÍÓÚÑ0-9])/.exec(t);
  if (!m || m[1].length >= t.length - 1) return [t];
  return [m[1], t.slice(m[0].length)];
}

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
    private gemini: Gemini,
    private voz: string,
    private estilo: string,
    private cache: CacheVoz | undefined,
    private enviar: (e: EventoAudio) => void,
    private cancelar?: AbortSignal,
  ) {}

  /** Empieza a generar la voz de este texto. Suena después de lo anterior. */
  decir(texto: string): void {
    for (const t of trocear(texto)) {
      const pieza: Pieza = { texto: t, trozos: [], hecho: false };
      const n = this.frase++;
      this.producir(pieza, n); // empieza ya, en paralelo con las demás
      this.cola = this.cola.then(() => this.vaciar(pieza));
    }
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

  private async producir(p: Pieza, frase: number): Promise<void> {
    const terminar = () => { p.hecho = true; p.avisar?.(); };
    try {
      const clave = this.cache && p.texto.length <= MAX_CACHE ? await claveVoz(this.gemini.modeloVoz, this.voz, this.estilo, p.texto) : undefined;
      const guardada = clave ? await this.cache!.leer(clave).catch(() => undefined) : undefined;
      if (guardada) {
        this.meter(p, { tipo: "audio", frase, formato: "wav", base64: aBase64(guardada) });
        return terminar();
      }
      const todo: Uint8Array[] = [];
      let monton: Uint8Array[] = [];
      let bytes = 0;
      let frecuencia = 24000;
      const soltar = () => {
        if (!bytes) return;
        const junto = unir(monton, bytes);
        this.meter(p, { tipo: "audio", frase, formato: "pcm16", frecuencia, base64: aBase64(junto) });
        monton = [];
        bytes = 0;
      };
      try {
        for await (const trozo of this.gemini.hablarEnDirecto(p.texto, this.voz, this.estilo, this.cancelar)) {
          frecuencia = trozo.frecuencia;
          todo.push(trozo.pcm);
          monton.push(trozo.pcm);
          bytes += trozo.pcm.length;
          // El primer trozo sale ya (que empiece a sonar cuanto antes); los demás, juntos.
          if (todo.length === 1 || bytes >= BYTES_POR_ENVIO) soltar();
        }
        soltar();
      } catch (e) {
        if (this.cancelar?.aborted) return terminar();
        if (todo.length) { soltar(); return terminar(); } // ha sonado una parte: mejor no repetirla
        // Sin streaming: la frase entera de una vez.
        const { audio } = await this.gemini.hablar(p.texto, this.voz, this.estilo);
        this.meter(p, { tipo: "audio", frase, formato: "wav", base64: aBase64(audio) });
        if (clave) await this.cache!.guardar(clave, audio).catch(() => {});
        return terminar();
      }
      if (clave && todo.length) await this.cache!.guardar(clave, pcmAWav(unir(todo), frecuencia)).catch(() => {});
      terminar();
    } catch (e) {
      if (!this.cancelar?.aborted) {
        console.error("Sin voz para una frase:", (e as Error).message);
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
