/** /documentos/leer y /documentos/confirmar. Gemini es falso: no gasta dinero ni necesita clave. */
import { describe, expect, it } from "vitest";
import { demo, formConFoto, geminiFalso, respuestaModelo } from "./ayuda";

const MULTA = { legible: true, tipo: "multa", titulo: "Multa de aparcamiento", remitente: "Ayuntamiento", importe: 90,
                fecha_limite: "2026-12-20", accion: "pagar", sospechoso: false, motivo_sospecha: null };
const CARLOS = { legible: true, tipo: "mensaje", titulo: "Mensaje de Carlos", remitente: "Carlos", importe: 300, fecha_limite: null,
                 accion: "pagar", telefono: "+34 611 222 333", texto_mensaje: "Hola, soy Carlos. Dame 300 euros", sospechoso: false, motivo_sospecha: null };
const lee = (datos: object) => respuestaModelo({ text: JSON.stringify(datos) });
const LEER = "/api/personas/javi/documentos/leer";

describe("leer una foto", () => {
  it("lee una multa como dice el contrato y la foto va a Gemini con su esquema", async () => {
    const g = geminiFalso([lee(MULTA)]);
    const d = demo(g.gemini);
    const r = await d.post(LEER, formConFoto());
    expect(r.status).toBe(200);
    expect(r.json).toEqual({
      tipo: "multa", titulo: "Multa de aparcamiento", remitente: "Ayuntamiento", importe: 90, fecha_limite: "2026-12-20", accion: "pagar",
      telefono: null, texto_mensaje: null, sospechoso: false, motivo_sospecha: null, senales: [], pictograma: "coche",
      texto_lectura_facil: "He leído: multa de aparcamiento. 90 €. Hay que pagar antes del 20 de diciembre. ¿Es correcto?",
    });
    const pedido = g.pedidos[0];
    expect(pedido.url).toContain("gemini-3.1-flash-lite:generateContent");
    expect(pedido.cuerpo.contents[0].parts[0].inlineData.mimeType).toBe("image/png");
    expect(pedido.cuerpo.generationConfig.responseMimeType).toBe("application/json");
    expect(JSON.stringify(d.javi())).not.toContain("Multa");   // no guarda nada
  });

  it("foto mala: 422 con la frase de Noa", async () => {
    const d = demo(geminiFalso([lee({ ...MULTA, legible: false })]).gemini);
    const r = await d.post(LEER, formConFoto());
    expect(r.status).toBe(422);
    expect(r.json.texto_lectura_facil).toBe("No he podido leerlo bien. ¿Haces otra foto con más luz?");
  });

  it("hay que pagar pero no se lee cuánto: 422", async () => {
    const d = demo(geminiFalso([lee({ ...MULTA, importe: null })]).gemini);
    expect((await d.post(LEER, formConFoto())).status).toBe(422);
  });

  it("un archivo que no es foto: 415 sin llamar a Gemini", async () => {
    const g = geminiFalso();
    const d = demo(g.gemini);
    const r = await d.post(LEER, formConFoto(new TextEncoder().encode("hola"), "text/plain", "a.txt"));
    expect(r.status).toBe(415);
    expect(g.pedidos).toHaveLength(0);
  });

  it("sin clave de Gemini: 503 (la pantalla enseña la multa de ejemplo)", async () => {
    expect((await demo().post(LEER, formConFoto())).status).toBe(503);
  });

  it("si Gemini falla: 502; si está saturado (aun reintentando): 503", async () => {
    const d = demo(geminiFalso([new Response("", { status: 500 }), new Response("", { status: 500 })]).gemini);
    expect((await d.post(LEER, formConFoto())).status).toBe(502);
    const d2 = demo(geminiFalso([new Response("cuota", { status: 429 }), new Response("cuota", { status: 429 })]).gemini);
    expect((await d2.post(LEER, formConFoto())).status).toBe(503);
  });

  it("datos raros se limpian", async () => {
    const d = demo(geminiFalso([lee({ ...MULTA, tipo: "rarísimo", accion: "bailar", importe: 12.345, fecha_limite: "2026-13-45" })]).gemini);
    const r = (await d.post(LEER, formConFoto())).json;
    expect(r).toMatchObject({ tipo: "otro", accion: "revisar", importe: 12.35, fecha_limite: null });
  });

  it("un mensaje de estafa lo ven las reglas aunque el modelo no", async () => {
    const d = demo(geminiFalso([lee(CARLOS)]).gemini);
    const r = (await d.post(LEER, formConFoto())).json;
    expect(r.sospechoso).toBe(true);
    expect(r.pictograma).toBe("aviso");
    expect(r.texto_lectura_facil).toBe("He leído: mensaje de Carlos. Te pide 300 €. Cuidado. Puede ser una estafa. No tienes guardado este número. ¿Es correcto?");
  });

  it("una carta falsa se marca aunque el modelo no la vea", async () => {
    const d = demo(geminiFalso([lee({ ...MULTA, tipo: "carta_banco", titulo: "Carta de la Seguridad Social", importe: null, accion: "contestar",
                                      texto_mensaje: "Envíe fotos del DNI por ambas caras a prestaciones.ss@gmail.com" })]).gemini);
    const r = (await d.post(LEER, formConFoto())).json;
    expect(r.sospechoso).toBe(true);
    expect(r.texto_mensaje).toBeNull(); // el texto de un papel no se devuelve
  });
});

describe("confirmar lo leído", () => {
  const CONFIRMAR = "/api/personas/javi/documentos/confirmar";
  it("algo nuevo que pagar: dice cuánto queda y pregunta por Ana", async () => {
    const r = await demo().post(CONFIRMAR, { tipo: "multa", titulo: "Multa de aparcamiento", remitente: "Ayuntamiento", importe: 90, fecha_limite: "2026-12-20" });
    expect(r.json.texto_lectura_facil).toBe("No estaba en tu plan. Si la pagas, te quedan 120 € para tus cosas. Tienes hasta el 20 de diciembre. ¿Quieres hablarlo con Ana?");
  });
  it("la luz ya estaba en su plan", async () => {
    const r = await demo().post(CONFIRMAR, { tipo: "factura", titulo: "Factura de la luz", remitente: "Compañía de la luz", importe: 44.1 });
    expect(r.json.en_plan).toBe(true);
    expect(r.json.texto_lectura_facil).toBe("Ya estaba en tu plan. Se paga solo el día 20. No tienes que hacer nada.");
  });
  it("un ticket pagado en efectivo se apunta", async () => {
    const d = demo();
    const r = await d.post(CONFIRMAR, { tipo: "ticket", titulo: "Ticket del bar", remitente: "Bar", importe: 7.5 });
    expect(r.json.apuntado).toBe(true);
    expect(r.json.quedan_despues).toBe(202.5);
  });
  it("un mensaje de estafa avisa a Ana una sola vez", async () => {
    const d = demo();
    const datos = { tipo: "mensaje", titulo: "Mensaje de Carlos", remitente: "Carlos", importe: 300, telefono: "+34 611 222 333",
                    texto_mensaje: "Hola, soy Carlos, es urgente. Dame 300 euros y no se lo digas a nadie" };
    const r = await d.post(CONFIRMAR, datos);
    expect(r.json.sospechoso).toBe(true);
    expect(r.json.avisados).toEqual(["Ana"]);
    await d.post(CONFIRMAR, datos);
    expect(d.javi().avisos.filter((a) => a.tipo === "posible_estafa")).toHaveLength(1);
  });
});
