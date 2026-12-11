/** Noa con Gemini: conversación por turnos, herramientas, voz. Gemini es falso. */
import { describe, expect, it } from "vitest";
import { aBase64, pcmAWav } from "../src/noa/gemini";
import { demo, geminiFalso, respuestaModelo } from "./ayuda";

const SESIONES = "/api/personas/javi/noa/sesiones";
const llamada = (name: string, args: object = {}, extra: object = {}) => ({ functionCall: { name, args }, ...extra });
const PCM = new Uint8Array(4800); // 0,1 s de silencio a 24 kHz
const audioGemini = (mimeType = "audio/L16;codec=pcm;rate=24000") => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType, data: aBase64(PCM) } }] } }] });

async function abrir(d: ReturnType<typeof demo>, cuerpo: object = {}) {
  const r = await d.post(SESIONES, { voz: false, ...cuerpo });
  expect(r.status).toBe(200);
  return r.json.sesion_id as string;
}

describe("conversación con Noa", () => {
  it("saluda sin gastar modelo", async () => {
    const g = geminiFalso();
    const d = demo(g.gemini);
    const r = await d.post(SESIONES, { nombre: "Javi", voz: false });
    expect(r.json.texto).toBe("Hola, Javi. Soy Noa. ¿Qué quieres saber de tu dinero?");
    expect(g.pedidos).toHaveLength(0);
  });

  it("usa una herramienta de datos y dice las cifras del código", async () => {
    const firma = "firma-de-pensamiento";
    const g = geminiFalso([
      respuestaModelo(llamada("consultar_huchas", {}, { thoughtSignature: firma })),
      respuestaModelo({ text: "Te quedan 210 € para tus cosas. Lo de casa y comida ya está guardado." }),
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Cuánto me queda?", voz: false });
    expect(r.json).toMatchObject({ texto: "Te quedan 210 € para tus cosas. Lo de casa y comida ya está guardado.", llamadas_cliente: [], fin: false });
    // Primera llamada: prompt de Noa, herramientas y el historial con el saludo y la pregunta.
    const p1 = g.pedidos[0].cuerpo;
    expect(p1.contents[0]).toEqual({ role: "user", parts: [{ text: "[Contexto] Se abre la conversación." }] });
    expect(p1.systemInstruction.parts[0].text).toContain("Eres Noa");
    expect(p1.systemInstruction.parts[0].text).toContain("Ana (hermana)");
    expect(p1.tools[0].functionDeclarations.map((f: any) => f.name)).toContain("evaluar_compra");
    expect(p1.tools[0].functionDeclarations.find((f: any) => f.name === "evaluar_compra").parameters.type).toBe("OBJECT");
    expect(p1.generationConfig.thinkingConfig.thinkingLevel).toBe("minimal");
    // Segunda: devuelve la llamada tal cual (con su firma) y el resultado de la herramienta.
    const hist = g.pedidos[1].cuerpo.contents;
    expect(hist.at(-2).parts[0].thoughtSignature).toBe(firma);
    expect(hist.at(-1).parts[0].functionResponse.name).toBe("consultar_huchas");
    expect(hist.at(-1).parts[0].functionResponse.response.texto_lectura_facil).toContain("Te quedan 210 €");
  });

  it("recuerda las compras pensadas entre turnos", async () => {
    const g = geminiFalso([
      respuestaModelo(llamada("evaluar_compra", { importe: 45, concepto: "la entrada" })), respuestaModelo({ text: "Vale." }),
      respuestaModelo(llamada("evaluar_compra", { importe: 45, concepto: "los zapatos", sumar: true })), respuestaModelo({ text: "Vale." }),
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Puedo comprar la entrada de 45 euros?", voz: false });
    await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Y unos zapatos de 45?", voz: false });
    const resultado = g.pedidos[3].cuerpo.contents.at(-1).parts[0].functionResponse.response;
    expect(resultado.quedan_despues).toBe(120);
  });

  it("las herramientas de pantalla las ejecuta la app y sigue con su resultado", async () => {
    const g = geminiFalso([
      respuestaModelo({ text: "Vale. Haz una foto al papel." }, llamada("abrir_camara")),
      respuestaModelo({ text: "" }),
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d, { herramientas_cliente: ["abrir_camara"] });
    expect(g.pedidos).toHaveLength(0);
    const r1 = await d.post(`${SESIONES}/${id}/turnos`, { texto: "Quiero que leas una carta", voz: false });
    expect(r1.json.texto).toBe("Vale. Haz una foto al papel.");
    expect(r1.json.llamadas_cliente).toEqual([{ id: expect.any(String), nombre: "abrir_camara", args: {} }]);
    const r2 = await d.post(`${SESIONES}/${id}/turnos`, { resultados: [{ id: r1.json.llamadas_cliente[0].id, resultado: "Se abre la cámara." }], voz: false });
    expect(r2.status).toBe(200);
    const ultima = g.pedidos[1].cuerpo.contents.at(-1).parts[0].functionResponse;
    expect(ultima).toEqual({ name: "abrir_camara", response: { resultado: "Se abre la cámara." } });
  });

  it("sin herramienta de cámara en la app, Noa no la tiene", async () => {
    const g = geminiFalso([respuestaModelo({ text: "Hola" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola" });
    expect(g.pedidos[0].cuerpo.tools[0].functionDeclarations.map((f: any) => f.name)).not.toContain("abrir_camara");
  });

  it("una app puede ejecutar ella una herramienta de datos (la demo: evaluar_compra)", async () => {
    const g = geminiFalso([respuestaModelo(llamada("evaluar_compra", { importe: 45, concepto: "la entrada" })), respuestaModelo({ text: "Ok" })]);
    const d = demo(g.gemini);
    const id = await abrir(d, { herramientas_cliente: ["evaluar_compra"] });
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Puedo comprar la entrada?" });
    expect(r.json.llamadas_cliente[0]).toMatchObject({ nombre: "evaluar_compra", args: { importe: 45 } });
  });

  it("el escudo antiestafas avisa a Ana desde la voz", async () => {
    const g = geminiFalso([
      respuestaModelo(llamada("evaluar_pago", { destinatario: "Marcos", importe: 200, contexto: "un amigo nuevo de Instagram me pide 200 euros urgente" })),
      respuestaModelo({ text: "Espera un momento." }),
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    await d.post(`${SESIONES}/${id}/turnos`, { texto: "Marcos me pide 200 euros" });
    expect(d.javi().avisos.at(-1)).toMatchObject({ tipo: "posible_estafa", para_nombres: ["Ana"] });
  });

  it("un límite del dinero se devuelve a Noa en lectura fácil", async () => {
    const g = geminiFalso([
      respuestaModelo(llamada("guardar_decision", { concepto: "la tele", importe: 500, decision: "comprar", palabras_persona: "la compro" })),
      respuestaModelo({ text: "No te llega." }),
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    await d.post(`${SESIONES}/${id}/turnos`, { texto: "Me compro la tele" });
    const res = g.pedidos[1].cuerpo.contents.at(-1).parts[0].functionResponse.response;
    expect(res.error).toBe("saldo_negativo");
    expect(res.texto_lectura_facil).toContain("No te llega. Te faltan 290 €.");
  });

  it("se despide y cuelga", async () => {
    const g = geminiFalso([respuestaModelo({ text: "Hasta luego, Javi." }, llamada("terminar_conversacion"))]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "Nada más, gracias" });
    expect(r.json).toMatchObject({ texto: "Hasta luego, Javi.", fin: true });
  });

  it("el contexto no gasta modelo y va delante del siguiente mensaje", async () => {
    const g = geminiFalso([respuestaModelo({ text: "Vale" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    await d.post(`${SESIONES}/${id}/turnos`, { contexto: "Javi está en la pantalla del documento." });
    expect(g.pedidos).toHaveLength(0);
    await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Qué es esto?" });
    expect(g.pedidos[0].cuerpo.contents.at(-1).parts.map((p: any) => p.text)).toEqual(["[Contexto] Javi está en la pantalla del documento.", "¿Qué es esto?"]);
  });

  it("audio: lo transcribe Gemini y contesta con su voz", async () => {
    const g = geminiFalso([
      respuestaModelo({ text: "¿Cuánto me queda?" }),       // transcripción
      respuestaModelo({ text: "Te quedan 210 €." }),        // Noa
      audioGemini(),                                         // voz
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { audio: { mime: "audio/wav", base64: aBase64(pcmAWav(new Uint8Array(320), 16000)) }, voz: { voz: "femenina" } });
    expect(r.json.oido).toBe("¿Cuánto me queda?");
    expect(r.json.texto).toBe("Te quedan 210 €.");
    expect(r.json.audio.mime).toBe("audio/wav");
    expect(atob(r.json.audio.base64).slice(0, 4)).toBe("RIFF");
    expect(g.pedidos[0].cuerpo.contents[0].parts[0].inlineData.mimeType).toBe("audio/wav");
    expect(g.pedidos[2].url).toContain("gemini-3.8-flash-lite-tts:generateContent");
    expect(g.pedidos[2].cuerpo.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(g.pedidos[2].cuerpo.generationConfig.speechConfig.voiceConfig.voice).toBe("Sulafat");
  });

  it("si no se oye nada, no llama a Noa", async () => {
    const g = geminiFalso([respuestaModelo({ text: "" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { audio: { mime: "audio/wav", base64: aBase64(new Uint8Array(100)) } });
    expect(r.json).toMatchObject({ oido: "", texto: "" });
    expect(g.pedidos).toHaveLength(1);
  });

  it("una conversación que no existe: 404", async () => {
    expect((await demo().post(`${SESIONES}/nada/turnos`, { texto: "hola" })).status).toBe(404);
  });

  it("sin clave de Gemini: 503 y la pantalla sigue sin voz", async () => {
    const d = demo();
    const id = await abrir(d);
    expect((await d.post(`${SESIONES}/${id}/turnos`, { texto: "hola" })).status).toBe(503);
  });

  it("si Gemini no acepta el modo de pensar, lo intenta sin él", async () => {
    const g = geminiFalso([new Response("thinking_level no válido", { status: 400 }), respuestaModelo({ text: "Hola" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola" });
    expect(r.json.texto).toBe("Hola");
    expect(g.pedidos[1].cuerpo.generationConfig.thinkingConfig).toBeUndefined();
  });
});

describe("voz de Noa (/voz/decir)", () => {
  it("devuelve un WAV con la voz elegida", async () => {
    const g = geminiFalso([audioGemini()]);
    const d = demo(g.gemini);
    const r = await d.post("/api/voz/decir", { texto: "Te quedan 165 €.", voz: "masculina", velocidad: 0.85 });
    expect(r.status).toBe(200);
    expect(r.cabeceras.get("content-type")).toBe("audio/wav");
    const bytes = new Uint8Array(await r.r.arrayBuffer());
    expect(bytes.length).toBe(44 + PCM.length);
    const cuerpo = g.pedidos[0].cuerpo;
    expect(cuerpo.contents[0].parts[0].text).toBe("Te quedan 165 €.");
    expect(cuerpo.generationConfig.speechConfig.voiceConfig.voice).toBe("Achird");
    expect(cuerpo.contents[0].parts[0].speech_metadata.style).toContain("despacio");
  });

  it("si Gemini no entiende la forma nueva, usa la clásica (prebuiltVoiceConfig)", async () => {
    const g = geminiFalso([new Response("Unknown name speech_metadata", { status: 400 }), audioGemini("audio/wav")]);
    const r = await demo(g.gemini).post("/api/voz/decir", { texto: "Hola" });
    expect(r.status).toBe(200);
    expect(g.pedidos[1].cuerpo.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Sulafat");
  });

  it("sin clave: 503 (la pantalla usa la voz del navegador)", async () => {
    expect((await demo().post("/api/voz/decir", { texto: "Hola" })).status).toBe(503);
  });

  it("una velocidad o voz que no existe: 422", async () => {
    const d = demo(geminiFalso().gemini);
    expect((await d.post("/api/voz/decir", { texto: "Hola", velocidad: 3 })).status).toBe(422);
    expect((await d.post("/api/voz/decir", { texto: "Hola", voz: "robot" })).status).toBe(422);
  });

  it("si Gemini falla: 502", async () => {
    const d = demo(geminiFalso([new Response("", { status: 500 })]).gemini);
    expect((await d.post("/api/voz/decir", { texto: "Hola" })).status).toBe(502);
  });
});
