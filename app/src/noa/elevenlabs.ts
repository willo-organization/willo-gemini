/**
 * Cliente de ElevenLabs (REST), para usarlo junto a Gemini o en su lugar:
 *
 * - hablar() / hablarEnDirecto(): texto -> voz (TTS), entera o en streaming (PCM de 16 bits a 24 kHz).
 * - transcribir(): audio -> texto con Scribe (reserva de la transcripción de Gemini).
 * - urlFirmada(): para que un banco use un agente de ElevenLabs Agents con las herramientas de Willo.
 *
 * La clave va en el secreto ELEVENLABS_API_KEY del Worker. Sin clave, este cliente no se usa.
 */

import { ErrorGemini as ErrorProveedor } from "./gemini";

const API = "https://api.elevenlabs.io/v1";
const ESPERA_MS = { voz: 20_000, transcribir: 20_000, firma: 10_000 };

export interface ConfigElevenLabs {
  clave?: string;
  /** Modelo de voz. Por defecto eleven_flash_v2_5 (rápido y barato). */
  modelo?: string;
  /** Modelo de transcripción. Por defecto scribe_v1. */
  modeloTranscripcion?: string;
  /** Agente de ElevenLabs Agents (opcional). */
  agente?: string;
  /** Otra dirección de la API (pruebas). */
  base?: string;
  fetch?: typeof fetch;
}

/** Un error de ElevenLabs. Su cuota agotada (401 quota_exceeded o 429) se trata como un 429, igual que la de Gemini. */
export class ErrorElevenLabs extends ErrorProveedor {}

export class ElevenLabs {
  constructor(private cfg: ConfigElevenLabs) {}

  get disponible(): boolean {
    return !!this.cfg.clave;
  }

  /** Hay un agente de ElevenLabs Agents configurado (ELEVENLABS_AGENT_ID). */
  get tieneAgente(): boolean {
    return !!this.cfg.clave && !!this.cfg.agente;
  }

  get modelo(): string {
    return this.cfg.modelo || "eleven_flash_v2_5";
  }

  private async pedir(ruta: string, init: RequestInit, ms: number, cancelar?: AbortSignal): Promise<Response> {
    if (!this.cfg.clave) throw new ErrorElevenLabs(503, "Falta ELEVENLABS_API_KEY");
    const f = this.cfg.fetch ?? fetch;
    const senal = cancelar ? AbortSignal.any([cancelar, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
    let r: Response;
    try {
      r = await f(`${(this.cfg.base || API).replace(/\/$/, "")}${ruta}`, { ...init, headers: { ...(init.headers ?? {}), "xi-api-key": this.cfg.clave }, signal: senal });
    } catch (e) {
      if (cancelar?.aborted) throw e;
      throw new ErrorElevenLabs((e as Error).name === "TimeoutError" ? 408 : 0, `Sin respuesta de ElevenLabs: ${(e as Error).message}`);
    }
    if (r.ok) return r;
    const detalle = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 800);
    // Sin créditos o sin cuota: lo mismo que un 429 (se pasa al siguiente motor de voz).
    const sinCuota = r.status === 429 || /quota_exceeded|insufficient|credits/i.test(detalle);
    throw new ErrorElevenLabs(sinCuota ? 429 : r.status, `ElevenLabs respondió ${r.status}: ${detalle}`);
  }

  private cuerpoVoz(texto: string, velocidad: number) {
    return JSON.stringify({ text: texto, model_id: this.modelo, language_code: "es",
                            voice_settings: { speed: Math.min(Math.max(velocidad, 0.7), 1.2) } });
  }

  /** Texto -> voz entera. "pcm" (24 kHz) o "mulaw" (8 kHz, teléfono). */
  async hablar(texto: string, voz: string, velocidad = 1, formato: "pcm" | "mulaw" = "pcm"): Promise<Uint8Array> {
    const salida = formato === "mulaw" ? "ulaw_8000" : "pcm_24000";
    const r = await this.pedir(`/text-to-speech/${encodeURIComponent(voz)}?output_format=${salida}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: this.cuerpoVoz(texto, velocidad) }, ESPERA_MS.voz);
    return new Uint8Array(await r.arrayBuffer());
  }

  /** Texto -> voz en streaming: trozos de PCM de 16 bits a 24 kHz según los genera ElevenLabs. */
  async *hablarEnDirecto(texto: string, voz: string, velocidad = 1, cancelar?: AbortSignal): AsyncGenerator<{ pcm: Uint8Array; frecuencia: number }> {
    const r = await this.pedir(`/text-to-speech/${encodeURIComponent(voz)}/stream?output_format=pcm_24000`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: this.cuerpoVoz(texto, velocidad) }, ESPERA_MS.voz, cancelar);
    const lector = r.body!.getReader();
    let resto: Uint8Array | null = null;
    for (;;) {
      const { value, done } = await lector.read();
      if (value?.length) {
        let bytes: Uint8Array = value;
        if (resto) { const u = new Uint8Array(resto.length + bytes.length); u.set(resto); u.set(bytes, resto.length); bytes = u; resto = null; }
        if (bytes.length % 2) { resto = bytes.slice(-1); bytes = bytes.subarray(0, bytes.length - 1); }
        if (bytes.length) yield { pcm: bytes, frecuencia: 24000 };
      }
      if (done) break;
    }
  }

  /** Audio -> texto con Scribe. */
  async transcribir(audio: Uint8Array, mime: string): Promise<string> {
    const form = new FormData();
    form.append("model_id", this.cfg.modeloTranscripcion || "scribe_v1");
    form.append("language_code", "spa");
    form.append("file", new File([audio], "audio", { type: mime }));
    const r = await this.pedir("/speech-to-text", { method: "POST", body: form }, ESPERA_MS.transcribir);
    const datos = (await r.json()) as { text?: string };
    return (datos.text ?? "").trim();
  }

  /** URL firmada para hablar con un agente de ElevenLabs Agents sin enseñar la clave en el navegador. */
  async urlFirmada(): Promise<string> {
    if (!this.cfg.agente) throw new ErrorElevenLabs(503, "Falta ELEVENLABS_AGENT_ID");
    const r = await this.pedir(`/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(this.cfg.agente)}`, { method: "GET" }, ESPERA_MS.firma);
    return ((await r.json()) as { signed_url: string }).signed_url;
  }
}
