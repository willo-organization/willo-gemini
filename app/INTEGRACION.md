# Integrar Willo en un banco

Willo es de marca blanca: cada banco pone su nombre al asistente, elige su voz y lo mete donde quiera.
Por ejemplo, en su app nativa, en su web, en un chat o en una línea de teléfono. Todo va por la misma API.
Las cuentas, los límites y el escudo antiestafas son siempre el mismo código, se hable por donde se hable.

## 1. Dar de alta el banco

En `src/bancos/config.ts`, una entrada nueva:

```ts
"mi-banco": {
  id: "mi-banco",
  nombre: "Mi Banco",
  asistente: "Lía",                                   // cómo se llama aquí el asistente
  voces: { femenina: "Vindemiatrix", masculina: "Achird" },
  estiloVoz: "Voz cálida y tranquila, en español de España. Habla con calma y respeto.",
  semilla: { personas: [] },                          // en un banco real, las personas las da su sistema
  publico: false,                                     // pide clave o token
  origenes: ["https://www.mibanco.es"],               // webs que pueden llamar desde el navegador
},
```

Y su clave, como secreto del Worker (una clave larga, de 16 caracteres o más):

```bash
npx wrangler secret put WILLO_CLAVES_BANCOS      # {"mi-banco": "clave-larga-y-secreta"}
npx wrangler secret put WILLO_SECRETO_TOKENS     # otra clave larga, para firmar los tokens
```

Cada banco tiene su propio Durable Object: sus datos nunca se mezclan con los de otro.

## 2. Quién llama a la API

- **El servidor del banco** usa su clave: `Authorization: Bearer <clave>`. Puede usar todo su banco: `/v1/bancos/mi-banco/...`.
- **La app o la web de la persona** nunca lleva la clave. El servidor del banco le pide un token que solo vale para esa persona y caduca:

```http
POST /v1/bancos/mi-banco/personas/javi/token?segundos=900
Authorization: Bearer <clave del banco>

→ { "token": "eyJ…", "caduca": 1796995000 }
```

Con ese token (`Authorization: Bearer <token>`) la app solo puede usar las rutas `/personas/javi/...` y la voz.

## 3. Hablar con Noa

La conversación va por turnos. Sirve igual para voz, chat o teléfono.

**Abrir:**

```http
POST /v1/bancos/mi-banco/personas/javi/noa/sesiones
{ "canal": "voz", "nombre": "Javi", "saludo": true,
  "herramientas_cliente": ["abrir_camara"],
  "voz": { "voz": "femenina", "velocidad": 1, "formato": "wav" } }

→ { "sesion_id": "…", "asistente": "Lía", "texto": "Hola, Javi. Soy Lía. ¿Qué quieres saber de tu dinero?",
    "audio": { "mime": "audio/wav", "base64": "UklGR…" } }
```

- `canal`: `voz` (app o web), `texto` (chat: sin audio) o `telefono`.
- `herramientas_cliente`: lo que sabe hacer tu pantalla. Hay dos de serie: `abrir_camara` y `responder_documento`. Una app también puede quedarse una herramienta de datos para hacerla ella, como hace la demo con `evaluar_compra` para pintar las cifras.
- `voz: false` si no quieres audio. `formato: "mulaw"` da audio de 8 kHz para llamadas de teléfono.

**Cada turno** manda una de estas cosas:

```http
POST /v1/bancos/mi-banco/personas/javi/noa/sesiones/{sesion_id}/turnos
{ "audio": { "mime": "audio/wav", "base64": "…" } }     // lo que dice por el micro
{ "texto": "¿Cuánto me queda?" }                         // lo que escribe
{ "texto": "[Willo] Javi ha hecho una foto. …" }         // un aviso de tu app para que Noa lo cuente
{ "contexto": "Javi está en la pantalla de pagos." }     // un dato, sin respuesta
{ "resultados": [{ "id": "…", "resultado": "Se abre la cámara." }] }

→ { "oido": "¿Cuánto me queda?",
    "texto": "Te quedan 210 € para tus cosas.",
    "audio": { "mime": "audio/wav", "base64": "…" },
    "llamadas_cliente": [],                              // si no está vacía: ejecútalas y manda sus resultados
    "fin": false }                                       // true: Noa se ha despedido
```

**Cerrar:** `DELETE …/noa/sesiones/{sesion_id}`. Si no, se borra sola a las 6 horas.

## 4. Voz en una web o en una WebView: el SDK

```html
<script type="module">
  import { Conversacion } from "https://app.willo.es/sdk/noa.js";

  const noa = await Conversacion.iniciar({
    api: "https://app.willo.es/v1/bancos/mi-banco",
    persona: "javi",
    token,                                     // el token de persona que dio tu servidor
    nombre: "Javi",
    voz: { voz: "femenina", velocidad: 1 },
    herramientas: {
      abrir_camara: async () => { abrirCamara(); return "Se abre la cámara."; },
    },
    alMensaje: ({ fuente, texto }) => pintar(fuente, texto),   // "persona" | "noa"
    alCambiarModo: ({ modo }) => pintarMicro(modo),             // "escuchando" | "pensando" | "hablando"
    alTerminar: () => cerrarPantalla(),
  });

  // noa.enviarTexto("…");  noa.enviarContexto("…");  noa.silenciar(true);  await noa.terminar();
</script>
```

Llámalo después de un toque de la persona (el navegador pide permiso del micro y no deja sonar audio sin un gesto).
El SDK escucha en manos libres: detecta cuándo la persona termina de hablar, manda la frase, reproduce la voz de Noa y vuelve a escuchar. Mientras Noa habla no escucha. Si el audio no llega, usa la voz del navegador.

## 5. Otras formas de usar Noa

- **App nativa (iOS/Android):** las mismas llamadas HTTP. Graba en WAV o en el formato que tengas (Gemini acepta wav, mp3, aac, ogg, flac…) y reproduce el WAV de respuesta.
- **Chat (web, WhatsApp del banco…):** `canal: "texto"` y turnos con `texto`. No se genera audio.
- **Teléfono:** `canal: "telefono"` y `voz.formato: "mulaw"`. La plataforma de telefonía manda el audio del turno y reproduce la respuesta.
- **Solo las cuentas, sin IA:** las rutas de siempre (`/evaluar_compra`, `/evaluar_riesgo`, `/documentos/...`) devuelven cifras y un `texto_lectura_facil` que el banco puede enseñar o leer con su propia voz.

## 6. Datos de las personas

Ahora cada banco arranca con su `semilla` (en la demo, `data/seed.json`). El estado se guarda en su Durable Object. Para un banco real, el siguiente paso es cambiar la semilla por su sistema: movimientos, ingresos y gastos fijos desde su API. Así Willo lee el dinero de verdad y sigue sin mover nunca ni un euro.
