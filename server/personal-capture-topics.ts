import { statSync } from "node:fs";
import { join } from "node:path";

import { topicBody } from "./memory-topics.ts";
import { oneChatOn } from "./one-chat.ts";
import { listMemoryTopics, readMemoryTopic, workspaceDir } from "./workspace.ts";

export const CAPTURE_TOPIC_NOTES_MAX_CHARS = 12_000;

const mtime = (botId: string, name: string): number => {
  try { return statSync(join(workspaceDir(botId), "memory", name)).mtimeMs; } catch { return 0; }
};

/**
 * The capture step's topic list, followed by what the topic files already say, newest first. The capture prompt shows
 * only MEMORY.md as its notebook, so a fact the bot already filed in a topic file in its own words came back as a
 * reworded duplicate, or in a new thin topic file. Off without one chat.
 */
export function topicsWithNotes(botId: string, index: string): string {
  if (!oneChatOn()) return index;
  const topics = listMemoryTopics(botId).filter((topic) => topic.name !== "archive.md")
    .map((topic) => ({ name: topic.name, at: mtime(botId, topic.name) }))
    .sort((a, b) => b.at - a.at);
  const parts: string[] = [];
  let left = CAPTURE_TOPIC_NOTES_MAX_CHARS;
  for (const { name } of topics) {
    if (left <= 0) break;
    const body = topicBody(readMemoryTopic(botId, name) ?? "").trim();
    if (!body) continue;
    const part = `### memory/${name}\n${body}`.slice(0, left);
    parts.push(part);
    left -= part.length;
  }
  if (!parts.length) return index;
  return `${index}\n\nWhat the topic files already say, newest first. Propose nothing already there, and nothing that only restates it in other words:\n${parts.join("\n\n")}`;
}
