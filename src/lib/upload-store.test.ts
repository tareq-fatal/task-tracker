import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const BASE = "http://ablage.intern/anhaenge";
let dir: string;

// UPLOAD_ROOT steht beim Laden des Moduls fest, darum je Test frisch laden.
async function store() {
  vi.resetModules();
  process.env.UPLOAD_DIR = dir;
  return import("./upload-store");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tt-ablage-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.UPLOAD_DIR;
  delete process.env.UPLOAD_REMOTE_URL;
  vi.unstubAllGlobals();
});

/** Ablage im Speicher, wie der Worker sie anbietet (cloudflare/src/ablage.ts). */
function fakeStorage() {
  const files = new Map<string, Buffer>();
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (init?.method === "PUT") {
      files.set(url, Buffer.from(init.body as Uint8Array));
      return new Response(null, { status: 204 });
    }
    const file = files.get(url);
    return file ? new Response(new Uint8Array(file)) : new Response("fehlt", { status: 404 });
  });
  return { files, calls };
}

describe("upload-store", () => {
  it("ohne UPLOAD_REMOTE_URL bleibt alles auf der Platte", async () => {
    const { calls } = fakeStorage();
    const { writeUpload, readUpload } = await store();
    await writeUpload(join(dir, "a.png"), Buffer.from("bild"));
    expect((await readUpload(join(dir, "a.png"))).toString()).toBe("bild");
    await expect(readUpload(join(dir, "fehlt.png"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(calls).toEqual([]);
  });

  it("legt jede Datei in die Ablage und holt sie nach einem Neustart zurück", async () => {
    process.env.UPLOAD_REMOTE_URL = BASE;
    const { files, calls } = fakeStorage();
    const { writeUpload, readUpload } = await store();
    await writeUpload(join(dir, "a.png"), Buffer.from("bild"));
    expect(files.get(`${BASE}/a.png`)?.toString()).toBe("bild");

    // Neustart: Die Platte ist leer.
    rmSync(dir, { recursive: true, force: true });
    expect((await readUpload(join(dir, "a.png"))).toString()).toBe("bild");
    expect(readFileSync(join(dir, "a.png"), "utf8")).toBe("bild");
    // Beim zweiten Mal reicht die Kopie auf der Platte.
    const vorher = calls.length;
    await readUpload(join(dir, "a.png"));
    expect(calls.length).toBe(vorher);
  });

  it("behält Unterordner bei", async () => {
    process.env.UPLOAD_REMOTE_URL = `${BASE}/`;
    const { remoteUploadUrl } = await store();
    expect(remoteUploadUrl(join(dir, "tenants", "tarek", "logo.png"))).toBe(`${BASE}/tenants/tarek/logo.png`);
  });

  it("schreibt nichts nur halb: ohne Ablage scheitert das Hochladen", async () => {
    process.env.UPLOAD_REMOTE_URL = BASE;
    vi.stubGlobal("fetch", async () => new Response("kaputt", { status: 500 }));
    const { writeUpload, readUpload } = await store();
    await expect(writeUpload(join(dir, "a.png"), Buffer.from("bild"))).rejects.toThrow("500");
    await expect(readUpload(join(dir, "a.png"))).rejects.toThrow("500");
  });

  it("eine Datei, die es nirgends gibt, sieht aus wie eine fehlende Datei", async () => {
    process.env.UPLOAD_REMOTE_URL = BASE;
    fakeStorage();
    const { readUpload } = await store();
    await expect(readUpload(join(dir, "fehlt.png"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("verlässt den Ordner der Anhänge nicht", async () => {
    process.env.UPLOAD_REMOTE_URL = BASE;
    const { remoteUploadUrl } = await store();
    expect(() => remoteUploadUrl(join(dir, "..", "etc", "passwd"))).toThrow("outside");
  });
});
