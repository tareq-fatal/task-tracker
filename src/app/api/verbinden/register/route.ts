import { instanceUrl } from "@/lib/instance-url";
import { leer, ohneDatenbank, REGISTER_WEG } from "@/lib/ki/oauth";

/** Eine KI holt sich ihre Kennung. Gespeichert wird dabei nichts. */
export const dynamic = "force-dynamic";
export const POST = async (req: Request) => (await ohneDatenbank(req, REGISTER_WEG, instanceUrl())) ?? leer(404);
