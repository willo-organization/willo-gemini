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
//     alHerramienta: ({ nombre, args, resultado }) => {}, // lo que ha consultado Noa (para pintar la pantalla)
//     alCambiarModo: ({ modo }) => {},                   // "escuchando" | "pensando" | "hablando"
//     alNivel: (nivel) => {},                            // volumen del micro, de 0 a 1 (para animar)
//     alSinVoz: ({ texto }) => {},                        // una respuesta sin voz de Gemini (límite): la dice la voz del dispositivo
//     alTerminar: () => {},
//   });
//   noa.enviarTexto("¿Cuánto me queda?");  noa.interrumpir();  noa.silenciar(true);  await noa.terminar();
//
// Manos libres: escucha, detecta cuándo la persona deja de hablar y manda la frase. La respuesta llega
// en directo: la voz de Noa empieza a sonar en cuanto está la primera frase. Si la persona habla mientras
// Noa habla (o mientras piensa), Noa se calla y la escucha. También se la puede cortar con un toque (interrumpir).
// Si la red falla, reintenta; si la conversación caducó, abre otra sin que se note.
// Para que no haya silencios mientras piensa, dice una frase corta de espera con su propia voz ("Un momento.").
// También exporta `Conversation`, con la misma forma que el SDK de ElevenLabs que usaba la demo.

const MUESTRAS_SALIDA = 16000;      // el audio va a Gemini en WAV de 16 kHz (pesa poco y se entiende bien)
const SILENCIO_FIN_MS = 750;        // tanto silencio después de hablar = ha terminado la frase
const HABLA_MINIMA_MS = 280;        // menos que esto es un ruido, no una frase
const FRASE_MAXIMA_MS = 15000;      // nadie habla 15 segundos seguidos a Noa: se manda lo que haya
const PRE_ROLL_MS = 350;            // lo de justo antes de detectar la voz (para no comerse la primera sílaba)
const CORTAR_MS = 260;              // voz seguida y fuerte mientras Noa habla = la persona quiere hablar
const ESPERA_RESPUESTA_MS = 25000;  // sin noticias del servidor en este tiempo, se da por perdido
const MULETILLA_MS = 300;           // si a los 300 ms no ha empezado a hablar, dice "Un momento." (con su voz) mientras piensa

const base64DeBytes = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const bytesDeBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const conTiempo = (senal, ms) => (senal && AbortSignal.any ? AbortSignal.any([senal, AbortSignal.timeout(ms)]) : senal || AbortSignal.timeout(ms));

/** Float32 a cualquier frecuencia -> WAV mono de 16 bits a 16 kHz (media de las muestras de cada hueco). */
function wav(trozos, frecuencia) {
  const total = trozos.reduce((s, t) => s + t.length, 0);
  const ratio = frecuencia / MUESTRAS_SALIDA;
  const n = Math.floor(total / ratio);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const txt = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
  txt(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); txt(8, "WAVE"); txt(12, "fmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, MUESTRAS_SALIDA, true); v.setUint32(28, MUESTRAS_SALIDA * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); txt(36, "data"); v.setUint32(40, n * 2, true);
  let i = 0, suma = 0, cuenta = 0, k = 0, limite = ratio;
  for (const t of trozos) {
    for (let j = 0; j < t.length; j++, k++) {
      suma += t[j]; cuenta++;
      if (k + 1 >= limite && i < n) {
        const x = Math.max(-1, Math.min(1, suma / cuenta));
        v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
        i++; suma = 0; cuenta = 0; limite = (i + 1) * ratio;
      }
    }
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

/**
 * Micrófono con detección de voz. Tres modos:
 *  - "escuchar": espera a que la persona hable y, cuando termina la frase, llama a alFrase(wav).
 *  - "vigilar":  Noa está hablando o pensando. Si la persona habla fuerte un rato, llama a alCortar() y pasa a grabar.
 *  - "nada":     no hace caso a lo que oye.
 */
class Microfono {
  constructor({ alFrase, alCortar, alNivel }) {
    this.alFrase = alFrase;
    this.alCortar = alCortar;
    this.alNivel = alNivel;
    this.modo = "nada";
    this.silenciado = false;
    this.ruido = 0.006;   // ruido de fondo, se aprende
    this.eco = 0;         // lo que entra por el micro de la propia voz de Noa, se aprende mientras habla
    this.ultimoNivel = 0;
  }

  async abrir(contexto) {
    this.contexto = contexto;
    this.flujo = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    this.fuente = contexto.createMediaStreamSource(this.flujo);
    if (contexto.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      const url = URL.createObjectURL(new Blob([CODIGO_CAPTURA], { type: "application/javascript" }));
      try { await contexto.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      this.nodo = new AudioWorkletNode(contexto, "noa-captura");
      this.nodo.port.onmessage = (e) => this.trozo(e.data);
    } else {
      this.nodo = contexto.createScriptProcessor(2048, 1, 1);
      this.nodo.onaudioprocess = (e) => this.trozo(new Float32Array(e.inputBuffer.getChannelData(0)));
    }
    this.fuente.connect(this.nodo);
    // El nodo tiene que llegar a la salida para que el navegador lo haga funcionar (sin volumen: no se oye).
    this.mudo = contexto.createGain();
    this.mudo.gain.value = 0;
    this.nodo.connect(this.mudo).connect(contexto.destination);
    this.reiniciar();
  }

  reiniciar() {
    this.antes = [];      // pre-roll
    this.frase = null;    // trozos de la frase en curso
    this.msVoz = 0;
    this.msSilencio = 0;
    this.msFrase = 0;
    this.msModo = 0;
  }

  poner(modo) {
    if (modo === this.modo) return;
    const grabando = this.frase && modo === "escuchar"; // ha cortado a Noa: sigue con la misma frase
    this.modo = modo;
    if (!grabando) this.reiniciar();
  }

  trozo(datos) {
    if (this.modo === "nada" || this.silenciado) return;
    const sr = this.contexto.sampleRate;
    const ms = (datos.length / sr) * 1000;
    let suma = 0;
    for (let i = 0; i < datos.length; i++) suma += datos[i] * datos[i];
    const rms = Math.sqrt(suma / datos.length);
    this.msModo += ms;
    const ahora = performance.now();
    if (this.alNivel && ahora - this.ultimoNivel > 80) { this.ultimoNivel = ahora; this.alNivel(Math.min(1, rms * 8)); }

    if (this.modo === "vigilar") {
      this.guardarAntes(datos);
      // Los primeros 400 ms se aprende cuánto se cuela la voz de Noa; para cortarla hace falta bastante más que eso.
      if (this.msModo < 400) { this.eco = Math.max(this.eco * 0.95, rms); return; }
      this.eco = Math.max(this.eco * 0.999, Math.min(rms, this.eco * 1.5));
      const umbral = Math.max(0.045, this.eco * 2.5, this.ruido * 5);
      if (rms > umbral) {
        this.msVoz += ms;
        if (this.msVoz >= CORTAR_MS) {
          this.frase = [...this.antes];
          this.antes = [];
          this.msFrase = this.msVoz;
          this.msSilencio = 0;
          this.modo = "escuchar";
          this.alCortar?.();
        }
      } else this.msVoz = Math.max(0, this.msVoz - ms / 2);
      return;
    }

    const umbral = Math.max(0.012, this.ruido * 3);
    const hayVoz = rms > umbral;
    if (!this.frase) {
      if (!hayVoz) this.ruido = this.ruido * 0.97 + rms * 0.03; // el ruido de fondo se aprende mientras nadie habla
      this.guardarAntes(datos);
      if (hayVoz) {
        this.msVoz += ms;
        if (this.msVoz >= 60) {
          this.frase = [...this.antes];
          this.antes = [];
          this.msFrase = 0;
          this.msSilencio = 0;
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
        this.modo = "nada"; // hasta que Noa conteste
        this.alFrase(wav(frase, sr));
      }
    }
  }

  guardarAntes(datos) {
    this.antes.push(datos);
    let total = this.antes.reduce((s, t) => s + t.length, 0);
    const max = (PRE_ROLL_MS / 1000) * this.contexto.sampleRate;
    while (total > max && this.antes.length > 1) total -= this.antes.shift().length;
  }

  cerrar() {
    this.modo = "nada";
    try { this.fuente?.disconnect(); this.nodo?.disconnect(); this.mudo?.disconnect(); } catch { /* ya cerrado */ }
    this.flujo?.getTracks().forEach((t) => t.stop());
  }
}

/** Reproduce la voz de Noa según llega, trozo a trozo, sin huecos entre trozos. */
class Altavoz {
  constructor(contexto) {
    this.contexto = contexto;
    this.salida = contexto.createGain();
    this.salida.connect(contexto.destination);
    this.fin = 0;
    this.fuentes = new Set();
    this.cola = Promise.resolve(); // los WAV se decodifican en orden
    this.esperando = [];
  }

  get sonando() {
    return this.fuentes.size > 0;
  }

  programar(buffer) {
    const empieza = Math.max(this.contexto.currentTime + 0.03, this.fin);
    const s = this.contexto.createBufferSource();
    s.buffer = buffer;
    s.connect(this.salida);
    s.onended = () => {
      this.fuentes.delete(s);
      if (!this.fuentes.size) this.avisar();
    };
    this.fuentes.add(s);
    s.start(empieza);
    this.fin = empieza + buffer.duration;
  }

  avisar() {
    const e = this.esperando;
    this.esperando = [];
    e.forEach((r) => r());
  }

  pcm(base64, frecuencia) {
    const bytes = bytesDeBase64(base64);
    const n = bytes.length >> 1;
    if (!n) return;
    const v = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const buffer = this.contexto.createBuffer(1, n, frecuencia || 24000);
    const canal = buffer.getChannelData(0);
    for (let i = 0; i < n; i++) canal[i] = v.getInt16(i * 2, true) / 0x8000;
    this.cola = this.cola.then(() => this.programar(buffer));
  }

  wav(base64) {
    const bytes = bytesDeBase64(base64);
    const decodificado = this.contexto.decodeAudioData(bytes.buffer);
    this.cola = this.cola.then(async () => {
      try { this.programar(await decodificado); } catch (e) { console.warn("Noa: audio roto", e); }
    });
  }

  /** Un audio ya preparado (una frase de espera): suena al momento, o detrás de lo que esté sonando. */
  buffer(b) {
    this.cola = this.cola.then(() => this.programar(b));
  }

  /** Cuando acabe de sonar todo lo que hay programado. */
  async terminado() {
    await this.cola;
    if (!this.fuentes.size) return;
    await new Promise((r) => this.esperando.push(r));
  }

  parar() {
    for (const s of this.fuentes) { try { s.stop(); } catch { /* ya parada */ } }
    this.fuentes.clear();
    this.fin = 0;
    this.cola = Promise.resolve();
    this.avisar();
  }
}

/** Lee una respuesta NDJSON y da cada evento según llega. Si el servidor se calla demasiado, falla. */
async function* lineas(respuesta) {
  const lector = respuesta.body.pipeThrough(new TextDecoderStream()).getReader();
  let resto = "";
  try {
    while (true) {
      let vigilante;
      const tiempo = new Promise((_, no) => { vigilante = setTimeout(() => no(new Error("Noa tarda demasiado. Prueba otra vez.")), ESPERA_RESPUESTA_MS); });
      const { value, done } = await Promise.race([lector.read(), tiempo]).finally(() => clearTimeout(vigilante));
      if (value) resto += value;
      let i;
      while ((i = resto.indexOf("\n")) >= 0) {
        const linea = resto.slice(0, i).trim();
        resto = resto.slice(i + 1);
        if (linea) yield JSON.parse(linea);
      }
      if (done) break;
    }
  } finally {
    lector.cancel().catch(() => {});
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
    this.o = { saludo: true, manosLibres: true, vozDelNavegador: true, interrumpirHablando: true, muletillas: true, canal: "voz", ...o };
    this.api = String(o.api || "/api").replace(/\/$/, "");
    this.herramientas = o.herramientas || {};
    this.cerrada = false;
    this.modo = null;
    this.cola = Promise.resolve();
    this.interrumpida = false;
    this.turnoActual = null; // AbortController del turno en curso
    this.muletillas = [];    // frases de espera ya decodificadas
    this.ultimaMuletilla = -1;
  }

  get voz() {
    return this.o.voz === false ? false : { voz: "femenina", velocidad: 1, ...(this.o.voz || {}) };
  }

  /** Una petición a la API de Noa. Reintenta una vez si la red falla o el servidor está saturado. */
  async peticion(ruta, cuerpo, { metodo = "POST", senal, reintentar = true } = {}) {
    const cabeceras = { "Content-Type": "application/json" };
    if (this.o.token) cabeceras.Authorization = `Bearer ${this.o.token}`;
    const url = `${this.api}/personas/${encodeURIComponent(this.o.persona)}/noa/sesiones${ruta}`;
    for (let intento = 0; ; intento++) {
      let r;
      try {
        r = await fetch(url, { method: metodo, headers: cabeceras, body: cuerpo ? JSON.stringify(cuerpo) : undefined,
                               signal: conTiempo(senal, ESPERA_RESPUESTA_MS) });
      } catch (e) {
        if (senal?.aborted) throw e;
        if (!reintentar || intento > 0) throw Object.assign(new Error("Sin conexión. Prueba otra vez."), { causa: e });
        await esperar(600); // la red ha fallado un momento
        continue;
      }
      if (r.ok) return r;
      const datos = await r.json().catch(() => ({}));
      if (reintentar && intento === 0 && [502, 503, 504].includes(r.status)) { await esperar(600); continue; }
      throw Object.assign(new Error(datos.texto_lectura_facil || (typeof datos.detail === "string" ? datos.detail : `Noa respondió ${r.status}`)),
                          { status: r.status, paraLeer: datos.texto_lectura_facil });
    }
  }

  cambiarModo(modo) {
    if (this.modo === modo) return;
    this.modo = modo;
    this.o.alCambiarModo?.({ modo });
  }

  async abrir() {
    const Contexto = window.AudioContext || window.webkitAudioContext;
    this.contexto = new Contexto({ latencyHint: "interactive" });
    if (this.contexto.state === "suspended") await this.contexto.resume().catch(() => {});
    this.altavoz = new Altavoz(this.contexto);
    // El micro y la conversación se abren a la vez: una espera menos.
    const sesion = this.crearSesion(this.o.saludo);
    if (this.o.manosLibres) {
      this.micro = new Microfono({
        alFrase: (bytes) => this.enCola(() => this.turno({ audio: { mime: "audio/wav", base64: base64DeBytes(bytes) } })),
        alCortar: () => this.cortar(true),
        alNivel: this.o.alNivel,
      });
      try {
        await this.micro.abrir(this.contexto);
      } catch (e) {
        sesion.then(() => this.terminar(), () => this.terminar());
        throw e;
      }
    }
    let r;
    try {
      r = await sesion;
    } catch (e) {
      await this.terminar();
      throw e;
    }
    this.enCola(() => this.manejarSimple(r));
    if (this.o.muletillas && this.voz) this.cargarMuletillas();
  }

  /** Baja las frases de espera ("Un momento.") con la voz de Noa y las deja listas para sonar al instante. */
  async cargarMuletillas() {
    try {
      const cabeceras = this.o.token ? { Authorization: `Bearer ${this.o.token}` } : {};
      const r = await fetch(`${this.api}/voz/muletillas?voz=${encodeURIComponent(this.voz.voz)}`, { headers: cabeceras, signal: AbortSignal.timeout(20000) });
      if (!r.ok) return;
      for (const m of await r.json()) {
        const bytes = bytesDeBase64(m.base64);
        this.muletillas.push(await this.contexto.decodeAudioData(bytes.buffer));
      }
    } catch { /* sin frases de espera: no pasa nada */ }
  }

  /** Una frase de espera distinta de la última. */
  muletilla() {
    const n = this.muletillas.length;
    if (!n) return null;
    let i = Math.floor(Math.random() * n);
    if (n > 1 && i === this.ultimaMuletilla) i = (i + 1) % n;
    this.ultimaMuletilla = i;
    return this.muletillas[i];
  }

  async crearSesion(saludo) {
    const r = await (await this.peticion("", {
      canal: this.o.canal, nombre: this.o.nombre, saludo, voz: this.voz, herramientas_cliente: Object.keys(this.herramientas),
    })).json();
    this.sesion = r.sesion_id;
    return r;
  }

  /** Todo pasa en orden: nunca dos turnos a la vez. */
  enCola(f) {
    this.cola = this.cola.then(f).catch((e) => this.fallo(e));
    return this.cola;
  }

  async fallo(e) {
    if (this.cerrada || e?.name === "AbortError") return;
    console.warn("Noa:", e);
    this.o.alError?.(e);
    // Si el servidor trae una frase para la persona (por ejemplo, "espera un momento"), se dice.
    if (e?.paraLeer) await this.decirConNavegador(e.paraLeer);
    this.escuchar();
  }

  /** El saludo: texto y, si hay, su voz en WAV. */
  async manejarSimple(r) {
    if (this.cerrada) return;
    if (r.texto) {
      this.o.alMensaje?.({ fuente: "noa", texto: r.texto });
      if (r.audio?.base64) {
        this.empezarAHablar();
        this.altavoz.wav(r.audio.base64);
        await this.altavoz.terminado();
      } else await this.decirConNavegador(r.texto);
    }
    if (!this.turnoActual) this.escuchar();
  }

  /** Un turno en directo: la respuesta va llegando y sonando a la vez. */
  async turno(cuerpo, { recuperar = true } = {}) {
    if (this.cerrada) return;
    const control = new AbortController();
    this.turnoActual = control;
    this.cambiarModo("pensando");
    this.micro?.poner(this.o.interrumpirHablando ? "vigilar" : "nada");
    const interrumpido = this.interrumpida;
    this.interrumpida = false;
    // Mientras piensa: si a los 300 ms no ha empezado a hablar, una frase de espera con su voz. Lo de verdad suena detrás.
    let haHablado = false;
    const espera = cuerpo.resultados || !this.o.muletillas ? null : setTimeout(() => {
      const b = !haHablado && !control.signal.aborted && !this.cerrada && !this.altavoz.sonando ? this.muletilla() : null;
      if (b) { haHablado = true; this.empezarAHablar(); this.altavoz.buffer(b); }
    }, MULETILLA_MS);
    const callarEspera = () => clearTimeout(espera);
    control.signal.addEventListener("abort", callarEspera);
    let respuesta;
    try {
      respuesta = await this.peticion(`/${this.sesion}/turnos`, { ...cuerpo, stream: true, voz: this.voz, interrumpido }, { senal: control.signal });
    } catch (e) {
      callarEspera();
      if (control.signal.aborted) return;
      // La conversación caducó (horas sin hablar): se abre otra y se repite el turno, sin que se note.
      if (e.status === 404 && recuperar && !cuerpo.resultados) {
        await this.crearSesion(false);
        return this.turno(cuerpo, { recuperar: false });
      }
      throw e;
    }

    let fin = null;
    const sinVoz = [];
    try {
      for await (const e of lineas(respuesta)) {
        if (control.signal.aborted || this.cerrada) return;
        switch (e.tipo) {
          case "oido":
            this.o.alMensaje?.({ fuente: "persona", texto: e.texto });
            break;
          case "texto":
            this.o.alMensaje?.({ fuente: "noa", texto: e.texto });
            break;
          case "herramienta":
            try { this.o.alHerramienta?.(e); } catch (err) { console.warn("Noa: alHerramienta", err); }
            break;
          case "audio":
            haHablado = true;
            callarEspera();
            this.empezarAHablar();
            if (e.formato === "pcm16") this.altavoz.pcm(e.base64, e.frecuencia);
            else this.altavoz.wav(e.base64);
            break;
          case "sin_voz":
            haHablado = true;
            callarEspera();
            sinVoz.push(e.texto);
            try { this.o.alSinVoz?.({ texto: e.texto }); } catch { /* la pantalla no debe romper la conversación */ }
            break;
          case "error":
            throw Object.assign(new Error(e.detail || "Noa no ha podido contestar"), { status: e.status });
          case "fin":
            fin = e;
            break;
        }
      }
    } catch (e) {
      if (control.signal.aborted) return; // la persona ha cortado: ya se está grabando lo nuevo
      throw e;
    }
    callarEspera();
    if (!fin || this.cerrada || control.signal.aborted) return;
    // Era ruido, no una frase: a seguir escuchando.
    if (cuerpo.audio && !fin.oido) return this.escuchar();

    // Herramientas de la pantalla: se ejecutan mientras Noa habla, y el turno sigue con su resultado.
    if (fin.llamadas_cliente?.length) {
      const resultados = await Promise.all(fin.llamadas_cliente.map(async (ll) => {
        const f = this.herramientas[ll.nombre];
        try {
          return { id: ll.id, resultado: f ? await f(ll.args || {}) : { error: "La pantalla no sabe hacer esto" } };
        } catch (err) {
          return { id: ll.id, resultado: { error: String(err?.message || err) } };
        }
      }));
      if (this.cerrada || control.signal.aborted) return;
      return this.turno({ resultados });
    }

    await this.altavoz.terminado();
    for (const t of sinVoz) await this.decirConNavegador(t);
    if (control.signal.aborted || this.cerrada) return;
    if (fin.fin) {
      await this.terminar();
      this.o.alTerminar?.();
      return;
    }
    this.escuchar();
  }

  empezarAHablar() {
    this.cambiarModo("hablando");
    this.micro?.poner(this.o.interrumpirHablando ? "vigilar" : "nada");
  }

  escuchar() {
    if (this.cerrada) return;
    this.turnoActual = null;
    this.cambiarModo("escuchando");
    this.micro?.poner("escuchar");
  }

  /** Voz del dispositivo, si Gemini no ha dado audio. */
  async decirConNavegador(texto) {
    if (!this.o.vozDelNavegador || !("speechSynthesis" in window) || !texto) return;
    this.empezarAHablar();
    await new Promise((fin) => {
      const u = new SpeechSynthesisUtterance(texto.replace(/\[[^\]]*\]/g, ""));
      u.lang = "es-ES";
      u.rate = 0.9 * (this.voz?.velocidad || 1);
      u.onend = u.onerror = fin;
      speechSynthesis.speak(u);
    });
  }

  /** Noa se calla. Si `yaHabla`, es porque la persona ya ha empezado a hablar (el micro sigue grabando). */
  cortar(yaHabla) {
    const habiaAlgo = this.altavoz?.sonando || this.turnoActual || ("speechSynthesis" in window && speechSynthesis.speaking);
    this.altavoz?.parar();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.turnoActual?.abort();
    this.turnoActual = null;
    if (habiaAlgo) this.interrumpida = true;
    // El turno cortado termina solo, sin hacer nada; lo siguiente entra detrás en la cola.
    if (yaHabla) this.cambiarModo("escuchando");
    else this.escuchar();
  }

  // ---------- Lo que puede hacer la pantalla ----------

  /** Cortar a Noa (por ejemplo, con un toque en la pantalla) y escuchar. */
  interrumpir() {
    if (!this.cerrada) this.cortar(false);
  }

  /** Lo que escribe la persona (o un mensaje de la app que empieza por "[Willo]"). Noa contesta. */
  enviarTexto(texto) {
    if (this.modo === "hablando" || this.turnoActual) this.cortar(true);
    this.micro?.poner("nada");
    return this.enCola(() => this.turno({ texto }));
  }

  /** Un dato para Noa que no necesita respuesta. */
  enviarContexto(contexto) {
    return this.enCola(async () => {
      const r = await this.peticion(`/${this.sesion}/turnos`, { contexto, voz: false });
      await r.body?.cancel();
    });
  }

  silenciar(si) {
    if (this.micro) this.micro.silenciado = !!si;
  }

  async terminar() {
    if (this.cerrada) return;
    this.cerrada = true;
    this.turnoActual?.abort();
    this.altavoz?.parar();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.micro?.cerrar();
    this.contexto?.close().catch(() => {});
    if (this.sesion) this.peticion(`/${this.sesion}`, null, { metodo: "DELETE", reintentar: false }).catch(() => {});
  }
}

/**
 * Misma forma que `Conversation` de @elevenlabs/client (lo que usaba la demo), para cambiar de proveedor
 * sin reescribir las pantallas: startSession, endSession, setMicMuted, sendUserMessage, sendContextualUpdate.
 * Extras de Noa: onHerramienta, onLevel, onSinVoz, interrupt().
 */
export const Conversation = {
  async startSession(o) {
    const c = await Conversacion.iniciar({
      api: o.api, persona: o.persona, token: o.token,
      nombre: o.dynamicVariables?.nombre,
      saludo: o.overrides?.agent?.firstMessage !== "",
      voz: { voz: o.voz || "femenina", velocidad: o.overrides?.tts?.speed || 1 },
      herramientas: o.clientTools || {},
      alMensaje: ({ fuente, texto }) => o.onMessage?.({ source: fuente === "persona" ? "user" : "ai", message: texto }),
      alHerramienta: (e) => o.onHerramienta?.(e),
      alCambiarModo: ({ modo }) => o.onModeChange?.({ mode: { escuchando: "listening", hablando: "speaking", pensando: "thinking" }[modo] }),
      alNivel: o.onLevel,
      alSinVoz: (e) => o.onSinVoz?.(e),
      alTerminar: () => o.onDisconnect?.(),
      alError: (e) => o.onError?.(e),
    });
    return {
      endSession: () => c.terminar(),
      setMicMuted: (si) => c.silenciar(si),
      sendUserMessage: (t) => { c.enviarTexto(t); },
      sendContextualUpdate: (t) => { c.enviarContexto(t); },
      interrupt: () => c.interrumpir(),
      get mode() { return c.modo; },
      conversacion: c,
    };
  },
};
