import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { writeFileAtomic } from "./atomic.ts";
import { decryptBrowserState, encryptBrowserState } from "./browser-sites.ts";

const FORKS_FILE = "personal-rest-forks.enc";
/** Workspace backups leave out everything in `hook-tokens`, so a copied data folder never holds both halves. */
const KEY_FILE = join("hook-tokens", "personal-rest-forks-key");
const forksSchema = z.array(z.tuple([z.string(), z.unknown()]));

/**
 * What the waiting summaries need to reach their chats' prompt caches after a restart. It holds the turns' credentials,
 * so it is written only while the server stops, sealed under a key made for that one stop.
 */
export function saveForks(dataDir: string, forks: ReadonlyMap<string, unknown>): void {
  if (forks.size === 0) return;
  const key = randomBytes(32).toString("hex");
  const keyPath = join(dataDir, KEY_FILE);
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  writeFileAtomic(keyPath, key, { mode: 0o600 });
  writeFileAtomic(join(dataDir, FORKS_FILE), encryptBrowserState(JSON.stringify([...forks]), key), { mode: 0o600 });
}

/** Reads them once: both files are gone afterwards, whatever they held. */
export function takeForks(dataDir: string): Map<string, unknown> {
  const [path, keyPath] = [join(dataDir, FORKS_FILE), join(dataDir, KEY_FILE)];
  try {
    return new Map(forksSchema.parse(JSON.parse(decryptBrowserState(readFileSync(path), readFileSync(keyPath, "utf8")))));
  } catch {
    return new Map();
  } finally {
    rmSync(path, { force: true });
    rmSync(keyPath, { force: true });
  }
}
