/** El Worker (src/index.ts): cabeceras de seguridad, archivos, tamaños, límite de IA y acceso de los bancos. */
import { afterEach, describe, expect, it } from "vitest";
import { crearToken } from "../src/acceso";
import { BANCOS } from "../src/bancos/config";
import trabajador from "../src/index";

/** Un Durable Object falso que contesta "ok" y guarda lo que le llega. */
function entorno(extra: Record<string, unknown> = {}) {
  const recibidas: Request[] = [];
  const env = {
    BANCOS: {
      idFromName: (n: string) => n,
      get: () => ({ fetch: async (r: Request) => { recibidas.push(r); return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } }); } }),
    },
    ...extra,
  } as any;
  return { env, recibidas };
}
const pedir = (env: any, ruta: string, init: RequestInit = {}) => trabajador.fetch(new Request(`https://app.willo.es${ruta}`, init), env);

afterEach(() => { delete (BANCOS as any)["banco-x"]; });

describe("Worker", () => {
  it("las pantallas llevan CSP con la huella de sus scripts y cabeceras de seguridad", async () => {
    const r = await pedir(entorno().env, "/demo");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("cache-control")).toBe("no-cache");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self' blob: 'sha256-");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("permissions-policy")).toContain("microphone=(self)");
  });

  it("los archivos llevan ETag y responden 304 si no han cambiado", async () => {
    const { env } = entorno();
    const r = await pedir(env, "/static/willo.css");
    const etag = r.headers.get("etag")!;
    expect((await pedir(env, "/static/willo.css", { headers: { "If-None-Match": etag } })).status).toBe(304);
  });

  it("el SDK se puede cargar desde la web de un banco (CORS)", async () => {
    const r = await pedir(entorno().env, "/sdk/noa.js");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("content-type")).toContain("javascript");
  });

  it("la portada dice que es una demo, nada se indexa y una ruta que no existe da 404", async () => {
    const { env } = entorno();
    const portada = await pedir(env, "/");
    expect(portada.status).toBe(200);
    expect(await portada.text()).toContain("Esto es una demostración");
    expect(await (await pedir(env, "/robots.txt")).text()).toContain("Disallow: /");
    expect(await (await pedir(env, "/demo/banco")).text()).toContain('name="robots" content="noindex"');
    expect((await pedir(env, "/nada")).status).toBe(404);
  });

  it("/api va al banco demo con su cabecera, que no se puede falsear desde fuera", async () => {
    const { env, recibidas } = entorno();
    await pedir(env, "/api/personas", { headers: { "x-willo-banco": "otro" } });
    expect(new URL(recibidas[0].url).pathname).toBe("/v1/bancos/demo/personas");
    expect(recibidas[0].headers.get("x-willo-banco")).toBe("demo");
  });

  it("rechaza lo demasiado grande antes de leerlo", async () => {
    const { env, recibidas } = entorno();
    const r = await pedir(env, "/api/personas/javi/noa/sesiones/x/turnos", { method: "POST", headers: { "Content-Length": "9000000" }, body: "{}" });
    expect(r.status).toBe(413);
    expect(recibidas).toHaveLength(0);
  });

  it("limita la IA por persona y minuto, y solo en las rutas de IA", async () => {
    const claves: string[] = [];
    const { env, recibidas } = entorno({ LIMITE_IA: { limit: async ({ key }: { key: string }) => { claves.push(key); return { success: claves.length < 2 }; } } });
    const turno = { method: "POST", headers: { "CF-Connecting-IP": "1.2.3.4", "Content-Type": "application/json" }, body: "{}" };
    expect((await pedir(env, "/api/personas/javi/noa/sesiones/x/turnos", turno)).status).toBe(200);
    const r = await pedir(env, "/api/voz/decir", turno);
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("20");
    expect((await pedir(env, "/api/personas/javi/evaluar_compra", turno)).status).toBe(200); // sin IA: sin límite
    expect(claves).toEqual(["demo:1.2.3.4", "demo:1.2.3.4"]);
    expect(recibidas).toHaveLength(2);
  });

  it("un banco privado pide su clave o un token de persona, que solo vale para esa persona", async () => {
    (BANCOS as any)["banco-x"] = { ...BANCOS.demo, id: "banco-x", publico: false, origenes: ["https://www.bancox.es"] };
    const clave = "clave-del-banco-x-123456";
    const { env, recibidas } = entorno({ WILLO_CLAVES_BANCOS: JSON.stringify({ "banco-x": clave }), WILLO_SECRETO_TOKENS: "secreto-de-tokens-largo" });
    expect((await pedir(env, "/v1/bancos/banco-x/personas")).status).toBe(401);
    expect((await pedir(env, "/v1/bancos/banco-x/personas", { headers: { Authorization: `Bearer ${clave}` } })).status).toBe(200);

    const r = await pedir(env, "/v1/bancos/banco-x/personas/javi/token", { method: "POST", headers: { Authorization: `Bearer ${clave}` } });
    const { token } = await r.json() as { token: string };
    const conToken = { headers: { Authorization: `Bearer ${token}`, Origin: "https://www.bancox.es" } };
    const propia = await pedir(env, "/v1/bancos/banco-x/personas/javi/presupuesto", conToken);
    expect(propia.status).toBe(200);
    expect(propia.headers.get("access-control-allow-origin")).toBe("https://www.bancox.es");
    expect((await pedir(env, "/v1/bancos/banco-x/personas/lucia/presupuesto", conToken)).status).toBe(403);
    expect((await pedir(env, "/v1/bancos/banco-x/personas/javi/token", { method: "POST", ...conToken })).status).toBe(403);
    // Un token de otro banco no vale.
    const ajeno = await crearToken("secreto-de-tokens-largo", "banco-y", "javi");
    expect((await pedir(env, "/v1/bancos/banco-x/personas/javi/presupuesto", { headers: { Authorization: `Bearer ${ajeno.token}` } })).status).toBe(401);
    // Una web que no es del banco no recibe permiso de CORS.
    const fuera = await pedir(env, "/v1/bancos/banco-x/personas", { headers: { Authorization: `Bearer ${clave}`, Origin: "https://malo.example" } });
    expect(fuera.headers.get("access-control-allow-origin")).toBeNull();
    expect(recibidas.every((q) => q.headers.get("x-willo-banco") === "banco-x")).toBe(true);
  });
});
