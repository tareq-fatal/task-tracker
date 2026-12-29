import { describe, expect, it } from "vitest";
import { POLL_IDLE_MS, pollAllowed, shouldPoll } from "./poll-idle";

describe("poll-idle", () => {
  it("fragt nach, solange das Fenster zu sehen ist und jemand etwas tut", () => {
    expect(shouldPoll(true, 1000, 1000 + POLL_IDLE_MS - 1)).toBe(true);
  });
  it("ruht nach fünf Minuten ohne Eingabe und in verdeckten Fenstern", () => {
    expect(shouldPoll(true, 1000, 1000 + POLL_IDLE_MS)).toBe(false);
    expect(shouldPoll(false, 1000, 1001)).toBe(false);
  });
  it("tut auf dem Server nichts", () => {
    expect(pollAllowed()).toBe(false);
  });
});
