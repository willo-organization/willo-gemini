# Willo · dominio, cuentas y servicios

Lo esencial para no perder nada: dónde está cada cosa, cuánto cuesta y cuándo caduca. Sin contraseñas ni claves: esas no van nunca al repositorio.

## Dominio: willo.es

| Dato | Valor |
|---|---|
| Registrador | [DonDominio](https://www.dondominio.com) |
| Titular | Shengyu Nolan (a su nombre hasta que haya empresa; entonces se cambia el titular) |
| Registrado | 06/12/2026 |
| **Caduca** | **06/12/2027** |
| Precio | **8,41 € al año** |
| Renovación | Manual → **pasar a automática** |
| Servidores DNS | `heather.ns.cloudflare.com` y `todd.ns.cloudflare.com` (Cloudflare) |
| Bloqueo de modificaciones | Activar cuando Cloudflare marque el dominio como activo (si está activo, no deja cambiar los DNS) |

Si la renovación sigue en manual, renovar antes del 06/12/2027: un .es caducado lo puede registrar otra persona.

## Cuentas

| Servicio | Cuenta | Para qué |
|---|---|---|
| Correo del proyecto | willo.admin@gmail.com | Correo de contacto por ahora, hasta tener uno con el dominio (por ejemplo, hola@willo.es) |
| Cloudflare | willo.admin@gmail.com | DNS de willo.es y la web (Worker `willo`) |
| DonDominio | Cuenta de Shengyu Nolan | Registro y renovación de willo.es |
| Cloudflare (Worker `willo-app`) | willo.admin@gmail.com | La app de Willo en https://app.willo.es |
| Google AI Studio (Gemini) | La cuenta de Google donde se cree la clave (mejor willo.admin@gmail.com) | Clave de la API de Gemini: voz, conversación y lectura de fotos |

## Servicios

| Qué | Dónde | Coste |
|---|---|---|
| Web | Cloudflare Workers, se publica desde `web/` al fusionar en `main`. https://willo.es (antes https://willo.willo-admin.workers.dev) | Gratis |
| Demo de la app | Cloudflare Workers (Worker `willo-app` con un Durable Object por banco), se publica desde `app/` al fusionar en `main`. https://app.willo.es | Gratis (plan Free de Workers). Arranca al momento: ya no hay que abrirla antes de presentar. Con muchos usuarios, Workers Paid: 5 $ al mes |
| IA de Noa | Gemini: `gemini-3.1-flash-lite` (razona, transcribe y lee fotos) y `gemini-3.8-flash-lite-tts` (voz) | De pago por uso: unos 0,2 céntimos por turno de conversación. Ver `app/README.md` |
| Certificado HTTPS | Cloudflare | Gratis |

## Pendiente

- [x] Red.es publicó los DNS de Cloudflare: willo.es activo en Cloudflare (07/12/2026).
- [x] Conectar `willo.es` y `www.willo.es` a la web: están en `routes` de `web/wrangler.jsonc`, se aplican al publicar.
- [ ] Pasar la renovación del dominio a automática.
- [ ] Activar el bloqueo de modificaciones en DonDominio.
- [ ] Correo con el dominio (Zoho Mail gratis o Google Workspace, unos 7 € por persona al mes).
- [ ] Más adelante: registrar la marca «Willo» en la OEPM.
- [x] Publicar la app en Cloudflare (Worker `willo-app` en https://app.willo.es, 11/12/2026).
- [ ] Poner el secreto `GEMINI_API_KEY` en el Worker `willo-app` (sin él, la demo va sin voz ni IA).
- [ ] Conectar el repo a Workers Builds (Root directory `app`) para que cada fusión en `main` se publique sola.
- [ ] Cuando `app.willo.es` funcione, apagar el servicio de Render.
