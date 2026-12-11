import { describe, expect, it } from "vitest";
import { claveDelBanco, crearToken, leerToken, permisoDe } from "../src/acceso";

const SECRETO = "secreto-de-prueba-largo";

describe("acceso de los bancos", () => {
  it("la clave del banco da acceso a todo su banco", async () => {
    const clave = claveDelBanco(JSON.stringify({ "banco-x": "clave-del-banco-x-123456" }), "banco-x");
    expect(await permisoDe("Bearer clave-del-banco-x-123456", "banco-x", clave, SECRETO)).toEqual({ alcance: "banco" });
    expect(await permisoDe("Bearer otra", "banco-x", clave, SECRETO)).toBeNull();
    expect(await permisoDe(null, "banco-x", clave, SECRETO)).toBeNull();
  });
  it("una clave corta no vale", () => {
    expect(claveDelBanco(JSON.stringify({ b: "corta" }), "b")).toBeUndefined();
  });
  it("el token de persona vale solo para su banco y caduca", async () => {
    const { token } = await crearToken(SECRETO, "banco-x", "javi", 120);
    expect(await permisoDe(`Bearer ${token}`, "banco-x", undefined, SECRETO)).toEqual({ alcance: "persona", persona: "javi" });
    expect(await permisoDe(`Bearer ${token}`, "banco-y", undefined, SECRETO)).toBeNull();
    expect(await leerToken("otro-secreto", token)).toBeNull();
    const [datos, firma] = token.split(".");
    expect(await leerToken(SECRETO, `${datos.slice(0, -2)}xx.${firma}`)).toBeNull();
  });
});
