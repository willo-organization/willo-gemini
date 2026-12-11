/**
 * Cliente de la API de Gemini (REST, generateContent). Todo lo que Willo pide a un modelo pasa por aquí:
 *
 * - razonar():      el cerebro de Noa, con herramientas (function calling). Modelo barato: Flash-Lite.
 * - transcribir():  lo que dice la persona por el micro -> texto. El mismo modelo barato (acepta audio).
 * - leerFoto():     la foto de un papel -> datos en JSON (con esquema). El mismo modelo barato (acepta imágenes).
 * - hablar():       texto -> voz de Noa (modelo TTS de Gemini). Devuelve un WAV o mu-law para teléfono.
 *
 * Los modelos se cambian con variables de entorno, sin tocar el código (ver wrangler.jsonc).
 * Si Google cambia el nombre de un modelo, basta con cambiar la variable.
 */

export const MODELO_POR_DEFECTO = "gemini-3.1-flash-lite";
export const MODELO_VOZ_POR_DEFECTO = "gemini-3.8-flash-lite-tts";
const API = "https://generativelanguage.googleapis.com/v1beta/models";

export interface ConfigGemini {
  clave?: string;
  modelo?: string;
  modeloVoz?: string;
  modeloDocumentos?: string;
  /** Otra dirección de la API (un proxy, o un Gemini simulado para probar). Por defecto, la de Google. */
  base?: string;
  /** Para los tests: otra función fetch. */
  fetch?: typeof fetch;
}

export interface Parte {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  thoughtSignature?: string;
  thought?: boolean;
  [extra: string]: unknown;
}

export interface Contenido {
  role: "user" | "model";
  parts: Parte[];
}

export interface DeclaracionHerramienta {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

/** Error de Gemini (red, clave, cuota...). La API de Willo lo convierte en un 502. */
export class ErrorGemini extends Error {
  constructor(public status: number, mensaje: string) {
    super(mensaje);
  }
}

export class SinClave extends Error {
  constructor() {
    super("Falta GEMINI_API_KEY");
  }
}

// ---------- Utilidades ----------

export function aBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function deBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** PCM de 16 bits (little endian) -> WAV, por si Gemini devuelve el audio sin cabecera. */
export function pcmAWav(pcm: Uint8Array, muestras = 24000, canales = 1): Uint8Array {
  const wav = new Uint8Array(44 + pcm.length);
  const v = new DataView(wav.buffer);
  const txt = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  txt(0, "RIFF"); v.setUint32(4, 36 + pcm.length, true); txt(8, "WAVE");
  txt(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, canales, true);
  v.setUint32(24, muestras, true); v.setUint32(28, muestras * canales * 2, true); v.setUint16(32, canales * 2, true); v.setUint16(34, 16, true);
  txt(36, "data"); v.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  return wav;
}

/** Los esquemas de herramientas pueden venir en JSON Schema (tipos en minúscula, como en tools.json): Gemini los quiere en mayúscula. */
export function esquemaGemini(s: unknown): unknown {
  if (Array.isArray(s)) return s.map(esquemaGemini);
  if (!s || typeof s !== "object") return s;
  const salida: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s as Record<string, unknown>)) {
    if (k === "additionalProperties" || k === "$schema") continue;
    if (k === "type" && typeof v === "string") salida.type = v.toUpperCase();
    else if (k === "type" && Array.isArray(v)) {
      // ["string", "null"] -> STRING + nullable
      const tipos = v.filter((t) => t !== "null");
      salida.type = String(tipos[0] ?? "string").toUpperCase();
      if (v.includes("null")) salida.nullable = true;
    } else if (k === "properties" && v && typeof v === "object") {
      salida.properties = Object.fromEntries(Object.entries(v).map(([nombre, sub]) => [nombre, esquemaGemini(sub)]));
    } else salida[k] = esquemaGemini(v);
  }
  return salida;
}

// ---------- Llamada a la API ----------

export class Gemini {
  constructor(private cfg: ConfigGemini) {}

  get disponible(): boolean {
    return !!this.cfg.clave;
  }

  get modelo(): string {
    return this.cfg.modelo || MODELO_POR_DEFECTO;
  }

  private async llamar(modelo: string, cuerpo: Record<string, unknown>): Promise<any> {
    if (!this.cfg.clave) throw new SinClave();
    const f = this.cfg.fetch ?? fetch;
    let r: Response;
    try {
      r = await f(`${(this.cfg.base || API).replace(/\/$/, "")}/${encodeURIComponent(modelo)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.cfg.clave },
        body: JSON.stringify(cuerpo),
      });
    } catch (e) {
      throw new ErrorGemini(0, `Sin conexión con Gemini: ${(e as Error).message}`);
    }
    if (!r.ok) {
      const detalle = (await r.text().catch(() => "")).slice(0, 300);
      throw new ErrorGemini(r.status, `Gemini respondió ${r.status}: ${detalle}`);
    }
    return r.json();
  }

  /**
   * Prueba con la configuración preferida y, si Gemini dice que algún campo no vale (400),
   * otra vez con la alternativa. Así un cambio de nombres en la API no deja a Noa sin voz.
   */
  private async conAlternativa(modelo: string, preferido: Record<string, unknown>, alternativa: Record<string, unknown>) {
    try {
      return await this.llamar(modelo, preferido);
    } catch (e) {
      if (e instanceof ErrorGemini && e.status === 400) return this.llamar(modelo, alternativa);
      throw e;
    }
  }

  /** Un turno del modelo con herramientas. Devuelve el contenido del modelo tal cual (con sus firmas de pensamiento). */
  async razonar(sistema: string, historial: Contenido[], herramientas: DeclaracionHerramienta[]): Promise<Contenido> {
    const cuerpo: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: sistema }] },
      contents: historial,
      generationConfig: { temperature: 0.3, maxOutputTokens: 600 },
    };
    if (herramientas.length) {
      cuerpo.tools = [{ functionDeclarations: herramientas.map((h) => ({ ...h, parameters: h.parameters ? esquemaGemini(h.parameters) : undefined })) }];
      cuerpo.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
    }
    // Pensar poco: Noa tiene que contestar rápido y las cuentas las hacen las herramientas.
    const rapido = { ...cuerpo, generationConfig: { ...(cuerpo.generationConfig as object), thinkingConfig: { thinkingLevel: "minimal" } } };
    const r = await this.conAlternativa(this.modelo, rapido, cuerpo);
    const contenido = r?.candidates?.[0]?.content as Contenido | undefined;
    if (!contenido?.parts?.length) return { role: "model", parts: [{ text: "" }] };
    return { role: "model", parts: contenido.parts };
  }

  /** Audio de la persona -> texto, tal cual lo dice. Vacío si no se entiende nada. */
  async transcribir(audio: Uint8Array, mime: string, idioma = "español"): Promise<string> {
    const r = await this.llamar(this.modelo, {
      systemInstruction: { parts: [{ text: `Transcribes audio en ${idioma} de España. Escribe exactamente lo que dice la persona, con puntuación normal y las cifras con números (45 euros). No añadas nada más. Si no se oye a nadie hablar, responde con un texto vacío.` }] },
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: aBase64(audio) } }, { text: "Transcribe este audio." }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 400 },
    });
    return textoDe(r).trim();
  }

  /** Foto de un documento -> JSON según el esquema. */
  async leerFoto(imagen: Uint8Array, mime: string, instrucciones: string, esquema: Record<string, unknown>): Promise<Record<string, unknown>> {
    const r = await this.llamar(this.cfg.modeloDocumentos || this.modelo, {
      systemInstruction: { parts: [{ text: instrucciones }] },
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: aBase64(imagen) } }, { text: "Lee este documento." }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 1024, responseMimeType: "application/json", responseSchema: esquema },
    });
    const t = textoDe(r).replace(/^```(?:json)?\s*|\s*```$/g, "");
    try {
      return JSON.parse(t);
    } catch {
      return { legible: false };
    }
  }

  /**
   * Texto -> voz de Noa.
   * formato "wav": WAV de 24 kHz (navegador y apps). "mulaw": 8 kHz mu-law (llamadas de teléfono).
   */
  async hablar(texto: string, voz: string, estilo: string, formato: "wav" | "mulaw" = "wav"): Promise<{ audio: Uint8Array; mime: string }> {
    const modelo = this.cfg.modeloVoz || MODELO_VOZ_POR_DEFECTO;
    const formatoGemini = formato === "mulaw" ? { responseFormat: { audio: { mimeType: "AUDIO_MULAW" } } } : {};
    // Forma nueva (estilo en speech_metadata y voiceConfig.voice) y, si no vale, la clásica (prebuiltVoiceConfig).
    const nuevo = {
      contents: [{ role: "user", parts: [{ text: texto, speech_metadata: { style: estilo } }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: voz } }, ...formatoGemini },
    };
    const clasico = {
      contents: [{ role: "user", parts: [{ text: texto }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voz } } }, ...formatoGemini },
    };
    const r = await this.conAlternativa(modelo, nuevo, clasico);
    const datos = (r?.candidates?.[0]?.content?.parts ?? []).find((p: Parte) => p.inlineData)?.inlineData;
    if (!datos?.data) throw new ErrorGemini(502, "Gemini no ha devuelto audio");
    const bytes = deBase64(datos.data);
    const mime = String(datos.mimeType || "").toLowerCase();
    if (formato === "mulaw") return { audio: bytes, mime: "audio/basic" };
    if (mime.includes("wav") || (bytes[0] === 0x52 && bytes[1] === 0x49)) return { audio: bytes, mime: "audio/wav" }; // ya trae cabecera RIFF
    const muestras = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
    return { audio: pcmAWav(bytes, muestras), mime: "audio/wav" };
  }
}

export function textoDe(respuesta: any): string {
  return (respuesta?.candidates?.[0]?.content?.parts ?? [])
    .filter((p: Parte) => typeof p.text === "string" && !p.thought)
    .map((p: Parte) => p.text)
    .join("");
}
