// Die Ablage (R2) für den Container: Anhänge und Sicherungen. Der Container erreicht
// sie unter http://ablage.intern, siehe tracker.ts. Diese Adresse gibt es nur in ihm,
// von außen führt kein Weg hierher. Löschen kann er nicht.
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import { BACKUP_PREFIX, storageKey } from "./rules";

export class Storage extends WorkerEntrypoint<Env> {
  async fetch(req: Request): Promise<Response> {
    const key = storageKey(new URL(req.url).pathname);
    if (!key) return new Response(null, { status: 404 });

    if (req.method === "GET") {
      const object = await this.env.STORAGE.get(key);
      if (!object) return new Response(null, { status: 404 });
      const body = new FixedLengthStream(object.size);
      this.ctx.waitUntil(object.body.pipeTo(body.writable).catch(() => undefined));
      return new Response(body.readable);
    }
    if (req.method === "HEAD") {
      const object = await this.env.STORAGE.head(key);
      return new Response(null, {
        status: object ? 200 : 404,
        headers: object ? { "content-length": String(object.size) } : {},
      });
    }
    if (req.method === "PUT") return this.put(key, req);
    return new Response(null, { status: 405 });
  }

  private async put(key: string, req: Request): Promise<Response> {
    const length = Number(req.headers.get("content-length") ?? NaN);
    if (!Number.isSafeInteger(length)) return new Response(null, { status: 411 });
    // Eine Sicherung wird nie überschrieben, auch nicht von einem Container, der es will.
    const onlyIf = key.startsWith(BACKUP_PREFIX) ? new Headers({ "if-none-match": "*" }) : undefined;
    let body: ReadableStream | ArrayBuffer = new ArrayBuffer(0);
    let copying: Promise<void> | undefined;
    if (length > 0 && req.body) {
      // R2 will vorher wissen, wie lang ein Strom ist.
      const fixed = new FixedLengthStream(length);
      copying = req.body.pipeTo(fixed.writable);
      copying.catch(() => undefined);
      body = fixed.readable;
    }
    const object = await this.env.STORAGE.put(key, body, { onlyIf });
    if (!object) return new Response(null, { status: 412 });
    await copying;
    return new Response(null, { status: 204 });
  }
}
