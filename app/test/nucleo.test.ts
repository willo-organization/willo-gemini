import { beforeEach, describe, expect, it } from "vitest";
import { BANCOS } from "../src/bancos/config";
import { comprobar, euros, fernandezHuerta } from "../src/nucleo/easyread";
import { Estado } from "../src/nucleo/estado";
import { evaluarPago, evaluarTexto } from "../src/nucleo/estafas";
import { fijarHoy } from "../src/nucleo/fecha";
import { interpretar } from "../src/nucleo/gastos";
import { evaluarCompra, estadoHuchas, progresoMeta } from "../src/nucleo/huchas";
import { generarPdf, resumen } from "../src/nucleo/informe";
import { HOY } from "./ayuda";

let estado: Estado;
beforeEach(() => {
  fijarHoy(HOY);
  estado = new Estado(BANCOS.demo.semilla);
});
const javi = () => estado.persona("javi")!;

describe("lectura fácil", () => {
  it("escribe los euros en español", () => {
    expect(euros(80)).toBe("80 €");
    expect(euros(12.5)).toBe("12,50 €");
    expect(euros(4800)).toBe("4.800 €");
    expect(euros(1_000_000)).toBe("1.000.000 €");
  });
  it("las frases de Noa son fáciles de leer", () => {
    expect(fernandezHuerta("Te quedan 165 €. Tú decides.")).toBeGreaterThan(80);
    const r = comprobar("El incremento porcentual del 15 % de la cuota de mantenimiento se aplicará trimestralmente según las condiciones generales del contrato firmado.");
    expect(r.es_facil).toBe(false);
    expect(r.problemas.join(" ")).toContain("porcentajes");
  });
});

describe("huchas", () => {
  it("cuenta lo que queda este mes", () => {
    const mis = estadoHuchas(javi()).find((h) => h.id === "mis_cosas")!;
    expect(mis.quedan).toBe(210);
  });
  it("evalúa una compra sin recomendar", () => {
    const r = evaluarCompra(javi(), 45, "la entrada del concierto");
    expect(r.quedan_despues).toBe(165);
    expect(r.texto_lectura_facil).toBe("En la hucha de tus cosas te quedan 210 €. Si compras la entrada del concierto, te quedan 165 €. El dinero de la comida está aparte. Tú decides.");
  });
  it("recuerda lo pensado antes en la conversación", () => {
    const r = evaluarCompra(javi(), 45, "los zapatos", null, [{ concepto: "la entrada", importe: 45 }]);
    expect(r.quedan_antes).toBe(165);
    expect(r.quedan_despues).toBe(120);
    expect(r.texto_lectura_facil).toContain("Si compras también los zapatos, te quedan 120 €.");
  });
  it("si no llega, lo dice y no dice 'Tú decides'", () => {
    const r = evaluarCompra(javi(), 300, "la tele");
    expect(r.alcanza).toBe(false);
    expect(r.texto_lectura_facil).toContain("Te faltan 90 €.");
    expect(r.texto_lectura_facil).toContain("Faltan 23 días.");
    expect(r.texto_lectura_facil).not.toContain("Tú decides");
  });
  it("calcula los meses de una meta", () => {
    expect(progresoMeta({ id: "x", nombre: "Bici", importe: 120, ahorrado: 0, aporte_mensual: 20 }).meses_restantes).toBe(6);
  });
});

describe("escudo antiestafas", () => {
  it("un desconocido de Instagram con prisa es riesgo alto", () => {
    const r = evaluarPago(javi(), "Marcos", 200, "Un amigo nuevo de Instagram me pide 200 euros urgente para un billete");
    expect(r.nivel_riesgo).toBe("alto");
    expect(r.bloquea).toBe(false);
    expect(r.senales.map((s: any) => s.id)).toEqual(expect.arrayContaining(["destinatario_nuevo", "relacion_nueva", "urgencia"]));
  });
  it("entiende palabras con tilde como palabras enteras", () => {
    const r = evaluarPago(javi(), "Ana", 20, "Es para el cumpleaños de mamá, me lo devolverá");
    expect(r.senales.map((s: any) => s.id)).toContain("prestamo");
    expect(r.nivel_riesgo).toBe("bajo");
  });
  it("número desconocido que dice ser Ana", () => {
    const r = evaluarPago(javi(), "Ana", 50, "Hola soy Ana, este es mi número nuevo", "+34 699 999 999");
    expect(r.senales[0].explicacion).toBe("Dice que es Ana, pero no tienes guardado este número.");
    expect(r.nivel_riesgo).toBe("alto");
  });
  it("carta falsa de la Seguridad Social con un gmail", () => {
    const r = evaluarTexto("Seguridad Social: envíe foto del DNI por ambas caras a ayudas.seg.social@gmail.com");
    expect(r.senales.map((s: any) => s.id)).toEqual(expect.arrayContaining(["datos_personales", "correo_no_oficial"]));
    expect(r.nivel_riesgo).toBe("alto");
  });
});

describe("gastos dictados", () => {
  it("entiende la frase", () => {
    expect(interpretar("He pagado 45 euros de luz de Javi")).toMatchObject({ importe: 45, hucha: "casa", concepto: "Luz" });
    expect(interpretar("12,50 € en la peluquería")).toMatchObject({ importe: 12.5, hucha: "mis_cosas", concepto: "Peluqueria" });
    expect(interpretar("20 euros para el regalo de Marta")).toMatchObject({ hucha: "mis_cosas", concepto: "Regalo" });
    expect(interpretar("30 euros de clases de Marta")).toMatchObject({ concepto: "Clases" });
  });
});

describe("informe anual", () => {
  it("resume el año y hace un PDF", async () => {
    const r = resumen(javi(), 2026);
    expect(r.total_ingresos).toBe(980 * 11);
    const pdf = await generarPdf(javi(), javi().circulo_apoyo[0], 2026);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(2000);
  });
});
