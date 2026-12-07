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
| Render | — | Demo de la app (plan gratuito) |

## Servicios

| Qué | Dónde | Coste |
|---|---|---|
| Web | Cloudflare Workers, se publica desde `web/` al fusionar en `main`. https://willo.es (antes https://willo.willo-admin.workers.dev) | Gratis |
| Demo de la app | Render, se publica desde `backend/`. https://willo-sfh4.onrender.com/demo/banco | Gratis. Tras unos 15 minutos sin uso tarda hasta 1 minuto en arrancar: abrirla antes de presentar. El plan Starter (unos 7 $ al mes) lo evita |
| Certificado HTTPS | Cloudflare | Gratis |

## Pendiente

- [x] Red.es publicó los DNS de Cloudflare: willo.es activo en Cloudflare (07/12/2026).
- [x] Conectar `willo.es` y `www.willo.es` a la web: están en `routes` de `web/wrangler.jsonc`, se aplican al publicar.
- [ ] Pasar la renovación del dominio a automática.
- [ ] Activar el bloqueo de modificaciones en DonDominio.
- [ ] Correo con el dominio (Zoho Mail gratis o Google Workspace, unos 7 € por persona al mes).
- [ ] Más adelante: registrar la marca «Willo» en la OEPM.
