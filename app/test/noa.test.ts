/** Noa con Gemini: conversación por turnos, herramientas, voz. Gemini es falso. */
import { describe, expect, it } from "vitest";
import { aBase64, pcmAWav } from "../src/noa/gemini";
import { demo, eventos, geminiFalso, geminiPorTipo, respuestaModelo, sseAudio } from "./ayuda";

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

  it("audio: Gemini razona con el audio a la vez que lo transcribe, y contesta con su voz", async () => {
    const g = geminiFalso([
      respuestaModelo({ text: "¿Cuánto me queda?" }),       // transcripción (sale primero)
      respuestaModelo({ text: "Te quedan 210 €." }),        // Noa, con el audio
      audioGemini(),                                         // voz
    ]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const wav = aBase64(pcmAWav(new Uint8Array(320), 16000));
    const r = await d.post(`${SESIONES}/${id}/turnos`, { audio: { mime: "audio/wav", base64: wav }, voz: { voz: "femenina" } });
    expect(r.json.oido).toBe("¿Cuánto me queda?");
    expect(r.json.texto).toBe("Te quedan 210 €.");
    expect(r.json.audio.mime).toBe("audio/wav");
    expect(atob(r.json.audio.base64).slice(0, 4)).toBe("RIFF");
    // El transcriptor conoce los nombres de su círculo.
    expect(g.pedidos[0].cuerpo.systemInstruction.parts[0].text).toContain("Ana");
    // Noa ha razonado con el audio, sin esperar a la transcripción...
    expect(g.pedidos[1].cuerpo.contents.at(-1).parts.at(-1).inlineData.mimeType).toBe("audio/wav");
    // ...pero en la conversación se guarda el texto, que pesa menos.
    const historial = d.sesiones.get(id)!.historial;
    expect(historial.some((c) => c.parts.some((p) => p.inlineData))).toBe(false);
    expect(historial.at(-2)!.parts.at(-1)!.text).toBe("¿Cuánto me queda?");
    expect(g.pedidos[2].url).toContain("gemini-3.8-flash-lite-tts:generateContent");
    expect(g.pedidos[2].cuerpo.generationConfig.speechConfig.voiceConfig.voice).toBe("Sulafat");
  });

  it("si no se oye nada, la conversación queda como estaba", async () => {
    const g = geminiFalso([respuestaModelo({ text: "" }), respuestaModelo({ text: "¿Perdona?" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const antes = structuredClone(d.sesiones.get(id)!.historial);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { audio: { mime: "audio/wav", base64: aBase64(new Uint8Array(100)) }, voz: false });
    expect(r.json).toMatchObject({ oido: "", texto: "" });
    expect(d.sesiones.get(id)!.historial).toEqual(antes);
  });

  it("si un turno falla a medias, la conversación vuelve a como estaba", async () => {
    const g = geminiFalso([respuestaModelo(llamada("consultar_huchas")), new Response("", { status: 500 }), new Response("", { status: 500 })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const antes = structuredClone(d.sesiones.get(id)!.historial);
    expect((await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Cuánto me queda?", voz: false })).status).toBe(502);
    expect(d.sesiones.get(id)!.historial).toEqual(antes);
  });

  it("reintenta una vez si Gemini está saturado", async () => {
    const g = geminiFalso([new Response("", { status: 503 }), respuestaModelo({ text: "Hola" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola", voz: false });
    expect(r.json.texto).toBe("Hola");
    expect(g.pedidos).toHaveLength(2);
  });

  it("dice qué herramientas de datos ha usado (para pintar la pantalla sin otra vuelta)", async () => {
    const g = geminiFalso([respuestaModelo(llamada("evaluar_compra", { importe: 45, concepto: "la entrada" })), respuestaModelo({ text: "Vale." })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Puedo comprar la entrada?", voz: false });
    expect(r.json.herramientas).toEqual([{ nombre: "evaluar_compra", args: { importe: 45, concepto: "la entrada" }, resultado: expect.objectContaining({ quedan_despues: 165 }) }]);
  });

  it("el tope diario de IA corta con un 429 claro", async () => {
    const g = geminiFalso([respuestaModelo({ text: "Hola" })]);
    const d = demo(g.gemini, { gastarIA: async () => false });
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola", voz: false });
    expect(r.status).toBe(429);
    expect(r.json.texto_lectura_facil).toContain("Vuelve mañana");
    expect(g.pedidos).toHaveLength(0);
  });

  it("dos turnos a la vez en la misma conversación van uno detrás de otro", async () => {
    let soltar!: () => void;
    const espera = new Promise<void>((r) => (soltar = r));
    const g = geminiFalso([async () => { await espera; return new Response(JSON.stringify(respuestaModelo({ text: "Uno" }))); },
                           respuestaModelo({ text: "Dos" })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const a = d.post(`${SESIONES}/${id}/turnos`, { texto: "primero", voz: false });
    const b = d.post(`${SESIONES}/${id}/turnos`, { texto: "segundo", voz: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(g.pedidos).toHaveLength(1); // el segundo espera
    soltar();
    expect((await a).json.texto).toBe("Uno");
    expect((await b).json.texto).toBe("Dos");
    const textos = d.sesiones.get(id)!.historial.flatMap((c) => c.parts.map((p) => p.text)).filter(Boolean);
    expect(textos.slice(-4)).toEqual(["primero", "Uno", "segundo", "Dos"]);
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

describe("turno en directo (stream)", () => {
  it("manda lo oído, cada frase, las herramientas y la voz en cuanto están, y en orden", async () => {
    const pcm = (n: number, v: number) => new Uint8Array(n).fill(v);
    const g = geminiPorTipo({
      transcribir: [respuestaModelo({ text: "¿Puedo comprar la entrada?" })],
      razonar: [respuestaModelo({ text: "Vale, lo miro." }, llamada("evaluar_compra", { importe: 45, concepto: "la entrada" })),
                respuestaModelo({ text: "Te quedan 165 €. Tú decides." })],
      // Una petición de voz por respuesta. Un trozo de 51 bytes: la muestra partida se junta con el siguiente.
      voz: [sseAudio(pcm(100, 1), pcm(51, 2), pcm(13, 2)), sseAudio(pcm(64, 3), pcm(32, 4))],
    });
    const d = demo(g.gemini);
    const id = await abrir(d);
    const r = await d.post(`${SESIONES}/${id}/turnos`, { audio: { mime: "audio/wav", base64: aBase64(new Uint8Array(200)) }, stream: true, voz: {} });
    expect(r.cabeceras.get("content-type")).toContain("application/x-ndjson");
    const ev = await eventos(r.r);
    const tipos = ev.map((e) => e.tipo);
    expect(tipos[0]).toBe("oido");
    expect(tipos.at(-1)).toBe("fin");
    expect(ev.find((e) => e.tipo === "herramienta")).toMatchObject({ nombre: "evaluar_compra", resultado: { quedan_despues: 165 } });
    expect(ev.filter((e) => e.tipo === "texto").map((e) => e.texto)).toEqual(["Vale, lo miro.", "Te quedan 165 €. Tú decides."]);
    // La voz sale por respuestas y en orden: 0, 1. Los trozos de PCM nunca parten una muestra (siempre pares).
    const audios = ev.filter((e) => e.tipo === "audio");
    expect(audios.map((e) => e.frase)).toEqual([...audios.map((e) => e.frase)].sort());
    expect(new Set(audios.map((e) => e.frase))).toEqual(new Set([0, 1]));
    for (const a of audios) expect(atob(a.base64).length % 2).toBe(0);
    expect(audios[0]).toMatchObject({ formato: "pcm16", frecuencia: 24000 });
    expect(g.pedidos.filter((p) => p.url.includes("streamGenerateContent?alt=sse"))).toHaveLength(2);
    const bytesVoz = audios.reduce((n, a) => n + atob(a.base64).length, 0);
    expect(bytesVoz).toBe(100 + 64 + 64 + 32);
    expect(d.guardados()).toBeGreaterThan(0); // guarda el estado al terminar
  });

  it("si una frase no tiene voz, lo dice (la app la lee con la voz del dispositivo) y sigue", async () => {
    const g = geminiPorTipo({ razonar: [respuestaModelo({ text: "Hola, Javi." })],
                              voz: [new Response("", { status: 400 }), new Response("", { status: 400 }), new Response("", { status: 400 }), new Response("", { status: 400 })] });
    const d = demo(g.gemini);
    const id = await abrir(d);
    const ev = await eventos((await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola", stream: true, voz: {} })).r);
    expect(ev.map((e) => e.tipo)).toEqual(["texto", "sin_voz", "fin"]);
  });

  it("con la cuota de voz agotada (429) en los dos modelos va sin voz al momento: ni reintenta ni pide la frase entera", async () => {
    const g = geminiPorTipo({ razonar: [respuestaModelo({ text: "Hola, Javi." })], voz: [new Response("", { status: 429 }), new Response("", { status: 429 })] });
    const d = demo(g.gemini);
    const id = await abrir(d);
    const ev = await eventos((await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola", stream: true, voz: {} })).r);
    expect(ev.map((e) => e.tipo)).toEqual(["texto", "sin_voz", "fin"]);
    expect(g.pedidos.filter((p) => p.tipo === "voz")).toHaveLength(2); // una por modelo, sin reintentos
  });

  it("un error a medias llega como evento", async () => {
    const g = geminiFalso([new Response("", { status: 500 }), new Response("", { status: 500 })]);
    const d = demo(g.gemini);
    const id = await abrir(d);
    const ev = await eventos((await d.post(`${SESIONES}/${id}/turnos`, { texto: "Hola", stream: true, voz: false })).r);
    expect(ev).toEqual([{ tipo: "error", status: 502, detail: expect.any(String) }]);
  });

  it("las frases que se repiten salen de la caché, sin gastar Gemini", async () => {
    const g = geminiFalso([audioGemini(), audioGemini()]);
    const d = demo(g.gemini, { cache: true });
    expect((await d.post("/api/voz/decir", { texto: "Tú decides." })).status).toBe(200);
    expect((await d.post("/api/voz/decir", { texto: "Tú decides." })).status).toBe(200);
    expect(g.pedidos).toHaveLength(1);
    // El saludo de una conversación nueva tampoco se vuelve a generar.
    const s1 = await d.post(SESIONES, { nombre: "Javi", voz: {} });
    const s2 = await d.post(SESIONES, { nombre: "Javi", voz: {} });
    expect(s2.json.audio.base64).toBe(s1.json.audio.base64);
    expect(g.pedidos).toHaveLength(2);
  });
});

describe("frases de espera", () => {
  it("se generan una vez con la voz de Noa y después salen de la caché", async () => {
    const g = geminiFalso([audioGemini(), audioGemini(), audioGemini(), audioGemini()]);
    const d = demo(g.gemini, { cache: true });
    const r = await d.get("/api/voz/muletillas?voz=femenina");
    expect(r.json.map((m: any) => m.texto)).toEqual(["Un momento.", "Vale, lo miro.", "A ver.", "Déjame ver."]);
    expect(atob(r.json[0].base64).slice(0, 4)).toBe("RIFF");
    expect(r.cabeceras.get("cache-control")).toContain("max-age");
    await d.get("/api/voz/muletillas?voz=femenina");
    expect(g.pedidos).toHaveLength(4); // la segunda vez, todo de la caché
  });

  it("si una no se puede generar, se usan las demás", async () => {
    const g = geminiFalso([audioGemini(), new Response("", { status: 500 }), new Response("", { status: 500 }), audioGemini(), audioGemini()]);
    const r = await demo(g.gemini).get("/api/voz/muletillas");
    expect(r.json).toHaveLength(3);
  });

  it("Noa sabe que la app ya ha dicho la frase de espera (en voz, no en chat)", async () => {
    const g = geminiFalso([respuestaModelo({ text: "Hola" }), respuestaModelo({ text: "Hola" })]);
    const d = demo(g.gemini);
    const voz = await abrir(d);
    await d.post(`${SESIONES}/${voz}/turnos`, { texto: "Hola", voz: false });
    expect(g.pedidos[0].cuerpo.systemInstruction.parts[0].text).toContain("No empieces tu respuesta con «Vale»");
    const chat = await abrir(d, { canal: "texto" });
    await d.post(`${SESIONES}/${chat}/turnos`, { texto: "Hola" });
    expect(g.pedidos[1].cuerpo.systemInstruction.parts[0].text).not.toContain("No empieces tu respuesta con «Vale»");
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

describe("modelo de voz de reserva", () => {
  it("si la voz barata se queda sin cuota, usa la de reserva y no vuelve a probar la agotada", async () => {
    const g = geminiFalso([new Response("{\"error\":{\"code\":429}}", { status: 429 }), audioGemini(), audioGemini()]);
    const d = demo(g.gemini);
    expect((await d.post("/api/voz/decir", { texto: "Hola" })).status).toBe(200);
    expect(g.pedidos.map((p) => p.url.match(/models\/([^:]+)/)![1])).toEqual(["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"]);
    expect((await d.post("/api/voz/decir", { texto: "Otra frase" })).status).toBe(200);
    expect(g.pedidos.at(-1)!.url).toContain("gemini-3.8-flash-tts:"); // la agotada descansa
  });

  it("si las dos están sin cuota: 503 con frase clara (la app usa la voz del dispositivo)", async () => {
    const g = geminiFalso([new Response("", { status: 429 }), new Response("", { status: 429 })]);
    const r = await demo(g.gemini).post("/api/voz/decir", { texto: "Hola" });
    expect(r.status).toBe(503);
    expect(g.pedidos).toHaveLength(2);
  });
});
