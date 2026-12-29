// Regelmäßiges Nachfragen beim Server nur, solange jemand davor sitzt.
//
// Jedes offene Fenster fragt alle 30 Sekunden nach (Glocke, laufende Zeit), auch
// ein vergessenes. Auf einem Server, der ohne Zugriffe schläft (cloudflare/README.md),
// hielte ein einziges davon ihn Tag und Nacht wach. Nach fünf Minuten ohne Eingabe
// oder in einem verdeckten Fenster fällt das Nachfragen darum aus. Kommt jemand
// zurück, holen Glocke und Zeit beim Fokus von selbst nach.

export const POLL_IDLE_MS = 5 * 60 * 1000;

/** Reine Regel, damit sie ohne Browser prüfbar ist. */
export function shouldPoll(visible: boolean, lastInput: number, now: number): boolean {
  return visible && now - lastInput < POLL_IDLE_MS;
}

const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "scroll", "touchstart"] as const;
let lastInput = 0;

/** Darf dieses Fenster gerade nachfragen? Merkt sich ab dem ersten Aufruf die Eingaben. */
export function pollAllowed(now: number = Date.now()): boolean {
  if (typeof window === "undefined") return false;
  if (!lastInput) {
    lastInput = now;
    for (const ev of INPUT_EVENTS) {
      window.addEventListener(ev, () => (lastInput = Date.now()), { passive: true });
    }
  }
  return shouldPoll(document.visibilityState === "visible", lastInput, now);
}
