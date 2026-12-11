/**
 * Herramientas de Noa (function calling de Gemini).
 *
 * - Herramientas de datos: las ejecuta el servidor con el mismo código que la API (servicio.ts).
 *   Funcionan en cualquier canal: la app del banco, un chat, una llamada de teléfono...
 * - Herramientas de pantalla (abrir_camara, responder_documento): solo existen si la app que habla
 *   con Noa dice que las sabe hacer. Las ejecuta esa app y devuelve el resultado.
 * - Una app también puede ejecutar ella misma una herramienta de datos (la demo lo hace con
 *   evaluar_compra para pintar las mismas cifras en la pantalla). Basta con nombrarla al abrir la sesión.
 */

import * as huchas from "../nucleo/huchas";
import { avisarBloqueo, FueraDeLimite } from "../nucleo/limites";
import { ErrorApi, type Persona } from "../nucleo/tipos";
import * as servicio from "../servicio";
import type { DeclaracionHerramienta } from "./gemini";

const num = (v: unknown) => Number(String(v ?? "").replace(",", "."));

export const HERRAMIENTAS_DATOS: DeclaracionHerramienta[] = [
  { name: "consultar_huchas",
    description: "Devuelve cuánto dinero le queda este mes para sus cosas (y en cada hucha) y un texto en lectura fácil." },
  { name: "pagos_del_mes",
    description: "Lista los pagos fijos del mes (alquiler, bus, luz, comida), si ya se han pagado o qué día se pagan, y un texto en lectura fácil. Willo no paga nada: los paga el banco solo." },
  { name: "evaluar_compra",
    description: "Calcula cuánto le quedaría si compra algo. No recomienda. Devuelve texto_lectura_facil para leerlo. Recuerda las compras que ya ha consultado en esta conversación y las resta primero.",
    parameters: { type: "object", required: ["importe", "concepto"], properties: {
      importe: { type: "number", description: "Precio en euros" },
      concepto: { type: "string", description: "Qué quiere comprar, con artículo. Ej: 'las zapatillas'" },
      sumar: { type: "boolean", description: "true (por defecto): esta compra va ADEMÁS de las que ya ha consultado en esta conversación. false: va EN VEZ DE ellas (cambia de idea) o repite la misma pregunta." },
    } } },
  { name: "guardar_decision",
    description: "Guarda lo que la persona ha decidido y avisa a su círculo de apoyo si ella quiere compartirlo. No paga ni apunta gastos: si decide comprar, queda en Quiero comprar y su dinero no baja.",
    parameters: { type: "object", required: ["concepto", "importe", "decision", "palabras_persona"], properties: {
      concepto: { type: "string", description: "Qué, con artículo. Ej: 'las zapatillas'" },
      importe: { type: "number", description: "Euros" },
      decision: { type: "string", enum: ["comprar", "esperar", "hablarlo"] },
      palabras_persona: { type: "string", description: "Lo que dijo, con sus palabras exactas" },
      compartir: { type: "boolean", description: "true si quiere que su círculo de apoyo lo vea" },
    } } },
  { name: "evaluar_pago",
    description: "Escudo antiestafas. Úsala siempre que hable de enviar dinero a otra persona, Bizum, códigos, premios o alguien que le pide dinero. Nunca bloquea. Si el riesgo es alto y la persona dio permiso, avisa a su círculo de apoyo y devuelve aviso_id.",
    parameters: { type: "object", required: ["destinatario", "importe", "contexto"], properties: {
      destinatario: { type: "string", description: "A quién quiere enviar el dinero" },
      importe: { type: "number", description: "Euros" },
      contexto: { type: "string", description: "Resumen de lo que ha contado: quién se lo pide, cómo, por qué" },
      telefono: { type: "string", description: "Opcional. El número de teléfono de quien le pide el dinero, si lo dice." },
    } } },
  { name: "avisar_apoyo",
    description: "Cuando la persona dice que SÍ quiere hablar con su persona de apoyo de un envío de dinero. Le avisa de que quiere hablar. Usa los mismos datos que evaluar_pago. Si ya había aviso, no crea otro.",
    parameters: { type: "object", required: ["destinatario", "importe"], properties: {
      destinatario: { type: "string", description: "El mismo que en evaluar_pago" },
      importe: { type: "number", description: "El mismo que en evaluar_pago" },
      contexto: { type: "string", description: "Lo mismo que en evaluar_pago" },
      telefono: { type: "string", description: "Opcional, como en evaluar_pago" },
    } } },
  { name: "apuntar_resultado_envio",
    description: "Cuando evaluar_pago devolvió aviso_id y la persona dice si al final envía el dinero o no. Lo apunta sin juzgar. No envía nada: Willo nunca mueve dinero.",
    parameters: { type: "object", required: ["aviso_id", "enviado"], properties: {
      aviso_id: { type: "string", description: "El aviso_id que devolvió evaluar_pago. Ej: 'av_1'" },
      enviado: { type: "boolean", description: "true si dice que lo envía, false si dice que no" },
    } } },
  { name: "crear_hucha",
    description: "Crea una hucha nueva (una meta de ahorro) vacía. Úsala cuando pida crear una hucha o ahorrar para algo. Pide el nombre y cuánto quiere juntar si no los dice.",
    parameters: { type: "object", required: ["nombre", "importe"], properties: {
      nombre: { type: "string", description: "Para qué ahorra, con sus palabras. Ej: 'una bici'" },
      importe: { type: "number", description: "Cuánto dinero quiere juntar, en euros" },
    } } },
  { name: "terminar_conversacion",
    description: "Cuelga la conversación cuando la persona dice que no necesita nada más o se despide. Llámala después de despedirte." },
];

/** Herramientas que solo puede hacer la app de la persona (tocan su pantalla). La app elige cuáles ofrece. */
export const HERRAMIENTAS_PANTALLA: DeclaracionHerramienta[] = [
  { name: "abrir_camara",
    description: "Abre en el móvil de la persona la pantalla para hacer una foto a un papel (carta, multa, factura, ticket) o un pantallazo de un mensaje. Úsala cuando quiera que leas un papel o un mensaje, o diga que quiere hacer o subir una foto. Cuando termines de hablar, se abre la cámara." },
  { name: "responder_documento",
    description: "Cuando Willo te ha pasado un documento leído y la persona contesta si está bien leído. correcto=true si dice que sí; false si dice que está mal.",
    parameters: { type: "object", required: ["correcto"], properties: {
      correcto: { type: "boolean", description: "true si dice que lo leído es correcto; false si dice que está mal" },
    } } },
];

export const DATOS = new Set(HERRAMIENTAS_DATOS.map((h) => h.name));

/** Lo que una sesión recuerda para las herramientas (por ejemplo, las compras que ya ha pensado). */
export interface MemoriaHerramientas {
  pensadas: huchas.CompraPensada[];
  fin?: boolean;
}

/** Ejecuta una herramienta de datos. Los errores se devuelven como resultado: Noa los dice con calma. */
export function ejecutar(nombre: string, args: Record<string, any>, p: Persona, memoria: MemoriaHerramientas): Record<string, unknown> {
  try {
    switch (nombre) {
      case "consultar_huchas":
        return huchas.presupuesto(p);
      case "pagos_del_mes":
        return huchas.pagosDelMes(p);
      case "evaluar_compra": {
        const importe = num(args.importe);
        const concepto = String(args.concepto || "esto");
        if (!(importe > 0)) return { error: true, texto_lectura_facil: "Falta el precio. Pregúntaselo." };
        if (args.sumar === false) memoria.pensadas = [];
        const r = servicio.evaluarCompra(p, importe, concepto, "mis_cosas", memoria.pensadas);
        memoria.pensadas = [...memoria.pensadas, { concepto, importe }];
        return r;
      }
      case "guardar_decision":
        return servicio.registrarDecision(p, {
          concepto: String(args.concepto ?? ""), importe: Math.max(num(args.importe) || 0, 0), decision: args.decision,
          palabras_persona: String(args.palabras_persona ?? ""), compartir: args.compartir !== false, pidio_apoyo: args.decision === "hablarlo",
        });
      case "evaluar_pago":
        return servicio.evaluarRiesgo(p, { destinatario: args.destinatario, importe: num(args.importe) || 0.01,
                                           contexto: String(args.contexto ?? ""), telefono: args.telefono || null });
      case "avisar_apoyo":
        return servicio.pedirHablarDeEnvio(p, { destinatario: args.destinatario, importe: num(args.importe) || 0.01,
                                                contexto: String(args.contexto ?? ""), telefono: args.telefono || null });
      case "apuntar_resultado_envio":
        return servicio.resultadoAviso(p, String(args.aviso_id), !!args.enviado);
      case "crear_hucha": {
        const m = servicio.crearMeta(p, String(args.nombre ?? ""), num(args.importe));
        return { ...m, texto_lectura_facil: `Hucha creada: ${m.nombre}, para juntar ${m.importe} €. Empieza con 0 €. La verás en el inicio, en "Tus huchas".` };
      }
      case "terminar_conversacion":
        memoria.fin = true;
        return { ok: true };
      default:
        return { error: true, texto_lectura_facil: "Eso no lo sé hacer." };
    }
  } catch (e) {
    if (e instanceof FueraDeLimite) {
      // Como en la API: si el límite lo pide, se avisa al círculo al momento.
      const avisados = e.paraApoyo ? avisarBloqueo(p, e.paraApoyo) : [];
      const texto = avisados.length ? `${e.texto} Se lo he dicho a ${avisados.join(" y ")}.` : e.texto;
      return { error: e.codigo, texto_lectura_facil: texto, avisados };
    }
    if (e instanceof ErrorApi) return { error: true, texto_lectura_facil: e.message };
    throw e;
  }
}
