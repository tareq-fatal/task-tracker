import { instanceUrl } from "@/lib/instance-url";
import { leer, ohneDatenbank } from "@/lib/ki/oauth";

/** Wie sich eine KI anmeldet (docs/KI-VERBINDEN.md). */
export const dynamic = "force-dynamic";
export const GET = async (req: Request) => (await ohneDatenbank(req, new URL(req.url).pathname, instanceUrl())) ?? leer(404);
