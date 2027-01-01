import { abmelden } from "@/lib/ki/dienst";
import { gelesen, leer } from "@/lib/ki/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Die KI meldet sich ab (RFC 7009). Ob es den Schlüssel gab, sagen wir nicht. */
export async function POST(req: Request): Promise<Response> {
  const schluessel = new URLSearchParams((await gelesen(req, 16 * 1024)) ?? "").get("token");
  if (schluessel) await abmelden(schluessel);
  return leer(200);
}
