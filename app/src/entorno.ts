/** Variables y secretos del Worker (ver wrangler.jsonc y README). */
export interface Entorno {
  BANCOS: DurableObjectNamespace;
  /** Límite de peticiones de IA por persona (IP) y minuto. Ver "ratelimits" en wrangler.jsonc. */
  LIMITE_IA?: RateLimit;
  /** Secreto: clave de la API de Gemini (Google AI Studio). Sin ella, la demo funciona sin voz ni IA. */
  GEMINI_API_KEY?: string;
  /** Modelo que razona, transcribe y lee fotos. Por defecto, el más barato: gemini-3.1-flash-lite. */
  GEMINI_MODELO?: string;
  /** Modelo de voz. Por defecto gemini-3.8-flash-lite-tts. */
  GEMINI_MODELO_VOZ?: string;
  /** Modelo de voz de reserva si el principal se queda sin cuota. Por defecto gemini-3.8-flash-tts; "ninguno" para no usarlo. */
  GEMINI_MODELO_VOZ_RESERVA?: string;
  /** Opcional: otro modelo solo para leer fotos (si el barato lee mal). */
  GEMINI_MODELO_DOCUMENTOS?: string;
  /** Opcional: otra dirección para la API de Gemini (proxy o Gemini simulado en pruebas). */
  GEMINI_API_BASE?: string;
  /** Usos de la IA al día por banco. Por defecto 4000 en la demo pública y sin tope en los demás. */
  WILLO_LIMITE_DIARIO_IA?: string;
  /** Fecha fija de la demo (AAAA-MM-DD). */
  WILLO_HOY?: string;
  /** Secreto: {"banco-x": "clave"} para los bancos que no son la demo. */
  WILLO_CLAVES_BANCOS?: string;
  /** Secreto: firma de los tokens de persona. */
  WILLO_SECRETO_TOKENS?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID_DEMO?: string;
  [extra: string]: unknown;
}
