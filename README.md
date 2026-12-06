# Willo

La voz del banco para quien la app se le hace difícil: un asistente de voz de marca blanca que explica el dinero con palabras sencillas, guía por la app del banco y avisa de posibles estafas. La persona decide.

| Carpeta | Qué hay |
|---|---|
| [`backend/`](backend) | **La app**: API (FastAPI), pantallas de la demo, datos y tests. Se publica en Render. |
| [`app/`](app) | Resto de lo técnico: agente de voz Noa (ElevenLabs), Docker, plantilla de claves y la guía para arrancar la app ([`app/README.md`](app/README.md)). |
| [`web/`](web) | Web de Willo (React + Vite). Se publica en Cloudflare. |
| [`proyecto/`](proyecto) | **Todo lo demás**: presentación, marca y documentos (plan de negocio, Canvas, estudio de precios y diseño de la demo). Índice: [`proyecto/README.md`](proyecto/README.md). |

`backend/` y `web/` están en la raíz porque Render y Cloudflare publican desde ahí. `wrangler.jsonc` en la raíz es solo para las versiones de prueba de Cloudflare.

- Demo: https://willo-sfh4.onrender.com/demo/banco
- Web: https://willo.es/
