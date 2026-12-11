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
/** Si el modelo de voz se queda sin cuota, se usa este (tiene su propia cuota; algo más caro). */
export const MODELO_VOZ_RESERVA_POR_DEFECTO = "gemini-3.8-flash-tts";
/** Un modelo de voz sin cuota no se vuelve a probar en este tiempo (así no se gastan peticiones en balde). */
const DESCANSO_SIN_CUOTA_MS = 10 * 60_000;
const API = "https://generativelanguage.googleapis.com/v1beta/models";

/** Cuánto se espera a Gemini antes de darlo por perdido. Mejor un error rápido que una Noa colgada. */
const ESPERA_MS = { razonar: 15_000, transcribir: 12_000, foto: 25_000, voz: 20_000 };

export interface ConfigGemini {
  clave?: string;
  modelo?: string;
  modeloVoz?: string;
  /** Modelo de voz de reserva, si el principal se queda sin cuota. "ninguno" para no usar reserva. */
  modeloVozReserva?: string;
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

/**
 * Errores que merece la pena reintentar una vez: un fallo de red o de Gemini.
 * Un 429 (cuota por minuto agotada) no: no se arregla en medio segundo, y reintentar solo hace esperar más.
 */
const REINTENTABLE = new Set([0, 408, 500, 502, 503, 504]);

/**
 * Qué forma de la petición acepta cada modelo (la nueva o la clásica). Se aprende la primera vez
 * que Gemini responde 400 a la nueva: a partir de ahí se va directa a la buena, sin una petición fallida.
 */
const formaQueVale = new Map<string, "preferida" | "alternativa">();

/** Modelos de voz que se han quedado sin cuota, y hasta cuándo no se vuelven a probar. */
const sinCuota = new Map<string, number>();

/** Para los tests: olvida lo aprendido sobre qué forma acepta cada modelo y qué modelos estaban sin cuota. */
export const olvidarFormas = () => { formaQueVale.clear(); sinCuota.clear(); };

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Gemini {
  constructor(private cfg: ConfigGemini) {}

  get disponible(): boolean {
    return !!this.cfg.clave;
  }

  get modelo(): string {
    return this.cfg.modelo || MODELO_POR_DEFECTO;
  }

  get modeloVoz(): string {
    return this.cfg.modeloVoz || MODELO_VOZ_POR_DEFECTO;
  }

  /** Los modelos de voz en orden: el principal y, si lo hay, el de reserva. */
  get modelosVoz(): string[] {
    const reserva = this.cfg.modeloVozReserva ?? MODELO_VOZ_RESERVA_POR_DEFECTO;
    return [this.modeloVoz, ...(reserva && reserva !== "ninguno" && reserva !== this.modeloVoz ? [reserva] : [])];
  }

  /**
   * Prueba los modelos de voz en orden. Si uno dice que no tiene cuota (429), se apunta que está agotado
   * (no se vuelve a probar en 10 minutos) y se pasa al siguiente. Si todos están agotados, 429.
   */
  private async conModeloVoz<T>(f: (modelo: string) => Promise<T>): Promise<T> {
    let ultimo: unknown = new ErrorGemini(429, "Todos los modelos de voz están sin cuota");
    for (const modelo of this.modelosVoz) {
      if ((sinCuota.get(modelo) ?? 0) > Date.now()) continue;
      try {
        return await f(modelo);
      } catch (e) {
        if (!(e instanceof ErrorGemini) || e.status !== 429) throw e;
        sinCuota.set(modelo, Date.now() + DESCANSO_SIN_CUOTA_MS);
        console.error(`Modelo de voz sin cuota, se prueba el siguiente: ${modelo}. ${e.message}`);
        ultimo = e;
      }
    }
    throw ultimo;
  }

  private url(modelo: string, metodo: "generateContent" | "streamGenerateContent") {
    const base = (this.cfg.base || API).replace(/\/$/, "");
    return `${base}/${encodeURIComponent(modelo)}:${metodo}${metodo === "streamGenerateContent" ? "?alt=sse" : ""}`;
  }

  /** Una petición a Gemini con tiempo máximo. Reintenta una vez si Gemini está saturado o falla la red. */
  private async pedir(modelo: string, cuerpo: Record<string, unknown>, ms: number, metodo: "generateContent" | "streamGenerateContent" = "generateContent", externa?: AbortSignal): Promise<Response> {
    if (!this.cfg.clave) throw new SinClave();
    const f = this.cfg.fetch ?? fetch;
    const texto = JSON.stringify(cuerpo);
    for (let intento = 0; ; intento++) {
      const senal = externa ? AbortSignal.any([externa, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
      let r: Response | undefined;
      let fallo: ErrorGemini;
      try {
        r = await f(this.url(modelo, metodo), {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": this.cfg.clave },
          body: texto,
          signal: senal,
        });
        if (r.ok) return r;
        // Entero (hasta 1500): en un 429, Gemini dice qué cuota exacta se ha agotado (por minuto, por día...).
        const detalle = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 1500);
        fallo = new ErrorGemini(r.status, `Gemini respondió ${r.status}: ${detalle}`);
      } catch (e) {
        if (externa?.aborted) throw e;
        const nombre = (e as Error).name;
        fallo = new ErrorGemini(nombre === "TimeoutError" ? 408 : 0, `Sin respuesta de Gemini: ${(e as Error).message}`);
      }
      if (intento > 0 || !REINTENTABLE.has(fallo.status)) throw fallo;
      await esperar(250 + Math.random() * 400);
    }
  }

  private async llamar(modelo: string, cuerpo: Record<string, unknown>, ms: number): Promise<any> {
    return (await this.pedir(modelo, cuerpo, ms)).json();
  }

  /**
   * Prueba con la forma preferida de la petición y, si Gemini dice que algún campo no vale (400),
   * con la alternativa. Así un cambio de nombres en la API no deja a Noa sin voz ni sin respuesta.
   */
  private async conAlternativa<T>(clave: string, preferido: () => Promise<T>, alternativa: () => Promise<T>): Promise<T> {
    if (formaQueVale.get(clave) === "alternativa") return alternativa();
    try {
      const r = await preferido();
      formaQueVale.set(clave, "preferida");
      return r;
    } catch (e) {
      if (!(e instanceof ErrorGemini) || e.status !== 400 || formaQueVale.get(clave) === "preferida") throw e;
      const r = await alternativa();
      formaQueVale.set(clave, "alternativa");
      return r;
    }
  }

  /** Un paso del modelo con herramientas. Devuelve el contenido del modelo tal cual (con sus firmas de pensamiento). */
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
    // Pensar lo mínimo: Noa tiene que contestar rápido y las cuentas las hacen las herramientas.
    const rapido = { ...cuerpo, generationConfig: { ...(cuerpo.generationConfig as object), thinkingConfig: { thinkingLevel: "minimal" } } };
    const r = await this.conAlternativa(`razonar:${this.modelo}`, () => this.llamar(this.modelo, rapido, ESPERA_MS.razonar),
                                        () => this.llamar(this.modelo, cuerpo, ESPERA_MS.razonar));
    const contenido = r?.candidates?.[0]?.content as Contenido | undefined;
    if (!contenido?.parts?.length) return { role: "model", parts: [{ text: "" }] };
    return { role: "model", parts: contenido.parts };
  }

  /**
   * Audio de la persona -> texto, tal cual lo dice. Vacío si no se entiende nada.
   * `palabras`: nombres y palabras que puede decir (su círculo, sus huchas): se oyen mejor.
   */
  async transcribir(audio: Uint8Array, mime: string, palabras: string[] = [], idioma = "español"): Promise<string> {
    const pistas = palabras.length ? ` Puede nombrar: ${palabras.slice(0, 40).join(", ")}.` : "";
    const r = await this.llamar(this.modelo, {
      systemInstruction: { parts: [{ text: `Transcribes audio en ${idioma} de España. Escribe exactamente lo que dice la persona, con puntuación normal y las cifras con números (45 euros). No añadas nada más.${pistas} Si no se oye a nadie hablar, o solo hay ruido, responde con un texto vacío.` }] },
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: aBase64(audio) } }, { text: "Transcribe este audio." }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 400, thinkingConfig: { thinkingLevel: "minimal" } },
    }, ESPERA_MS.transcribir).catch((e) => {
      // Si el modelo no admite el modo de pensar, sin él.
      if (e instanceof ErrorGemini && e.status === 400)
        return this.llamar(this.modelo, {
          systemInstruction: { parts: [{ text: `Transcribes audio en ${idioma} de España. Escribe exactamente lo que dice la persona, con las cifras con números. No añadas nada más.${pistas} Si no se oye a nadie hablar, responde con un texto vacío.` }] },
          contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: aBase64(audio) } }, { text: "Transcribe este audio." }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 400 },
        }, ESPERA_MS.transcribir);
      throw e;
    });
    return limpiarTranscripcion(textoDe(r));
  }

  /** Foto de un documento -> JSON según el esquema. */
  async leerFoto(imagen: Uint8Array, mime: string, instrucciones: string, esquema: Record<string, unknown>): Promise<Record<string, unknown>> {
    const r = await this.llamar(this.cfg.modeloDocumentos || this.modelo, {
      systemInstruction: { parts: [{ text: instrucciones }] },
      contents: [{ role: "user", parts: [{ inlineData: { mimeType: mime, data: aBase64(imagen) } }, { text: "Lee este documento." }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 1024, responseMimeType: "application/json", responseSchema: esquema },
    }, ESPERA_MS.foto);
    const t = textoDe(r).replace(/^```(?:json)?\s*|\s*```$/g, "");
    try {
      return JSON.parse(t);
    } catch {
      return { legible: false };
    }
  }

  /** Cuerpos de la petición de voz: la forma nueva (estilo y voiceConfig.voice) y la clásica (prebuiltVoiceConfig). */
  private cuerposVoz(texto: string, voz: string, estilo: string, extra: Record<string, unknown> = {}) {
    return {
      nuevo: {
        contents: [{ role: "user", parts: [{ text: texto, speech_metadata: { style: estilo } }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: voz } }, ...extra },
      },
      clasico: {
        contents: [{ role: "user", parts: [{ text: texto }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voz } } }, ...extra },
      },
    };
  }

  /**
   * Texto -> voz de Noa, de una vez.
   * formato "wav": WAV de 24 kHz (navegador y apps). "mulaw": 8 kHz mu-law (llamadas de teléfono).
   */
  async hablar(texto: string, voz: string, estilo: string, formato: "wav" | "mulaw" = "wav"): Promise<{ audio: Uint8Array; mime: string }> {
    const extra = formato === "mulaw" ? { responseFormat: { audio: { mimeType: "AUDIO_MULAW" } } } : {};
    const { nuevo, clasico } = this.cuerposVoz(texto, voz, estilo, extra);
    const r = await this.conModeloVoz((modelo) => this.conAlternativa(`voz:${modelo}`, () => this.llamar(modelo, nuevo, ESPERA_MS.voz),
                                                                      () => this.llamar(modelo, clasico, ESPERA_MS.voz)));
    const datos = (r?.candidates?.[0]?.content?.parts ?? []).find((p: Parte) => p.inlineData)?.inlineData;
    if (!datos?.data) throw new ErrorGemini(502, "Gemini no ha devuelto audio");
    const bytes = deBase64(datos.data);
    const mime = String(datos.mimeType || "").toLowerCase();
    if (formato === "mulaw") return { audio: bytes, mime: "audio/basic" };
    if (esWav(bytes)) return { audio: bytes, mime: "audio/wav" }; // ya trae cabecera RIFF
    return { audio: pcmAWav(bytes, frecuenciaDe(mime)), mime: "audio/wav" };
  }

  /**
   * Texto -> voz de Noa en streaming: va dando trozos de PCM (16 bits, mono) según los genera Gemini.
   * Así la persona empieza a oír a Noa mucho antes de que esté hecha la frase entera.
   */
  async *hablarEnDirecto(texto: string, voz: string, estilo: string, cancelar?: AbortSignal): AsyncGenerator<{ pcm: Uint8Array; frecuencia: number }> {
    const { nuevo, clasico } = this.cuerposVoz(texto, voz, estilo);
    const r = await this.conModeloVoz((modelo) => this.conAlternativa(`voz-directo:${modelo}`,
      () => this.pedir(modelo, nuevo, ESPERA_MS.voz, "streamGenerateContent", cancelar),
      () => this.pedir(modelo, clasico, ESPERA_MS.voz, "streamGenerateContent", cancelar)));
    let resto: Uint8Array | null = null; // un byte suelto entre trozos (las muestras son de 2 bytes)
    let primero = true;
    for await (const evento of eventosSse(r.body!)) {
      for (const p of (evento?.candidates?.[0]?.content?.parts ?? []) as Parte[]) {
        if (!p.inlineData?.data) continue;
        let bytes = deBase64(p.inlineData.data);
        const frecuencia = frecuenciaDe(String(p.inlineData.mimeType || ""));
        if (primero && esWav(bytes)) bytes = bytes.subarray(44); // por si viene con cabecera
        primero = false;
        if (resto) { const unido = new Uint8Array(resto.length + bytes.length); unido.set(resto); unido.set(bytes, resto.length); bytes = unido; resto = null; }
        if (bytes.length % 2) { resto = bytes.slice(-1); bytes = bytes.subarray(0, bytes.length - 1); }
        if (bytes.length) yield { pcm: bytes, frecuencia };
      }
    }
  }
}

const esWav = (b: Uint8Array) => b.length > 44 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46;
const frecuenciaDe = (mime: string) => Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);

/** Lee un flujo SSE ("data: {...}") y da cada evento ya convertido de JSON. */
async function* eventosSse(cuerpo: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const lector = cuerpo.pipeThrough(new TextDecoderStream()).getReader();
  let pendiente = "";
  while (true) {
    const { value, done } = await lector.read();
    if (value) pendiente += value;
    let fin: number;
    while ((fin = pendiente.search(/\r?\n\r?\n/)) >= 0) {
      const bloque = pendiente.slice(0, fin);
      pendiente = pendiente.slice(fin).replace(/^\r?\n\r?\n/, "");
      const datos = bloque.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      if (datos && datos !== "[DONE]") {
        try { yield JSON.parse(datos); } catch { /* evento roto: se salta */ }
      }
    }
    if (done) break;
  }
}

/** Lo que devuelve el transcriptor cuando no hay nada que transcribir no es una frase de la persona. */
function limpiarTranscripcion(t: string): string {
  const limpio = t.trim().replace(/^["«“]|["»”]$/g, "").trim();
  return /^(\(|\[)?(silencio|ruido|inaudible|sin audio|no se oye|\.\.\.|…)(\)|\])?\.?$/i.test(limpio) ? "" : limpio;
}

export function textoDe(respuesta: any): string {
  return (respuesta?.candidates?.[0]?.content?.parts ?? [])
    .filter((p: Parte) => typeof p.text === "string" && !p.thought)
    .map((p: Parte) => p.text)
    .join("");
}
