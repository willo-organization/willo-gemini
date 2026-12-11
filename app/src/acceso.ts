/**
 * Quién puede usar la API de cada banco.
 *
 * - Banco de demostración (publico: true): abierto, como la demo de siempre.
 * - Cualquier otro banco:
 *     1. Su servidor usa su clave:  Authorization: Bearer <clave del banco>  (secreto WILLO_CLAVES_BANCOS).
 *        Con la clave puede hacerlo todo en su banco.
 *     2. Para que la app del móvil o la web del banco hable con Noa SIN llevar la clave, su servidor pide
 *        un token de una persona:  POST /v1/bancos/{banco}/personas/{id}/token  ->  { token, caduca }.
 *        Ese token solo sirve para esa persona y caduca (15 minutos por defecto).
 *   Los tokens se firman con HMAC-SHA256 y el secreto WILLO_SECRETO_TOKENS.
 */

export interface Permiso {
  /** Todo el banco (clave del banco) o solo una persona (token). */
  alcance: "banco" | "persona";
  persona?: string;
}

const codificador = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const deB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function firma(secreto: string, datos: string): Promise<Uint8Array> {
  const clave = await crypto.subtle.importKey("raw", codificador.encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", clave, codificador.encode(datos)));
}

/** Compara sin dar pistas por el tiempo que tarda. */
function iguales(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export async function crearToken(secreto: string, banco: string, persona: string, segundos = 900): Promise<{ token: string; caduca: number }> {
  const caduca = Math.floor(Date.now() / 1000) + Math.min(Math.max(segundos, 60), 86_400);
  const datos = b64url(codificador.encode(JSON.stringify({ b: banco, p: persona, exp: caduca })));
  return { token: `${datos}.${b64url(await firma(secreto, datos))}`, caduca };
}

export async function leerToken(secreto: string, token: string): Promise<{ b: string; p: string; exp: number } | null> {
  const [datos, f] = token.split(".");
  if (!datos || !f) return null;
  try {
    if (!iguales(await firma(secreto, datos), deB64url(f))) return null;
    const t = JSON.parse(new TextDecoder().decode(deB64url(datos)));
    return typeof t.exp === "number" && t.exp > Date.now() / 1000 ? t : null;
  } catch {
    return null;
  }
}

/** Claves de los bancos: secreto WILLO_CLAVES_BANCOS = {"banco-x": "clave larga", ...} */
export function claveDelBanco(clavesJson: string | undefined, banco: string): string | undefined {
  if (!clavesJson) return undefined;
  try {
    const v = JSON.parse(clavesJson)[banco];
    return typeof v === "string" && v.length >= 16 ? v : undefined;
  } catch {
    return undefined;
  }
}

/** ¿Quién llama? null = nadie con permiso. */
export async function permisoDe(cabecera: string | null | undefined, banco: string, claveBanco: string | undefined, secreto: string | undefined): Promise<Permiso | null> {
  const token = /^Bearer\s+(.+)$/i.exec(cabecera ?? "")?.[1]?.trim();
  if (!token) return null;
  if (claveBanco && iguales(codificador.encode(token), codificador.encode(claveBanco))) return { alcance: "banco" };
  if (secreto) {
    const t = await leerToken(secreto, token);
    if (t && t.b === banco) return { alcance: "persona", persona: t.p };
  }
  return null;
}
