# Willo

La voz del banco para quien la app se le hace difícil: un asistente de voz de marca blanca que explica el dinero con palabras sencillas, guía por la app del banco y avisa de posibles estafas. La persona decide.

Esta versión corre entera en **Cloudflare** y usa **Gemini** para la voz, la conversación y la lectura de fotos.

| Carpeta | Qué hay |
|---|---|
| [`app/`](app) | **La app**: Worker de Cloudflare con la API, Noa (Gemini) y las pantallas de la demo. Guía: [`app/README.md`](app/README.md). Para bancos: [`app/INTEGRACION.md`](app/INTEGRACION.md) |
| [`web/`](web) | Web de Willo (React + Vite). Se publica en Cloudflare |
| [`proyecto/`](proyecto) | **Todo lo demás**: presentación, marca y documentos (plan de negocio, Canvas, estudio de precios y diseño de la demo). Índice: [`proyecto/README.md`](proyecto/README.md) |

- Demo: https://app.willo.es
- Web: https://willo.es/
