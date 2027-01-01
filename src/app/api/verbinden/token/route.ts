import { instanceUrl } from "@/lib/instance-url";
import { istAnbieter } from "@/lib/ki/anbieter";
import { einloesen, erneuern } from "@/lib/ki/dienst";
import { fehler, gelesen, istHier, istSchluessel, json } from "@/lib/ki/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Einmalcode gegen Schlüssel, oder eine Erneuerung. Warum etwas nicht gilt, verrät die Antwort nicht. */
export async function POST(req: Request): Promise<Response> {
  const text = /^application\/x-www-form-urlencoded\b/i.test(req.headers.get("content-type") ?? "")
    ? await gelesen(req, 16 * 1024)
    : null;
  if (text === null) return fehler(400, "invalid_request", "Send application/x-www-form-urlencoded.");
  const p = new URLSearchParams(text);
  const anbieter = p.get("client_id");
  if (!istAnbieter(anbieter)) return fehler(400, "invalid_client", "Unknown client_id. Please register first.");
  if (!istHier(p.get("resource"), instanceUrl())) return fehler(400, "invalid_target", "Tokens are only valid for this tracker.");

  const [art, code, alt] = [p.get("grant_type"), p.get("code"), p.get("refresh_token")];
  if (art !== "authorization_code" && art !== "refresh_token") {
    return fehler(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
  let neu = null;
  if (art === "authorization_code" && istSchluessel("code", code)) {
    neu = await einloesen({ code, anbieter, ziel: p.get("redirect_uri") ?? "", pruefwort: p.get("code_verifier") ?? "" });
  }
  if (art === "refresh_token" && istSchluessel("erneuern", alt)) neu = await erneuern(alt, anbieter);
  if (!neu) return fehler(400, "invalid_grant", "This code or token is not valid any more. Please connect again.");
  return json(200, {
    access_token: neu.zugriff,
    token_type: "Bearer",
    expires_in: neu.giltSekunden,
    refresh_token: neu.erneuern,
    scope: neu.umfang.replaceAll(",", " "),
  });
}
