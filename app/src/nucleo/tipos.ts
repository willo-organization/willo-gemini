/** Forma de los datos de una persona. Son los mismos campos que data/seed.json (y que la API devuelve). */

export interface Hucha {
  id: string;
  nombre: string;
  pictograma: string;
  limite_mensual: number;
}

export interface Movimiento {
  fecha: string;
  concepto: string;
  importe: number;
  tipo: "ingreso" | "gasto";
  hucha: string | null;
  destinatario: string | null;
  registrado_por: string;
  meta?: string;
  texto_original?: string;
}

export interface GastoRecurrente {
  concepto: string;
  importe: number;
  hucha: string;
  dia: number;
  destinatario?: string;
  pictograma?: string;
  corto?: string;
}

export interface Miembro {
  id: string;
  nombre: string;
  relacion: string;
  nivel: number;
  otorgado_por: string;
  consiente_avisos_estafa?: boolean;
  alcance_documento?: string[];
  documento?: string;
  telefono?: string;
  telegram_chat_id?: string;
}

export interface Meta {
  id: string;
  nombre: string;
  importe: number;
  ahorrado: number;
  aporte_mensual: number;
}

export interface Aviso {
  id: string;
  fecha: string;
  para: string;
  para_nombre: string;
  para_ids: string[];
  para_nombres: string[];
  tipo: string;
  estado: string;
  resultado: { enviado: boolean } | null;
  texto: string;
  [extra: string]: unknown;
}

export interface CompraPendiente {
  id: string;
  concepto: string;
  importe: number;
  hucha: string;
  fecha: string;
  caduca: string;
}

export interface Contacto {
  nombre: string;
  telefono: string;
}

export interface Persona {
  id: string;
  nombre: string;
  tipo: string;
  pronombre?: string;
  telefono?: string;
  saldo_inicial_anio?: number;
  ingresos_mensuales?: { concepto: string; importe: number; dia: number }[];
  huchas: Hucha[];
  gastos_recurrentes?: GastoRecurrente[];
  movimientos_mes_actual?: { concepto: string; importe: number; hucha: string; fecha_dia: number; destinatario?: string }[];
  destinatarios_conocidos?: string[];
  circulo_apoyo: Miembro[];
  metas?: Meta[];
  contactos?: Contacto[];
  movimientos: Movimiento[];
  decisiones: Record<string, any>[];
  avisos: Aviso[];
  compras_pendientes: CompraPendiente[];
  compras_seq?: number;
  pausa_para_pensar?: { activa: boolean; desde_importe: number };
  [extra: string]: unknown;
}

/** Error que la API convierte en una respuesta HTTP con su código y el texto (en lectura fácil si es para la persona). */
export class ErrorApi extends Error {
  constructor(public status: number, mensaje: string, public cuerpo?: Record<string, unknown>) {
    super(mensaje);
  }
}
