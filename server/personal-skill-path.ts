import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { oneChatOn } from "./one-chat.ts";

const STABLE_LINK_DIR = join(".claude", "skills");

/**
 * The path a bot's prompt gives for a skill. A rewritten skill gets a new `.revisions/<hash>` folder, and a prompt that
 * names it changes with every rewrite, so the engine re-writes the whole prompt cache on the next turn. With one chat,
 * the prompt names the bot's own `.claude/skills/<name>` link instead, which `syncSkillLinks` points at the current
 * revision, but only when that link resolves to exactly the revision the prompt would have named.
 */
export function stableSkillFile(workspace: string, name: string, revisionFile: string): string {
  if (!oneChatOn()) return revisionFile;
  const link = join(workspace, STABLE_LINK_DIR, name);
  try {
    if (!lstatSync(link).isSymbolicLink()) return revisionFile;
    return realpathSync(link) === realpathSync(dirname(revisionFile)) ? join(link, "SKILL.md") : revisionFile;
  } catch {
    return revisionFile;
  }
}
