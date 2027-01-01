// Welche KI sich mit dem Tracker verbinden darf, und wohin ihr Einmalcode geht (docs/KI-VERBINDEN.md).
//
// Ohne Node, ohne Datenbank, ohne „@/“: Die App, die Tests und der Pförtner auf Cloudflare (cloudflare/src) lesen
// dieselbe Datei.

export const ANBIETER = {
  claude: { name: "Claude", ziel: /^https:\/\/claude\.(?:ai|com)\/api\/mcp\/auth_callback$/ },
  // Läuft auf dem eigenen Rechner und wartet dort auf den Code (RFC 8252, 7.3).
  "claude-code": { name: "Claude Code", ziel: /^http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}\/callback$/ },
  chatgpt: {
    name: "ChatGPT",
    ziel: /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]{1,128})$/,
  },
} as const;
export type Anbieter = keyof typeof ANBIETER;
export const ALLE_ANBIETER = Object.keys(ANBIETER) as Anbieter[];

export const istAnbieter = (x: unknown): x is Anbieter => typeof x === "string" && (ALLE_ANBIETER as string[]).includes(x);

/** Gehört die Adresse zu diesem Anbieter? Sonst gäbe sich jemand als „Claude“ aus und bekäme den Schlüssel. */
export const zielErlaubt = (anbieter: Anbieter, ziel: string): boolean => ANBIETER[anbieter].ziel.test(ziel);

/** Der eine Anbieter, zu dem alle Adressen gehören. */
export const anbieterVon = (ziele: readonly unknown[]): Anbieter | null =>
  ziele.length === 0
    ? null
    : ALLE_ANBIETER.find((a) => ziele.every((x) => typeof x === "string" && zielErlaubt(a, x))) ?? null;
