/** Para los tests: lo mínimo de "cloudflare:workers" que usa el código (el Worker no corre en Cloudflare). */
export class DurableObject<E = unknown> {
  constructor(public ctx: unknown, public env: E) {}
}
