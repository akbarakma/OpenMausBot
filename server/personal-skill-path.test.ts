import { createHash } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { stableSkillFile } from "./personal-skill-path.ts";
import { skillsSystemPrompt } from "./skills.ts";
import { workspaceDir } from "./workspace.ts";

const SKILL = (body: string) => `---\nname: briefing\ndescription: Builds a briefing.\n---\n\n# Briefing\n\n${body}\n`;

let bot: string;
const saved = process.env[ONE_CHAT_ENV];

function publish(revision: string, body: string) {
  const content = SKILL(body);
  const directory = join(workspaceDir(bot), "skills", ".revisions", revision);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "SKILL.md"), content);
  const stateDir = join(DATA_DIR, "skill-state", bot);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "skills.json"), JSON.stringify({
    briefing: {
      description: "Builds a briefing.", enabled: true, source: "learned:test", importedAt: "2026-01-01T00:00:00.000Z", warnings: [], skippedFiles: [],
      sha256: createHash("sha256").update(content).digest("hex"), storageRevision: revision,
    },
  }));
}

beforeEach(() => {
  bot = `test-bot-${Math.random().toString(36).slice(2, 10)}`;
  process.env[ONE_CHAT_ENV] = "1";
});
afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

describe("stableSkillFile", () => {
  it("keeps the prompt identical when a skill review publishes a new revision", () => {
    publish("a".repeat(64), "First version.");
    const before = skillsSystemPrompt(bot);
    publish("b".repeat(64), "Second version.");
    const after = skillsSystemPrompt(bot);
    expect(before).toContain(`Read ${JSON.stringify(join(workspaceDir(bot), ".claude", "skills", "briefing", "SKILL.md"))}.`);
    expect(after).toBe(before);
  });

  it("names the revision folder when one chat is off", () => {
    delete process.env[ONE_CHAT_ENV];
    publish("a".repeat(64), "First version.");
    expect(skillsSystemPrompt(bot)).toContain(join("skills", ".revisions", "a".repeat(64), "SKILL.md"));
  });

  it("names the revision folder when the link is missing, not a link, or points at another folder", () => {
    const root = join(workspaceDir(bot), "unit");
    const revision = join(root, "skills", ".revisions", "c".repeat(64));
    const other = join(root, "other");
    mkdirSync(revision, { recursive: true });
    mkdirSync(other, { recursive: true });
    const file = join(revision, "SKILL.md");
    expect(stableSkillFile(root, "briefing", file)).toBe(file);
    mkdirSync(join(root, ".claude", "skills", "briefing"), { recursive: true });
    expect(stableSkillFile(root, "briefing", file)).toBe(file);
    symlinkSync(other, join(root, ".claude", "skills", "elsewhere"));
    expect(stableSkillFile(root, "elsewhere", file)).toBe(file);
    symlinkSync(revision, join(root, ".claude", "skills", "current"));
    expect(stableSkillFile(root, "current", file)).toBe(join(root, ".claude", "skills", "current", "SKILL.md"));
  });
});
