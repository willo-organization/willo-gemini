/**
 * Durable Object de un banco: guarda los datos de sus personas y las conversaciones con Noa.
 *
 * Hay uno por banco (idFromName(banco)): los datos de un banco nunca se mezclan con los de otro,
 * y todas las pantallas (el móvil de Javi, el de Ana, la app del banco) ven siempre lo mismo.
 * Las peticiones de un banco se atienden aquí, una detrás de otra, con su estado en memoria;
 * después de cada cambio se guarda en el almacenamiento SQLite del Durable Object.
 */

import { DurableObject } from "cloudflare:workers";
import { type AlmacenSesiones, crearApi } from "./api";
import { banco as configBanco } from "./bancos/config";
import { fijarMensajero } from "./nucleo/avisos";
import { Estado } from "./nucleo/estado";
import { fijarHoy } from "./nucleo/fecha";
import type { Persona } from "./nucleo/tipos";
import type { Sesion } from "./noa/agente";
import { Gemini } from "./noa/gemini";
import type { Entorno } from "./entorno";

/** Una conversación sin tocar en 6 horas se borra. */
const VIDA_SESION = 6 * 3600 * 1000;

export class BancoDO extends DurableObject<Entorno> {
  private estado?: Estado;
  private api?: { fetch: (r: Request) => Response | Promise<Response> };
  private sesiones = new Map<string, Sesion>();

  private async preparar(bancoId: string) {
    if (this.api) return this.api;
    const banco = configBanco(bancoId);
    if (!banco) throw new Error(`Banco desconocido: ${bancoId}`);
    fijarHoy(this.env.WILLO_HOY);
    // Los avisos al círculo salen también por Telegram si está configurado.
    fijarMensajero((m, texto) => {
      const token = this.env.TELEGRAM_BOT_TOKEN;
      const chat = m.telegram_chat_id || this.env.TELEGRAM_CHAT_ID_DEMO;
      if (!token || !chat) return;
      this.ctx.waitUntil(fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: texto }),
      }).then(() => {}, (e) => console.warn("Telegram falló:", e)));
    });

    const guardado = await this.ctx.storage.get<Record<string, Persona>>("personas");
    this.estado = new Estado(banco.semilla, guardado);
    // Con la fecha fija de la demo, unos datos guardados de otro "hoy" se rehacen.
    if (guardado && (await this.ctx.storage.get<string>("hoy")) !== (this.env.WILLO_HOY ?? "")) this.estado.reset();

    const almacen: AlmacenSesiones = {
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

    const gemini = new Gemini({ clave: this.env.GEMINI_API_KEY, modelo: this.env.GEMINI_MODELO, modeloVoz: this.env.GEMINI_MODELO_VOZ,
                                modeloDocumentos: this.env.GEMINI_MODELO_DOCUMENTOS, base: this.env.GEMINI_API_BASE });
    const env = this.env as unknown as Record<string, string | undefined>;
    this.api = crearApi({ estado: this.estado, banco, gemini, sesiones: almacen, permitirReset: banco.publico,
                          telefono: (id) => env[`WILLO_TELEFONO_${id.toUpperCase()}`] });
    return this.api;
  }

  async fetch(request: Request): Promise<Response> {
    const bancoId = request.headers.get("x-willo-banco") ?? "";
    const api = await this.preparar(bancoId);
    fijarHoy(this.env.WILLO_HOY);
    const r = await api.fetch(request);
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
    for (const k of viejas) this.sesiones.delete(k.slice(7));
    if (todas.size > viejas.length) await this.ctx.storage.setAlarm(Date.now() + VIDA_SESION);
  }
}
