// Anhänge lesen und schreiben, wenn die Platte flüchtig ist (Cloudflare Container,
// cloudflare/README.md).
//
//   UPLOAD_REMOTE_URL leer (alle bisherigen Installationen)
//     → nur die eigene Platte unter UPLOAD_ROOT, genau wie vorher.
//   UPLOAD_REMOTE_URL="http://ablage.intern/anhaenge"
//     → jede Datei liegt ZUERST in der Ablage und dann auf der Platte. Beim Lesen
//       zählt die Platte; fehlt die Datei dort (nach einem Neustart), kommt sie aus
//       der Ablage und bleibt bis zum nächsten Neustart liegen.
//
// Beide Funktionen nehmen denselben absoluten Pfad wie readFile/writeFile, damit die
// Aufrufer nur ihren Import ändern. Ob jemand die Datei sehen darf, prüfen weiterhin
// die Aufrufer (download/*).

import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { UPLOAD_ROOT } from "@/lib/upload-paths";

/** Adresse einer Datei in der Ablage, null ohne UPLOAD_REMOTE_URL. */
export function remoteUploadUrl(
  abs: string,
  base: string | undefined = process.env.UPLOAD_REMOTE_URL
): string | null {
  const root = (base ?? "").trim().replace(/\/+$/, "");
  if (!root) return null;
  const rel = path.relative(path.resolve(UPLOAD_ROOT), path.resolve(abs));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("upload path outside UPLOAD_ROOT");
  }
  return `${root}/${rel.split(path.sep).map(encodeURIComponent).join("/")}`;
}

/** Wie writeFile. Nimmt die Ablage die Datei nicht an, scheitert der ganze Vorgang. */
export async function writeUpload(abs: string, bytes: Uint8Array): Promise<void> {
  const url = remoteUploadUrl(abs);
  if (url) {
    const res = await fetch(url, { method: "PUT", body: new Uint8Array(bytes), cache: "no-store" });
    if (!res.ok) throw new Error(`upload storage answered ${res.status}`);
  }
  await writeFile(abs, bytes);
}

/** Wie readFile. Fehlt die Datei überall, kommt derselbe Fehler wie von der Platte. */
export async function readUpload(abs: string): Promise<Buffer<ArrayBuffer>> {
  try {
    return await readFile(abs);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    const url = remoteUploadUrl(abs);
    if (!url) throw err;
    const res = await fetch(url, { cache: "no-store" });
    if (res.status === 404) throw err;
    if (!res.ok) throw new Error(`upload storage answered ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    // Nur eine Kopie für das nächste Mal. Ohne sie wird eben noch einmal geholt.
    await mkdir(path.dirname(abs), { recursive: true })
      .then(() => writeFile(abs, bytes))
      .catch(() => undefined);
    return bytes;
  }
}
