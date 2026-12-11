// SDK de Noa para navegador (web del banco, PWA, WebView de una app nativa).
// Sin dependencias. Habla con la API de Willo, que usa Gemini para entender, razonar y hablar.
//
//   import { Conversacion } from "https://app.willo.es/sdk/noa.js";
//   const noa = await Conversacion.iniciar({
//     api: "https://app.willo.es/v1/bancos/mi-banco",   // o "/api" en la demo
//     persona: "javi",
//     token: "...",                       // token de persona que da el servidor del banco (la demo no lo necesita)
//     nombre: "Javi",
//     herramientas: { abrir_camara: async () => "ok" },   // lo que tu pantalla sabe hacer
//     alMensaje: ({ fuente, texto }) => {},              // fuente: "persona" | "noa"
//     alCambiarModo: ({ modo }) => {},                   // "escuchando" | "pensando" | "hablando"
//     alTerminar: () => {},
//   });
//   noa.enviarTexto("¿Cuánto me queda?");   noa.silenciar(true);   await noa.terminar();
//
// Funciona en manos libres: escucha, detecta cuándo la persona deja de hablar, contesta con la voz de
// Noa y vuelve a escuchar. Mientras Noa habla no escucha (así no se oye a sí misma).
// También exporta `Conversation`, con la misma forma que el SDK de ElevenLabs que usaba la demo.

const MUESTRAS_SALIDA = 16000;           // el audio va a Gemini en WAV de 16 kHz (pesa poco y se entiende bien)
const SILENCIO_FIN_MS = 900;             // tanto silencio después de hablar = ha terminado la frase
const HABLA_MINIMA_MS = 250;             // menos que esto es un ruido, no una frase
const FRASE_MAXIMA_MS = 15000;           // nadie habla 15 segundos seguidos a Noa: se manda lo que haya
const PRE_ROLL_MS = 300;                 // lo de justo antes de detectar la voz (para no comerse la primera sílaba)

function base64DeBytes(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function bytesDeBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Float32 a cualquier frecuencia -> WAV mono de 16 bits a 16 kHz. */
function wav(trozos, frecuencia) {
  const total = trozos.reduce((s, t) => s + t.length, 0);
  const entrada = new Float32Array(total);
  let o = 0;
  for (const t of trozos) { entrada.set(t, o); o += t.length; }
  const ratio = frecuencia / MUESTRAS_SALIDA;
  const n = Math.floor(total / ratio);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const txt = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
  txt(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); txt(8, "WAVE"); txt(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, MUESTRAS_SALIDA, true); v.setUint32(28, MUESTRAS_SALIDA * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); txt(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    // media de las muestras que caen en este hueco (evita ruido al bajar la frecuencia)
    const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let suma = 0;
    for (let j = a; j < b && j < total; j++) suma += entrada[j];
    const x = Math.max(-1, Math.min(1, suma / (b - a)));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

const CODIGO_CAPTURA = `
class Captura extends AudioWorkletProcessor {
  process(entradas) {
    const canal = entradas[0] && entradas[0][0];
    if (canal) this.port.postMessage(canal.slice(0));
    return true;
  }
}
registerProcessor("noa-captura", Captura);`;

/** Micrófono con detección de voz. Llama a alFrase(wavBytes) cada vez que la persona termina de hablar. */
class Microfono {
  constructor(alFrase, alEmpezarAHablar) {
    this.alFrase = alFrase;
    this.alEmpezarAHablar = alEmpezarAHablar;
    this.activo = false;      // escuchando (no mientras Noa habla o piensa)
    this.silenciado = false;  // la persona ha apagado el micro
  }

  async abrir(contexto) {
    this.contexto = contexto;
    this.flujo = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    this.fuente = contexto.createMediaStreamSource(this.flujo);
    const alTrozo = (datos) => this.trozo(datos);
    if (contexto.audioWorklet) {
      const url = URL.createObjectURL(new Blob([CODIGO_CAPTURA], { type: "application/javascript" }));
      await contexto.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      this.nodo = new AudioWorkletNode(contexto, "noa-captura");
      this.nodo.port.onmessage = (e) => alTrozo(e.data);
    } else {
      this.nodo = contexto.createScriptProcessor(2048, 1, 1);
      this.nodo.onaudioprocess = (e) => alTrozo(new Float32Array(e.inputBuffer.getChannelData(0)));
    }
    this.fuente.connect(this.nodo);
    // El nodo tiene que llegar a la salida para que el navegador lo haga funcionar (sin volumen: no se oye).
    this.mudo = contexto.createGain();
    this.mudo.gain.value = 0;
    this.nodo.connect(this.mudo).connect(contexto.destination);
    this.reiniciar();
    this.ruido = 0.005;
  }

  reiniciar() {
    this.antes = [];        // pre-roll
    this.frase = null;      // trozos de la frase en curso
    this.msVoz = 0;
    this.msSilencio = 0;
    this.msFrase = 0;
  }

  escuchar(si) {
    this.activo = si;
    this.reiniciar();
  }

  trozo(datos) {
    if (!this.activo || this.silenciado) return;
    const ms = (datos.length / this.contexto.sampleRate) * 1000;
    let suma = 0;
    for (let i = 0; i < datos.length; i++) suma += datos[i] * datos[i];
    const rms = Math.sqrt(suma / datos.length);
    const umbral = Math.max(0.012, this.ruido * 3);
    const hayVoz = rms > umbral;
    if (!this.frase) {
      // El ruido de fondo se aprende mientras nadie habla.
      if (!hayVoz) this.ruido = this.ruido * 0.97 + rms * 0.03;
      this.antes.push(datos);
      let total = this.antes.reduce((s, t) => s + t.length, 0);
      while (total > (PRE_ROLL_MS / 1000) * this.contexto.sampleRate && this.antes.length > 1) total -= this.antes.shift().length;
      if (hayVoz) {
        this.msVoz += ms;
        if (this.msVoz >= 60) {
          this.frase = [...this.antes];
          this.antes = [];
          this.msFrase = 0;
          this.alEmpezarAHablar?.();
        }
      } else this.msVoz = 0;
      return;
    }
    this.frase.push(datos);
    this.msFrase += ms;
    if (hayVoz) { this.msVoz += ms; this.msSilencio = 0; } else this.msSilencio += ms;
    if (this.msSilencio >= SILENCIO_FIN_MS || this.msFrase >= FRASE_MAXIMA_MS) {
      const frase = this.frase, habla = this.msVoz;
      this.reiniciar();
      if (habla >= HABLA_MINIMA_MS) {
        this.activo = false; // hasta que Noa conteste
        this.alFrase(wav(frase, this.contexto.sampleRate));
      }
    }
  }

  cerrar() {
    this.activo = false;
    try { this.fuente?.disconnect(); this.nodo?.disconnect(); this.mudo?.disconnect(); } catch { /* ya cerrado */ }
    this.flujo?.getTracks().forEach((t) => t.stop());
  }
}

export class Conversacion {
  /** Abre la conversación (pide el micro) y devuelve la conversación ya en marcha. */
  static async iniciar(opciones) {
    const c = new Conversacion(opciones);
    await c.abrir();
    return c;
  }

  constructor(o) {
    this.o = { saludo: true, manosLibres: true, vozDelNavegador: true, canal: "voz", ...o };
    this.api = String(o.api || "/api").replace(/\/$/, "");
    this.herramientas = o.herramientas || {};
    this.cerrada = false;
    this.modo = null;
    this.cola = Promise.resolve();
  }

  async peticion(ruta, cuerpo, metodo = "POST") {
    const cabeceras = { "Content-Type": "application/json" };
    if (this.o.token) cabeceras.Authorization = `Bearer ${this.o.token}`;
    const r = await fetch(`${this.api}/personas/${encodeURIComponent(this.o.persona)}/noa/sesiones${ruta}`,
                          { method: metodo, headers: cabeceras, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(typeof datos.detail === "string" ? datos.detail : `Noa respondió ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return datos;
  }

  get voz() {
    return this.o.voz === false ? false : { voz: "femenina", velocidad: 1, ...(this.o.voz || {}) };
  }

  cambiarModo(modo) {
    if (this.modo === modo) return;
    this.modo = modo;
    this.o.alCambiarModo?.({ modo });
  }

  async abrir() {
    const Contexto = window.AudioContext || window.webkitAudioContext;
    this.contexto = new Contexto();
    if (this.contexto.state === "suspended") await this.contexto.resume().catch(() => {});
    if (this.o.manosLibres) {
      this.micro = new Microfono((bytes) => this.enCola(() => this.turno({ audio: { mime: "audio/wav", base64: base64DeBytes(bytes) } })),
                                 () => this.callarse());
      await this.micro.abrir(this.contexto);
    }
    const r = await this.peticion("", {
      canal: this.o.canal, nombre: this.o.nombre, saludo: this.o.saludo, voz: this.voz,
      herramientas_cliente: Object.keys(this.herramientas),
    });
    this.sesion = r.sesion_id;
    this.enCola(() => this.manejar({ texto: r.texto, audio: r.audio, llamadas_cliente: [], fin: false }));
  }

  /** Todo pasa en orden: nunca dos turnos a la vez. */
  enCola(f) {
    this.cola = this.cola.then(f).catch((e) => {
      console.warn("Noa:", e);
      this.o.alError?.(e);
      if (!this.cerrada) this.escuchar();
    });
    return this.cola;
  }

  async turno(cuerpo) {
    if (this.cerrada) return;
    this.cambiarModo("pensando");
    const r = await this.peticion(`/${this.sesion}/turnos`, { ...cuerpo, voz: this.voz });
    if (cuerpo.audio) {
      if (!r.oido) return this.escuchar(); // no se ha entendido nada: sigue escuchando
      this.o.alMensaje?.({ fuente: "persona", texto: r.oido });
    }
    return this.manejar(r);
  }

  async manejar(r) {
    if (this.cerrada) return;
    if (r.texto) this.o.alMensaje?.({ fuente: "noa", texto: r.texto });
    const hablando = r.texto ? this.decir(r.texto, r.audio) : Promise.resolve();
    if (r.llamadas_cliente?.length) {
      const resultados = await Promise.all(r.llamadas_cliente.map(async (ll) => {
        const f = this.herramientas[ll.nombre];
        try {
          return { id: ll.id, resultado: f ? await f(ll.args || {}) : { error: "La pantalla no sabe hacer esto" } };
        } catch (e) {
          return { id: ll.id, resultado: { error: String(e?.message || e) } };
        }
      }));
      if (this.cerrada) return;
      const siguiente = this.peticion(`/${this.sesion}/turnos`, { resultados, voz: this.voz });
      await hablando;
      return this.manejar(await siguiente);
    }
    await hablando;
    if (r.fin) {
      await this.terminar();
      this.o.alTerminar?.();
      return;
    }
    this.escuchar();
  }

  escuchar() {
    if (this.cerrada) return;
    this.cambiarModo("escuchando");
    this.micro?.escuchar(true);
  }

  /** Reproduce la voz de Noa. Sin audio (sin clave de voz o un fallo), usa la voz del navegador si se permite. */
  async decir(texto, audio) {
    this.micro?.escuchar(false);
    this.cambiarModo("hablando");
    if (audio?.base64) {
      try {
        const buffer = await this.contexto.decodeAudioData(bytesDeBase64(audio.base64).buffer);
        await new Promise((fin) => {
          const s = this.contexto.createBufferSource();
          s.buffer = buffer;
          s.connect(this.contexto.destination);
          s.onended = fin;
          this.sonando = s;
          s.start();
        });
        this.sonando = null;
        return;
      } catch (e) {
        console.warn("No se pudo reproducir la voz de Noa:", e);
      }
    }
    if (this.o.vozDelNavegador && "speechSynthesis" in window) {
      await new Promise((fin) => {
        const u = new SpeechSynthesisUtterance(texto.replace(/\[[^\]]*\]/g, ""));
        u.lang = "es-ES";
        u.rate = 0.9 * (this.voz?.velocidad || 1);
        u.onend = u.onerror = fin;
        speechSynthesis.speak(u);
      });
    }
  }

  /** La persona empieza a hablar: Noa se calla (por si acaso; normalmente no escucha mientras habla). */
  callarse() {
    try { this.sonando?.stop(); } catch { /* ya parado */ }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  }

  // ---------- Lo que puede hacer la pantalla ----------

  /** Lo que escribe la persona (o un mensaje de la app que empieza por "[Willo]"). Noa contesta. */
  enviarTexto(texto) {
    this.micro?.escuchar(false);
    this.callarse();
    return this.enCola(async () => {
      if (this.o.canal !== "texto") this.o.alMensajeEnviado?.({ texto });
      return this.turno({ texto });
    });
  }

  /** Un dato para Noa que no necesita respuesta. */
  enviarContexto(contexto) {
    return this.enCola(() => this.peticion(`/${this.sesion}/turnos`, { contexto, voz: false }).then(() => {}));
  }

  silenciar(si) {
    if (this.micro) this.micro.silenciado = !!si;
  }

  async terminar() {
    if (this.cerrada) return;
    this.cerrada = true;
    this.callarse();
    this.micro?.cerrar();
    this.contexto?.close().catch(() => {});
    if (this.sesion) this.peticion(`/${this.sesion}`, null, "DELETE").catch(() => {});
  }
}

/**
 * Misma forma que `Conversation` de @elevenlabs/client (lo que usaba la demo), para cambiar de proveedor
 * sin reescribir las pantallas: startSession, endSession, setMicMuted, sendUserMessage, sendContextualUpdate.
 */
export const Conversation = {
  async startSession(o) {
    let c = null;
    const conv = await Conversacion.iniciar({
      api: o.api, persona: o.persona, token: o.token,
      nombre: o.dynamicVariables?.nombre,
      saludo: o.overrides?.agent?.firstMessage !== "",
      voz: { voz: o.voz || "femenina", velocidad: o.overrides?.tts?.speed || 1 },
      herramientas: o.clientTools || {},
      alMensaje: ({ fuente, texto }) => o.onMessage?.({ source: fuente === "persona" ? "user" : "ai", message: texto }),
      alCambiarModo: ({ modo }) => o.onModeChange?.({ mode: { escuchando: "listening", hablando: "speaking", pensando: "thinking" }[modo] }),
      alTerminar: () => o.onDisconnect?.(),
      alError: (e) => o.onError?.(e),
    });
    c = conv;
    return {
      endSession: () => c.terminar(),
      setMicMuted: (si) => c.silenciar(si),
      sendUserMessage: (t) => { c.enviarTexto(t); },
      sendContextualUpdate: (t) => { c.enviarContexto(t); },
      conversacion: c,
    };
  },
};
