/** ElevenLabs como motor de voz (junto a Gemini o en su lugar), transcripción de reserva y agentes. Todo falso: sin gastar. */
import { describe, expect, it } from "vitest";
import { aBase64 } from "../src/noa/gemini";
import { demo, elevenFalso, eventos, geminiFalso, geminiPorTipo, pcmEleven, respuestaModelo } from "./ayuda";

const SESIONES = "/api/personas/javi/noa/sesiones";
const sinCuota = () => new Response("{\"error\":{\"code\":429}}", { status: 429 });

describe("ElevenLabs como motor de voz", () => {
  it("si Gemini no tiene cuota de voz (sus dos modelos), habla ElevenLabs", async () => {
    const g = geminiFalso([sinCuota(), sinCuota()]);
    const e = elevenFalso([pcmEleven()]);
    const d = demo(g.gemini, { eleven: e.eleven });
    const r = await d.post("/api/voz/decir", { texto: "Te quedan 165 €.", velocidad: 0.85 });
    expect(r.status).toBe(200);
    expect(r.cabeceras.get("content-type")).toBe("audio/wav");
    expect(new Uint8Array(await r.r.arrayBuffer()).length).toBe(44 + 4800);
    const p = e.pedidos[0];
    expect(p.url).toBe("https://api.elevenlabs.io/v1/text-to-speech/dNjJKg63Fr5AXwIdkATa?output_format=pcm_24000");
    expect(p.cabeceras.get("xi-api-key")).toBe("clave-eleven");
    expect(p.cuerpo).toMatchObject({ text: "Te quedan 165 €.", model_id: "eleven_flash_v2_5", language_code: "es", voice_settings: { speed: 0.85 } });
    // Gemini descansa: la siguiente frase va directa a ElevenLabs.
    await d.post("/api/voz/decir", { texto: "Otra frase." });
    expect(g.pedidos).toHaveLength(2);
    expect(e.pedidos).toHaveLength(2);
  });

  it("con VOZ_MOTORES=elevenlabs,gemini habla primero ElevenLabs, con la voz de hombre si se elige", async () => {
    const g = geminiFalso();
    const e = elevenFalso([pcmEleven()]);
    const r = await demo(g.gemini, { eleven: e.eleven, ordenVoz: ["elevenlabs", "gemini"] }).post("/api/voz/decir", { texto: "Hola", voz: "masculina" });
    expect(r.status).toBe(200);
    expect(e.pedidos[0].url).toContain("/text-to-speech/pNInz6obpgDQGcFmaJgB?");
    expect(g.pedidos).toHaveLength(0);
  });

  it("si ElevenLabs se queda sin créditos (401 quota_exceeded), se pasa a Gemini", async () => {
    const g = geminiFalso([{ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: aBase64(new Uint8Array(480)) } }] } }] }]);
    const e = elevenFalso([new Response("{\"detail\":{\"status\":\"quota_exceeded\"}}", { status: 401 })]);
    const r = await demo(g.gemini, { eleven: e.eleven, ordenVoz: ["elevenlabs", "gemini"] }).post("/api/voz/decir", { texto: "Hola" });
    expect(r.status).toBe(200);
    expect(g.pedidos[0].url).toContain("tts:generateContent");
  });

  it("en un turno en directo, la voz llega de ElevenLabs en streaming si Gemini no tiene cuota", async () => {
    const g = geminiPorTipo({ razonar: [respuestaModelo({ text: "Te quedan 210 €." })], voz: [sinCuota(), sinCuota()] });
    const e = elevenFalso([pcmEleven(9601)]);
    const d = demo(g.gemini, { eleven: e.eleven });
    const id = (await d.post(SESIONES, { voz: false })).json.sesion_id;
    const ev = await eventos((await d.post(`${SESIONES}/${id}/turnos`, { texto: "¿Cuánto me queda?", stream: true, voz: {} })).r);
    expect(ev.map((x) => x.tipo)).toEqual(["texto", "audio", "fin"]);
    expect(ev[1]).toMatchObject({ formato: "pcm16", frecuencia: 24000 });
    expect(atob(ev[1].base64).length).toBe(9600); // la muestra partida no se manda
    expect(e.pedidos[0].url).toContain("/text-to-speech/dNjJKg63Fr5AXwIdkATa/stream?output_format=pcm_24000");
  });

  it("solo con ElevenLabs (sin cuota de voz en Gemini) también hay frases de espera", async () => {
    const g = geminiFalso([sinCuota(), sinCuota()]);
    const e = elevenFalso([pcmEleven(), pcmEleven(), pcmEleven(), pcmEleven()]);
    const r = await demo(g.gemini, { eleven: e.eleven }).get("/api/voz/muletillas");
    expect(r.json).toHaveLength(4);
  });

  it("/voz dice qué motores de voz hay", async () => {
    const d = demo(geminiFalso().gemini, { eleven: elevenFalso().eleven });
    expect((await d.get("/api/voz")).json).toMatchObject({ disponible: true, motores_voz: ["gemini", "elevenlabs"], agente_elevenlabs: false });
    expect((await demo(geminiFalso().gemini).get("/api/voz")).json.motores_voz).toEqual(["gemini"]);
  });
});

describe("Scribe de ElevenLabs como transcripción de reserva", () => {
  it("si Gemini no puede transcribir, transcribe Scribe y Noa sigue", async () => {
    const g = geminiPorTipo({ transcribir: [new Response("", { status: 500 }), new Response("", { status: 500 })],
                              razonar: [respuestaModelo({ text: "Te quedan 210 €." })] });
    const e = elevenFalso([{ text: "¿Cuánto me queda?" }]);
    const d = demo(g.gemini, { eleven: e.eleven });
    const id = (await d.post(SESIONES, { voz: false })).json.sesion_id;
    const r = await d.post(`${SESIONES}/${id}/turnos`, { audio: { mime: "audio/wav", base64: aBase64(new Uint8Array(200)) }, voz: false });
    expect(r.json).toMatchObject({ oido: "¿Cuánto me queda?", texto: "Te quedan 210 €." });
    expect(e.pedidos[0].url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    const form = e.pedidos[0].cuerpo as FormData;
    expect(form.get("model_id")).toBe("scribe_v1");
    expect(form.get("language_code")).toBe("spa");
  });

  it("/gastos/transcribir funciona solo con ElevenLabs", async () => {
    const e = elevenFalso([{ text: "He pagado 45 euros de luz" }]);
    const f = new FormData();
    f.append("audio", new File([new Uint8Array(10)], "a.webm", { type: "audio/webm" }));
    const r = await demo(undefined, { eleven: e.eleven }).post("/api/gastos/transcribir", f);
    expect(r.json).toEqual({ texto: "He pagado 45 euros de luz" });
  });
});

describe("ElevenLabs Agents", () => {
  it("da la URL firmada del agente sin enseñar la clave", async () => {
    const e = elevenFalso([{ signed_url: "wss://api.elevenlabs.io/v1/convai/conversation?token=x" }], { agente: "agente-noa" });
    const d = demo(geminiFalso().gemini, { eleven: e.eleven });
    const r = await d.get("/api/voz/signed-url");
    expect(r.json.signed_url).toContain("wss://");
    expect(e.pedidos[0].url).toContain("/convai/conversation/get-signed-url?agent_id=agente-noa");
    expect((await d.get("/api/voz")).json.agente_elevenlabs).toBe(true);
  });

  it("sin clave de ElevenLabs: 503", async () => {
    expect((await demo().get("/api/voz/signed-url")).status).toBe(503);
  });
});
