/**
 * Durable Object de un banco: guarda los datos de sus personas, las conversaciones con Noa y la voz ya generada.
 *
 * Hay uno por banco (idFromName(banco)): los datos de un banco nunca se mezclan con los de otro,
 * y todas las pantallas (el móvil de Javi, el de Ana, la app del banco) ven siempre lo mismo.
 * Las peticiones de un banco se atienden aquí con su estado en memoria; después de cada cambio
 * se guarda en el almacenamiento SQLite del Durable Object.
 */

import { DurableObject } from "cloudflare:workers";
import { type AlmacenSesiones, crearApi } from "./api";
import { banco as configBanco } from "./bancos/config";
import type { Entorno } from "./entorno";
import { fijarMensajero } from "./nucleo/avisos";
import { Estado } from "./nucleo/estado";
import { fijarHoy } from "./nucleo/fecha";
import type { Miembro, Persona } from "./nucleo/tipos";
import type { Sesion } from "./noa/agente";
import { ElevenLabs } from "./noa/elevenlabs";
import { Gemini } from "./noa/gemini";
import type { CacheVoz } from "./noa/locutor";

/** Una conversación sin tocar en 6 horas se borra. */
const VIDA_SESION = 6 * 3600 * 1000;
/** Frases con voz guardadas (las más usadas se quedan). */
const MAX_VOCES = 300;
/** Las que se tienen a mano en memoria, para no leer del almacenamiento. */
const VOCES_EN_MEMORIA = 40;
/** Usos de la IA al día en un banco público (la demo) si no se dice otra cosa en WILLO_LIMITE_DIARIO_IA. */
const LIMITE_DIARIO_PUBLICO = 4000;

/** Los avisos al círculo salen también por Telegram si está configurado. Una sola función para todos los bancos. */
function mensajeroTelegram(env: Entorno) {
  return (m: Miembro, texto: string) => {
    const token = env.TELEGRAM_BOT_TOKEN;
    const chat = m.telegram_chat_id || env.TELEGRAM_CHAT_ID_DEMO;
    if (!token || !chat) return;
    // Sin esperar: un fallo de Telegram no debe frenar ni romper nada.
    fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: texto }),
      signal: AbortSignal.timeout(8000),
    }).catch((e) => console.warn("Telegram falló:", e));
  };
}

export class BancoDO extends DurableObject<Entorno> {
  private estado?: Estado;
  private api?: { fetch: (r: Request) => Response | Promise<Response> };
  private preparando?: Promise<void>;
  private sesiones = new Map<string, Sesion>();
  private voces = new Map<string, Uint8Array>();
  private indiceVoces?: Record<string, number>;
  private usosIA = { dia: "", n: 0 };

  /** Carga el banco una sola vez, aunque lleguen varias peticiones a la vez al despertar. */
  private preparar(bancoId: string): Promise<void> {
    this.preparando ??= this.cargar(bancoId).catch((e) => {
      this.preparando = undefined; // que lo intente la próxima petición
      throw e;
    });
    return this.preparando;
  }

  private async cargar(bancoId: string): Promise<void> {
    const banco = configBanco(bancoId);
    if (!banco) throw new Error(`Banco desconocido: ${bancoId}`);
    fijarHoy(this.env.WILLO_HOY);
    fijarMensajero(mensajeroTelegram(this.env));

    const guardado = await this.ctx.storage.get<Record<string, Persona>>("personas");
    const estado = new Estado(banco.semilla, guardado);
    // Con la fecha fija de la demo, unos datos guardados de otro "hoy" se rehacen.
    if (guardado && (await this.ctx.storage.get<string>("hoy")) !== (this.env.WILLO_HOY ?? "")) estado.reset();
    this.estado = estado;
    this.usosIA = (await this.ctx.storage.get<{ dia: string; n: number }>("usos-ia")) ?? { dia: "", n: 0 };

    const gemini = new Gemini({ clave: this.env.GEMINI_API_KEY, modelo: this.env.GEMINI_MODELO, modeloVoz: this.env.GEMINI_MODELO_VOZ, modeloVozReserva: this.env.GEMINI_MODELO_VOZ_RESERVA,
                                modeloDocumentos: this.env.GEMINI_MODELO_DOCUMENTOS, base: this.env.GEMINI_API_BASE });
    const env = this.env as unknown as Record<string, string | undefined>;
    const limite = Number(this.env.WILLO_LIMITE_DIARIO_IA) || (banco.publico ? LIMITE_DIARIO_PUBLICO : 0);

    const eleven = new ElevenLabs({ clave: this.env.ELEVENLABS_API_KEY, modelo: this.env.ELEVENLABS_TTS_MODEL, agente: this.env.ELEVENLABS_AGENT_ID });
    // Las voces de ElevenLabs se pueden cambiar sin tocar el código (como en la demo de siempre).
    const voces = { ...banco.voces, elevenlabs: { femenina: this.env.ELEVENLABS_VOICE_ID || banco.voces.elevenlabs.femenina,
                                                  masculina: this.env.ELEVENLABS_VOICE_ID_MASCULINA || banco.voces.elevenlabs.masculina } };
    const ordenVoz = (this.env.VOZ_MOTORES ?? "").split(",").map((x) => x.trim()).filter((x): x is "gemini" | "elevenlabs" => x === "gemini" || x === "elevenlabs");

    this.api = crearApi({
      estado, banco: { ...banco, voces }, gemini, eleven, ordenVoz, sesiones: this.almacenSesiones(), cacheVoz: this.cacheVoz(), permitirReset: banco.publico,
      telefono: (id) => env[`WILLO_TELEFONO_${id.toUpperCase()}`],
      guardarEstado: () => this.guardar(),
      gastarIA: async () => this.gastarIA(limite),
      esperar: (p) => this.ctx.waitUntil(p),
    });
  }

  private almacenSesiones(): AlmacenSesiones {
    return {
      leer: async (id) => {
        const s = this.sesiones.get(id) ?? (await this.ctx.storage.get<Sesion>(`sesion:${id}`));
        if (!s || Date.now() - s.actualizada > VIDA_SESION) return undefined;
        this.sesiones.set(id, s);
        return s;
      },
      guardar: async (s) => {
        this.sesiones.set(s.id, s);
        await this.ctx.storage.put(`sesion:${s.id}`, s);
        if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + VIDA_SESION);
      },
      borrar: async (id) => {
        this.sesiones.delete(id);
        await this.ctx.storage.delete(`sesion:${id}`);
      },
    };
  }

  /** Voz ya generada, por frase y voz. En memoria las últimas; en el almacenamiento, las 300 más recientes. */
  private cacheVoz(): CacheVoz {
    const indice = async () => (this.indiceVoces ??= (await this.ctx.storage.get<Record<string, number>>("voces-indice")) ?? {});
    return {
      leer: async (clave) => {
        const wav = this.voces.get(clave) ?? (await this.ctx.storage.get<Uint8Array>(`voz:${clave}`));
        if (!wav) return undefined;
        this.recordar(clave, wav);
        (await indice())[clave] = Date.now();
        return wav;
      },
      guardar: async (clave, wav) => {
        if (wav.byteLength > 1_500_000) return; // una frase muy larga no se guarda
        this.recordar(clave, wav);
        const i = await indice();
        i[clave] = Date.now();
        const sobran = Object.entries(i).sort((a, b) => a[1] - b[1]).slice(0, Math.max(0, Object.keys(i).length - MAX_VOCES)).map(([k]) => k);
        for (const k of sobran) delete i[k];
        await this.ctx.storage.put({ [`voz:${clave}`]: wav, "voces-indice": i });
        if (sobran.length) await this.ctx.storage.delete(sobran.map((k) => `voz:${k}`));
      },
    };
  }

  private recordar(clave: string, wav: Uint8Array) {
    this.voces.delete(clave);
    this.voces.set(clave, wav);
    while (this.voces.size > VOCES_EN_MEMORIA) this.voces.delete(this.voces.keys().next().value!);
  }

  /** Tope de usos de la IA al día (cuenta el día de verdad, no el de la demo). 0 = sin tope. */
  private async gastarIA(limite: number): Promise<boolean> {
    const dia = new Date().toISOString().slice(0, 10);
    if (this.usosIA.dia !== dia) this.usosIA = { dia, n: 0 };
    if (limite && this.usosIA.n >= limite) return false;
    this.usosIA.n++;
    await this.ctx.storage.put("usos-ia", this.usosIA);
    return true;
  }

  async fetch(request: Request): Promise<Response> {
    await this.preparar(request.headers.get("x-willo-banco") ?? "");
    fijarHoy(this.env.WILLO_HOY);
    const r = await this.api!.fetch(request);
    if (request.method !== "GET" && request.method !== "HEAD") await this.guardar();
    return r;
  }

  private async guardar() {
    if (!this.estado) return;
    await this.ctx.storage.put({ personas: this.estado.personas, hoy: this.env.WILLO_HOY ?? "" });
  }

  /** Limpieza: borra las conversaciones viejas. */
  async alarm(): Promise<void> {
    const todas = await this.ctx.storage.list<Sesion>({ prefix: "sesion:" });
    const viejas = [...todas].filter(([, s]) => Date.now() - s.actualizada > VIDA_SESION).map(([k]) => k);
    for (let i = 0; i < viejas.length; i += 128) await this.ctx.storage.delete(viejas.slice(i, i + 128));
    for (const k of viejas) this.sesiones.delete(k.slice("sesion:".length));
    if (todas.size > viejas.length) await this.ctx.storage.setAlarm(Date.now() + VIDA_SESION);
  }
}
