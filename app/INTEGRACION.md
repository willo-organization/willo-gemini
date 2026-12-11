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
```

Opcional en cualquier turno: `"interrumpido": true` (la persona cortó a Noa: no oyó entera su última respuesta), `"voz": false` y `"stream": true`.

**Sin `stream`**, la respuesta llega entera al final:

```json
{ "oido": "¿Cuánto me queda?", "texto": "Te quedan 210 € para tus cosas.",
  "audio": { "mime": "audio/wav", "base64": "…" },
  "herramientas": [{ "nombre": "consultar_huchas", "args": {}, "resultado": { … } }],
  "llamadas_cliente": [], "fin": false }
```

**Con `stream: true`** (lo que usa el SDK) llega NDJSON, una línea por cosa y en cuanto pasa. Así la voz empieza a sonar con la primera frase, mientras Noa sigue pensando:

```
{"tipo":"oido","texto":"¿Puedo comprar la entrada?"}
{"tipo":"texto","texto":"Vale, lo miro."}
{"tipo":"audio","frase":0,"formato":"pcm16","frecuencia":24000,"base64":"…"}   ← PCM de 16 bits, mono
{"tipo":"herramienta","nombre":"evaluar_compra","args":{…},"resultado":{…}}
{"tipo":"texto","texto":"Te quedan 165 €. Tú decides."}
{"tipo":"audio","frase":1,"formato":"wav","base64":"…"}                          ← de la caché: WAV entero
{"tipo":"sin_voz","frase":2,"texto":"…"}                                         ← sin audio: léelo con la voz del dispositivo
{"tipo":"fin","oido":"…","texto":"…","llamadas_cliente":[],"fin":false}
```

Si algo falla a medias llega `{"tipo":"error","status":502,"detail":"…"}`, y la conversación queda como estaba antes del turno.

- `llamadas_cliente`: herramientas de tu pantalla. Ejecútalas y manda sus `resultados` en otro turno.
- `herramientas`: lo que ha consultado Noa en el servidor (cuentas, antiestafas…), por si quieres pintarlo.
- Si la persona no ha dicho nada (ruido), `oido` llega vacío y la conversación no cambia.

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

Llámalo después de un toque de la persona: el navegador pide permiso del micro y no deja sonar audio sin un gesto.

Qué hace el SDK:
- **Manos libres**: detecta cuándo la persona termina de hablar, manda la frase y vuelve a escuchar.
- **Voz en directo**: reproduce la voz según llega, sin huecos. Si no llega audio, usa la voz del dispositivo.
- **Sin silencios**: si la respuesta tarda más de 300 ms, dice una frase corta de espera con la voz del asistente (`GET /voz/muletillas`, las del banco en `muletillas`). Se quita con `muletillas: false`.
- **Cortar a Noa**: si la persona habla mientras Noa habla o piensa, Noa se calla y la escucha. Desde tu pantalla, `noa.interrumpir()` hace lo mismo con un toque.
- **Conexión**: reintenta una vez si falla la red o el servidor está saturado. Si la conversación caducó, abre otra sin que se note.
- Otros avisos: `alHerramienta` (lo que ha consultado Noa, para pintar la pantalla sin otra petición), `alNivel` (volumen del micro, para animarlo) y `alError`.

## 5. Otras formas de usar Noa

- **App nativa (iOS/Android):** las mismas llamadas HTTP. Graba en WAV o en el formato que tengas (Gemini acepta wav, mp3, aac, ogg, flac…) y reproduce el WAV de respuesta.
- **Chat (web, WhatsApp del banco…):** `canal: "texto"` y turnos con `texto`. No se genera audio.
- **Teléfono:** `canal: "telefono"` y `voz.formato: "mulaw"`. La plataforma de telefonía manda el audio del turno y reproduce la respuesta.
- **Solo las cuentas, sin IA:** las rutas de siempre (`/evaluar_compra`, `/evaluar_riesgo`, `/documentos/...`) devuelven cifras y un `texto_lectura_facil` que el banco puede enseñar o leer con su propia voz.

## 6. Límites

- **Por persona**: 40 peticiones de IA por minuto (conversación, voz, fotos, transcripción). Si se pasa, `429` con `texto_lectura_facil` y `Retry-After`.
- **Por banco y día**: tope de usos de la IA (`WILLO_LIMITE_DIARIO_IA`). En la demo pública, 4000. En los demás bancos, sin tope salvo que se ponga.
- **Tamaño**: 3,5 MB por petición (10 MB para fotos y audios sueltos). Una frase de audio, 2 MB en base64 como mucho.

## 7. Datos de las personas

Ahora cada banco arranca con su `semilla` (en la demo, `data/seed.json`). El estado se guarda en su Durable Object. Para un banco real, el siguiente paso es cambiar la semilla por su sistema: movimientos, ingresos y gastos fijos desde su API. Así Willo lee el dinero de verdad y sigue sin mover nunca ni un euro.
