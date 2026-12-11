# Willo · la app (Cloudflare + Gemini)

La app de Willo con su asistente de voz **Noa**. Todo corre en **Cloudflare Workers** y toda la IA es **Gemini**:

| Qué | Antes | Ahora |
|---|---|---|
| Servidor | Python (FastAPI) en Render | Worker de Cloudflare (TypeScript) + un Durable Object por banco |
| Voz de Noa | ElevenLabs Agents | Gemini TTS (`gemini-3.8-flash-lite-tts`) |
| Entender lo que dice la persona | ElevenLabs Scribe | Gemini (`gemini-3.1-flash-lite`, acepta audio) |
| Razonar y usar herramientas | El modelo del agente de ElevenLabs | Gemini (`gemini-3.1-flash-lite`, el más barato) |
| Leer fotos de papeles y mensajes | Claude Haiku | Gemini (`gemini-3.1-flash-lite`, acepta imágenes) |
| Dirección | https://willo-sfh4.onrender.com | **https://app.willo.es** |

Lo que no cambia: **las cuentas las hace el código, nunca el modelo**. Las pantallas de la demo y la API responden igual que antes (los tests del backend de Python pasan contra el Worker nuevo).

- Demo: https://app.willo.es (lleva a `/demo/banco`)
- Integrar Willo en un banco (API, tokens, SDK de voz, teléfono): [`INTEGRACION.md`](INTEGRACION.md)

## Cómo está hecho

```
Navegador / app del banco / teléfono
        │
        ▼
Worker (src/index.ts) ── /demo, /static, /sdk/noa.js  → archivos (public/)
        │                 /api/...            → banco "demo"
        │                 /v1/bancos/{banco}/ → con clave del banco o token de persona (src/acceso.ts)
        ▼
Durable Object del banco (src/banco-do.ts)  ← datos de sus personas y conversaciones, en SQLite
        │
        ├── API (src/api.ts) ─ servicio.ts ─ núcleo (src/nucleo/): huchas, límites, antiestafas, círculo, informe PDF…
        └── Noa (src/noa/): agente.ts (turnos y herramientas) · gemini.ts (API de Gemini) · prompt.ts · voz.ts
```

| Carpeta | Qué hay |
|---|---|
| `src/nucleo/` | Las reglas de Willo, sin IA ni HTTP: cuentas de las huchas, límites del dinero, escudo antiestafas, círculo de apoyo, compras, documentos, informe PDF (pdf-lib), lectura fácil |
| `src/servicio.ts` | Operaciones que usan a la vez la API y las herramientas de Noa (mismas cifras por voz, por chat o en pantalla) |
| `src/api.ts` | Todas las rutas (Hono) |
| `src/noa/` | Noa: conversación por turnos, herramientas, prompt, cliente de Gemini, voz |
| `src/bancos/config.ts` | Cada banco: nombre del asistente, voces, datos, si es público, webs permitidas |
| `public/static/` | Pantallas de la demo (las mismas de siempre) |
| `public/sdk/noa.js` | SDK de voz para el navegador: micrófono manos libres, voz de Noa y herramientas de pantalla |
| `scripts/empaquetar-archivos.mjs` | Mete `public/` dentro del Worker (`src/archivos.generado.ts`, no se sube al repo). Wrangler lo lanza solo antes de `dev` y `deploy` |
| `data/seed.json` | Datos inventados de Javi y Lucía |
| `test/` | Tests (Vitest). Gemini es falso: no gastan dinero ni necesitan clave |
| `scripts/` | Cifras de lectura fácil para la presentación |

### Cómo habla Noa

1. El SDK escucha el micro y detecta cuándo la persona deja de hablar (750 ms de silencio). Manda la frase en WAV (16 kHz).
2. En el servidor, a la vez: Gemini razona **con el audio** y otra llamada lo transcribe (para enseñarlo y guardarlo). Así no se espera a la transcripción.
3. Gemini (Flash-Lite, pensando lo mínimo) decide qué decir y qué herramientas usar. Las herramientas de datos (`consultar_huchas`, `evaluar_compra`, `evaluar_pago`…) se ejecutan en el servidor con el mismo código que la API, y la pantalla se entera por un evento. Las de pantalla (`abrir_camara`, `responder_documento`) las ejecuta la app.
4. La respuesta llega **en directo** (NDJSON). Cada respuesta del modelo pasa por Gemini TTS en streaming (una sola petición, para gastar poca cuota) y empieza a sonar en cuanto llega el primer trozo. Las frases que se repiten (saludos, frases fijas) salen de una caché, sin gastar modelo.
5. Para que no haya silencio mientras piensa: si a los 300 ms no ha empezado a hablar, la app dice una frase corta de espera («Un momento.», «Vale, lo miro.») con la misma voz de Noa. Esas frases se generan una vez por voz (`/voz/muletillas`) y salen de la caché. Noa sabe que ya se han dicho y no empieza repitiéndolas.
6. Si la persona habla mientras Noa habla, o toca el micro, Noa se calla y la escucha.

La conversación se guarda en el Durable Object del banco: el historial, lo que ya ha pensado comprar (para restarlo) y las llamadas a herramientas en curso. Los turnos de una misma conversación van de uno en uno. Si uno falla a medias, la conversación vuelve a como estaba. Se borra sola a las 6 horas sin uso.

### Seguridad

- Demo pública: límite de IA por persona y minuto (rate limiting de Cloudflare) y un tope diario de usos en el banco, para que nadie gaste la cuota de Gemini.
- Bancos privados: clave del banco o token de persona firmado y con caducidad (`src/acceso.ts`).
- Tamaño máximo de cada petición, comprobado antes de leerla.
- Pantallas con CSP: solo se ejecutan sus propios scripts, por su huella SHA-256, que se calcula al empaquetar. Además: `nosniff`, HSTS, `Permissions-Policy` (micro y cámara solo para Willo) y `frame-ancestors 'self'`.
- Los errores no enseñan detalles internos. Las fotos y el audio no se guardan: en el historial solo queda el texto.

## Probar en tu ordenador

```bash
cd app
npm install
cp .dev.vars.example .dev.vars     # y pon tu GEMINI_API_KEY (https://aistudio.google.com/apikey)
npm run dev                        # http://localhost:8787
```

- http://localhost:8787/demo/banco · la app del banco con Willo dentro
- http://localhost:8787/demo · móvil de Javi («Hablar con Noa»)
- http://localhost:8787/demo/apoyo · móvil de Ana (avisos e informe PDF)

Sin `GEMINI_API_KEY` funciona todo menos la IA: la pantalla usa la frase del guion, la multa de ejemplo y la voz del navegador.

Para empezar de cero: `POST /api/demo/reset`. Si varias personas usan la demo a la vez, comparten los mismos datos.

## Tests

```bash
cd app
npm test            # Vitest: núcleo, documentos, Noa (turnos, herramientas, voz) y acceso
npm run check       # empaqueta public/ y comprueba los tipos de TypeScript
```

GitHub Actions lo pasa en cada PR (`.github/workflows/app.yml`).

Cifras de lectura fácil de la presentación (texto original frente a lo que dice Noa): `npm run cifras`, o `npm run cifras -- "texto de un papel"`.

## Publicar en Cloudflare

Una vez:

1. **Workers & Pages → Create → Import a repository** → `willo-organization/willo-gemini`.
   - Root directory: `app`
   - Build command: *(vacío)* · Deploy command: `npx wrangler deploy`
   - Con esto, cada fusión en `main` se publica sola, y cada PR tiene su versión de prueba.
2. **Secretos** (Settings → Variables and Secrets, tipo *Secret*), o desde `app/`:
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   ```
3. El dominio `app.willo.es` está en `wrangler.jsonc` (`routes`): Cloudflare crea el DNS y el certificado al publicar, porque `willo.es` ya está en esta cuenta de Cloudflare.

Desde tu ordenador también vale: `cd app && npx wrangler login && npx wrangler deploy`.

Todo cabe en el **plan gratuito** de Workers (los Durable Objects con SQLite son gratis). Con muchos usuarios: plan Workers Paid, 5 $ al mes.

### Variables

| Variable | Dónde | Para qué |
|---|---|---|
| `GEMINI_API_KEY` | Secreto | Clave de Gemini. Sin ella, la demo va sin IA |
| `GEMINI_MODELO` | `wrangler.jsonc` | Razona, transcribe y lee fotos. Por defecto `gemini-3.1-flash-lite` (el más barato para proyectos nuevos) |
| `GEMINI_MODELO_VOZ` | `wrangler.jsonc` | Voz. Por defecto `gemini-3.8-flash-lite-tts` (la voz más barata) |
| `ELEVENLABS_API_KEY` | Secreto, opcional | ElevenLabs como otro motor de voz y transcripción de reserva (Scribe) |
| `VOZ_MOTORES` | Opcional | Orden de los motores de voz. Por defecto `gemini,elevenlabs`; `elevenlabs,gemini` para que hable primero ElevenLabs |
| `ELEVENLABS_VOICE_ID`, `ELEVENLABS_VOICE_ID_MASCULINA`, `ELEVENLABS_TTS_MODEL` | Opcionales | Voces y modelo de ElevenLabs (por defecto, las de la demo de siempre y `eleven_flash_v2_5`) |
| `ELEVENLABS_AGENT_ID` | Opcional | Para el banco que quiera un agente de ElevenLabs Agents (`elevenlabs/`) |
| `GEMINI_MODELO_VOZ_RESERVA` | `wrangler.jsonc` | Voz de reserva si la principal se queda sin cuota. Por defecto `gemini-3.8-flash-tts` (su propia cuota; algo más cara). `ninguno` para no usarla |
| `GEMINI_MODELO_DOCUMENTOS` | Opcional | Otro modelo solo para leer fotos, si el barato lee mal (p. ej. `gemini-3.6-flash`) |
| `WILLO_HOY` | `wrangler.jsonc` | Fecha fija de la demo (`2026-11-08`) |
| `WILLO_LIMITE_DIARIO_IA` | Opcional | Usos de la IA al día por banco. Por defecto 4000 en la demo pública y sin tope en los demás |
| `WILLO_CLAVES_BANCOS`, `WILLO_SECRETO_TOKENS` | Secretos | Solo para bancos de verdad: ver [`INTEGRACION.md`](INTEGRACION.md) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID_DEMO` | Secretos, opcionales | Los avisos a Ana llegan también por Telegram |
| `WILLO_TELEFONO_JAVI` | Secreto, opcional | Teléfono de verdad para el botón «Llamar a Javi» |

Si Google cambia el nombre de un modelo, basta con cambiar la variable: no hay que tocar el código.

### Motores de voz: Gemini y ElevenLabs

La voz de Noa puede salir de **Gemini TTS** o de **ElevenLabs**, todo desde el mismo Worker de Cloudflare (`src/noa/voz.ts`).
Cada banco pone el orden en `motoresVoz` (o con `VOZ_MOTORES`). Si un motor se queda sin cuota o falla, habla el siguiente, y el agotado descansa 10 minutos. Solo si ninguno puede, Noa usa la voz del dispositivo.
- Gemini tiene, además, su propio modelo de reserva (`GEMINI_MODELO_VOZ_RESERVA`).
- Si Gemini no puede transcribir, transcribe **Scribe** de ElevenLabs.
- Quien quiera el agente completo de **ElevenLabs Agents** tiene el prompt y las herramientas en [`elevenlabs/`](elevenlabs), apuntando a la API de Willo en Cloudflare. El Worker le da la URL firmada: `GET /voz/signed-url`.

Lo que no cambia: Noa **piensa** siempre con Gemini (Flash-Lite), y las cuentas las hace el código.

### Voces

La voz se elige por banco en `src/bancos/config.ts`. En la demo: **Sulafat** (cálida) para Noa y **Achird** (cercana) como voz de hombre. Otras voces de Gemini que encajan con lectura fácil: Vindemiatrix (amable), Achernar (suave), Despina (suave), Schedar (estable). Todas hablan español. El estilo («cálida, clara y tranquila…») también está en la configuración del banco. La velocidad que elige la persona en ajustes se le dice al modelo con palabras («habla despacio»).

### Cuánto cuesta

Precios de Gemini (diciembre de 2026, por millón de tokens). Hay que revisarlos en https://ai.google.dev/gemini-api/docs/pricing:

| Modelo | Entrada | Salida |
|---|---|---|
| `gemini-3.1-flash-lite` | 0,25 $ texto e imagen · 0,50 $ audio | 1,50 $ |
| `gemini-3.8-flash-lite-tts` | 0,50 $ (1 $ desde el 1-1-2027) | 6 $ de audio (12 $ desde el 1-1-2027) |

**Cuota de voz:** Gemini limita las peticiones de voz por minuto según el nivel del proyecto (con el nivel actual, unas 10 al minuto). Cada respuesta de Noa es una petición, y las frases repetidas salen de la caché. Si se agota, Noa sigue con la voz del dispositivo hasta el minuto siguiente. Para más personas a la vez, subid el nivel del proyecto en Google AI Studio (Usage & Billing).

Un turno de conversación (transcribir + razonar + unos 6 segundos de voz) sale por **unos 0,2 céntimos**. La mayor parte es la voz. Leer una foto cuesta menos de 0,1 céntimos.

## API principal

Las rutas de siempre, en `/api/...` para la demo y en `/v1/bancos/{banco}/...` para cualquier banco.

| Ruta | Qué hace |
|---|---|
| `GET /personas/{id}/presupuesto` | Lo que queda en cada hucha |
| `POST /personas/{id}/evaluar_compra` | ¿Puedo comprarlo? Cifras y texto en lectura fácil |
| `POST /personas/{id}/decisiones` | Guarda la decisión y avisa al círculo si ella quiere |
| `POST /personas/{id}/evaluar_riesgo` | Escudo antiestafas |
| `POST /personas/{id}/documentos/leer` | Lee la foto de un papel o un pantallazo (Gemini) |
| `POST /personas/{id}/documentos/confirmar` | Cuentas con lo leído, cuando la persona dice que es correcto |
| `GET/PUT /personas/{id}/circulo` | Ver o cambiar el círculo de apoyo |
| `GET /personas/{id}/avisos` | Avisos recibidos por el círculo |
| `POST /personas/{id}/gastos` | Gasto dictado por la persona de apoyo (N3+) |
| `GET /personas/{id}/informe_anual?preparado_por=` | PDF para el juzgado (N3+) |
| `GET /personas/{id}/metas` | Metas de ahorro |
| `POST /personas/{id}/noa/sesiones` | Abre una conversación con Noa |
| `POST /personas/{id}/noa/sesiones/{sesion}/turnos` | Un turno: texto, audio, contexto o resultados de herramientas |
| `POST /voz/decir` | Texto → voz de Noa (WAV) |
| `POST /gastos/transcribir` | Audio → texto |
| `POST /lectura_facil/comprobar` | Índice Fernández-Huerta y reglas de lectura fácil |

## Principios

- Apoyo, no sustitución: la app nunca decide por la persona. Willo avisa, la persona decide.
- Límites del dinero (`src/nucleo/limites.ts`): ninguna hucha puede quedar en negativo; más de 1.000 € en un día se avisa siempre al círculo de apoyo; más de 1.000.000 € es un error y no se apunta.
- El modelo explica; las cifras salen siempre de las herramientas. Las fotos no se guardan. Los contactos del móvil nunca van a la IA.
- No detectamos emociones por la voz y la voz nunca sirve como firma.
- Pictogramas de [ARASAAC](https://arasaac.org) solo para la demo (licencia no comercial), citando la fuente.
