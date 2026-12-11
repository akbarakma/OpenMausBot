import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BOT_REACT_TOOL } from "./drivers/personal-react-tool.ts";
import { serverLine } from "./server-lines.ts";
import type { Message, Store, TaskRecord } from "./store.ts";

export const ONE_CHAT_ENV = "OMB_ONE_CHAT";
export const PERSONAL_SETTINGS_FILE = "personal.json";
export const MAIN_CHAT_TITLE = "Main Chat";
export const MAIN_THREAD_ALIAS = "main";
const WORK_SESSION = "work:";

type Env = Record<string, string | undefined>;

export function oneChatOn(env: Env = process.env): boolean {
  return env[ONE_CHAT_ENV] === "1";
}

/** Turns one chat on for this process and the tool processes it starts, when the data folder's personal.json asks for it. */
export function loadOneChat(dataDir: string, env: Env = process.env): boolean {
  try {
    if (JSON.parse(readFileSync(join(dataDir, PERSONAL_SETTINGS_FILE), "utf8")).oneChat === true) env[ONE_CHAT_ENV] = "1";
  } catch {
  }
  return oneChatOn(env);
}

// 60 minutes is CLAUDE_CODE_PROMPT_CACHE_TTL on bb-1: a warm engine past the cache saves the start, not the tokens.
export const MAIN_CHAT_IDLE_MS = 60 * 60_000;

export function oneChatIdleMs(policy: { idleMs: number; minimumMs: number }, watched: boolean, unwatchedMs: number): number | undefined {
  if (!oneChatOn()) return undefined;
  return watched ? Math.max(policy.idleMs, MAIN_CHAT_IDLE_MS) : Math.max(policy.minimumMs, Math.min(policy.idleMs, unwatchedMs));
}

// A work session hides behind routineRunId, the field every client already hides a routine's run by.
export function isWorkSession(task: Pick<TaskRecord, "routineRunId"> | null | undefined): boolean {
  return task?.routineRunId?.startsWith(WORK_SESSION) === true;
}

type RunLookup = { runForThread(threadId: string): unknown; isActiveThread(threadId: string): boolean };

export function automatedThread(routines: RunLookup | null | undefined, store: Pick<Store, "botByThread" | "taskByThread">, threadId: string): boolean {
  if (!routines) return false;
  if (!oneChatOn()) return Boolean(routines.runForThread(threadId));
  if (routines.isActiveThread(threadId)) return true;
  const bot = store.botByThread(threadId);
  if (bot && !store.taskByThread(bot.id, threadId)?.routineRunId) return false;
  return Boolean(routines.runForThread(threadId));
}

type WorkStore = Pick<Store, "patchTask" | "taskByThread" | "appendMessage" | "bot" | "botByThread">;

/** The skill review reads a main chat only from its last review on: the chat never ends, and its old turns hold rules the person has since replaced. */
export function reviewWindow<T extends { at: number }>(messages: readonly T[], since: number | undefined): readonly T[] {
  return oneChatOn() && since !== undefined ? messages.filter((message) => message.at > since) : messages;
}

export function hideWorkSession(store: Pick<WorkStore, "patchTask" | "taskByThread" | "botByThread">, threadId: string | undefined): void {
  const bot = oneChatOn() && threadId ? store.botByThread(threadId) : undefined;
  if (!bot || !threadId || store.taskByThread(bot.id, threadId)?.routineRunId) return;
  store.patchTask(bot.id, threadId, { routineRunId: `${WORK_SESSION}${threadId}`, unread: false });
}

/** One hidden channel per sender: a bot's message from any of its sessions continues the exchange its main chat began. */
export function pairThread(store: Pick<Store, "tasks">, botId: string, fromBotId: string, usable: (task: TaskRecord) => boolean): TaskRecord | undefined {
  if (!oneChatOn()) return undefined;
  return store.tasks(botId).find((task) => isWorkSession(task) && task.openedBy?.kind === "work" && task.openedBy.botId === fromBotId &&
    !task.openedBy.roomLane && task.archivedAt === undefined && usable(task));
}

/** post_to_thread's "main": a bot in a work session has no thread list to copy its main chat's id from. */
export function withMainThread(body: unknown, mainThreadId: string | undefined): unknown {
  const named = typeof body === "object" && body !== null && (body as { toThreadId?: unknown }).toThreadId === MAIN_THREAD_ALIAS;
  return oneChatOn() && mainThreadId && named ? { ...body, toThreadId: mainThreadId } : body;
}

/** A bot's own post into its main chat is its message to the person, so it is stored as the bot's text: every client shows
 * text, and none shows a posted row while tool steps are hidden. */
export function mainChatPosts<S extends Pick<Store, "appendMessage" | "patchTask">>(store: S, mainThreadId: string | undefined): Pick<Store, "appendMessage" | "patchTask"> {
  if (!oneChatOn() || !mainThreadId) return store;
  return {
    patchTask: (...args) => store.patchTask(...args),
    appendMessage: (threadId, row) => store.appendMessage(threadId, threadId === mainThreadId && row.threadPost && row.tool?.output
      ? { role: "bot", kind: "text", text: row.tool.output, threadPost: row.threadPost } : row),
  };
}

const SNIPPET_CHARS = 140;
const snippet = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > SNIPPET_CHARS ? `${line.slice(0, SNIPPET_CHARS - 1)}…` : line;
};

export type PairMarker = "asked" | "replied";

export function pairMarkerLine(kind: PairMarker, peerName: string, text: string): string {
  const said = snippet(text);
  const line = serverLine(undefined, kind === "asked" ? "server.oneChat.messageFrom" : "server.oneChat.repliedTo", { bot: peerName });
  return said ? `${line}: ${said}` : line;
}

/** One thin row in a bot's main chat for a message another bot sent it, or for its answer; the row opens the hidden exchange. */
export function markPairExchange(store: WorkStore, input: {
  kind: PairMarker; botId: string; workThreadId: string; mainThreadId: string | undefined; peerBotId: string; text: string;
}): Message | null {
  const { botId, workThreadId, mainThreadId } = input;
  const work = store.taskByThread(botId, workThreadId);
  const peer = store.bot(input.peerBotId);
  if (!oneChatOn() || !mainThreadId || mainThreadId === workThreadId || botId === input.peerBotId || !peer || !isWorkSession(work)) return null;
  return store.appendMessage(mainThreadId, {
    role: "bot",
    kind: "activity",
    tool: { name: pairMarkerLine(input.kind, peer.name, input.text), ok: true },
    threadRef: { botId, threadId: workThreadId, title: work!.title },
  });
}

/** A bot's message to a teammate from a hidden work session is copied into its own main chat, where the person reads
 * what the bot did; otherwise only the teammate's chat shows it. */
export function echoSentToMainChat<Row extends Omit<Message, "id" | "at">>(store: Pick<Store, "appendMessage" | "taskByThread" | "botByThread">,
  fromThreadId: string, mainThreadId: string | undefined, row: Row): Row {
  const sender = row.from?.botId;
  if (!oneChatOn() || !mainThreadId || fromThreadId === mainThreadId || !sender || !row.threadRef || row.threadRef.botId === sender) return row;
  if (store.botByThread(fromThreadId)?.id === sender && isWorkSession(store.taskByThread(sender, fromThreadId))) store.appendMessage(mainThreadId, structuredClone(row));
  return row;
}

/** The rows a side job leaves in the main chat. Upstream words them as a thread the person can open ("Opened thread
 * #Title", "#Title replied"); `name` is the title, with upstream's "#" on a finished job. */
export function sideJobLine(kind: "started" | "finished", name: string, upstream: string): string {
  if (!oneChatOn()) return upstream;
  if (kind === "started") return serverLine(undefined, "server.oneChat.sideJobStarted", { title: name });
  return name.startsWith("#") ? serverLine(undefined, "server.oneChat.sideJobFinished", { title: name.slice(1) }) : upstream;
}

/** The person's request as quoted to the work it started. A side job's own brief is complete, and the quote is the
 * person asking for a side job, which the job then tries to start again. */
export function sideJobQuote(ownJob: boolean, quote: string): string {
  return oneChatOn() && ownJob ? "" : quote;
}

const HIDDEN_TOOLS = new Set(["list_threads", "close_thread", "rename_thread"]);
const TOOL_DESCRIPTIONS: Record<string, string> = {
  start_thread:
    "Start a side job on yourself: it runs in the background with its own history, out of the person's sight, and its result comes back into this conversation by itself. The person has one chat with you and never sees or opens the job, so do not tell them to look at a thread. Use it only for independent jobs the person asked for (for example one review per pull request), or a second opinion from another model (model_selection from list_models). Give complete instructions in message; the job can read this conversation with session_search when it needs more. You can start at most five per turn; a side job cannot start more jobs. This is not a teammate handoff: use coordinate_bots for teammates.",
  post_to_thread:
    `Write one message to the person in your main chat, from background work: thread_id "${MAIN_THREAD_ALIAS}" is your one chat with them. Use it only when they need to know or decide something now; a routine's final reply already reaches the main chat by itself. It shows as from you. wake true also starts a run there; default false.`,
};

// A run's own system prompt says NOTHING NEW too, but instructions that name another empty reply win over it, and a
// bot writing instructions skips a note on the instructions field.
const QUIET_RUN = " When a run may find nothing worth telling the person, the instructions must say to reply only NOTHING NEW, and the chat shows nothing for that run. A run that replies anything else, such as \"nothing to report\" or \"OK\", posts it as a report.";

interface CatalogTool { name: string; description: string }

/** The tool list a bot with one chat sees: nothing that lists, closes or renames threads, side jobs described as hidden
 * work, and automations that say NOTHING NEW for a run with nothing to tell. Only a bot with one chat gets react. */
export function oneChatTools<Tool extends CatalogTool>(tools: readonly Tool[], env: Env = process.env): Tool[] {
  if (!oneChatOn(env)) return tools.filter((tool) => tool.name !== BOT_REACT_TOOL);
  return tools.filter((tool) => !HIDDEN_TOOLS.has(tool.name))
    .map((tool) => (TOOL_DESCRIPTIONS[tool.name] ? { ...tool, description: TOOL_DESCRIPTIONS[tool.name]! }
      : tool.name === "trigger" ? { ...tool, description: `${tool.description}${QUIET_RUN}` } : tool));
}

/** A teammate's message and a scheduled run recall the bot's other conversations. A side job or Burst part the bot
 * started itself does not; it reads them with session_search.
 * SECURITY: a webhook's or app event's run and a Bot API chat read text from outside, which can word itself to pull a
 * private passage in. They never recall conversations. */
export function workSessionRecalls(task: Pick<TaskRecord, "routineRunId" | "botApi" | "outside" | "openedBy"> | undefined,
  turn: { apiFenced: boolean; automationSource?: string; botId?: string }): boolean {
  if (!oneChatOn() || turn.apiFenced || task?.botApi || task?.outside) return false;
  // A side job's best recall match is the request that started it, and it then repeats that request instead of its own job.
  if (turn.botId !== undefined && task?.openedBy?.botId === turn.botId) return false;
  return isWorkSession(task) || turn.automationSource === "schedule" || turn.automationSource === "manual";
}

const ONE_CHAT_PROMPT =
  " The person has one chat with you, and it is the only conversation they see. Background work (a routine's run, a side job you start with start_thread, a teammate's message) runs in a session of its own that they never open. Its result comes back into the main chat by itself, and a teammate's message and your answer show there as one line each. Never tell the person to open, check or look at a thread, and never mention a thread by name. When your reply would only acknowledge (ok, thanks, got it), call react instead and end the turn with no text; never send an emoji alone as a message. In background work, session_search reads your main chat when you need its context, and post_to_thread with thread_id \"main\" writes the person a message there when they must know or decide something now. When the person says to burst something, or a request is clearly many independent items worked in parallel, use the burst tool: it shows a card, nothing runs until they press Run, and the results come back here as one merged reply.";

export function threadsPrompt(upstream: string): string {
  return oneChatOn() ? ONE_CHAT_PROMPT : upstream;
}
