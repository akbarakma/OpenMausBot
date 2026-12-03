import { MAX_EVENT_CHARS, MAX_EVENTS_PER_RUN } from "./app-events.ts";
import { oneChatOn } from "./one-chat.ts";
import type { RoutineRun } from "./routines.ts";
import { DEFAULT_MAX_PENDING_RUNS, WEBHOOK_EVENT_DATA } from "./webhooks.ts";

const JOINED_NOTE = "More deliveries of this webhook arrived before this run started. Each untrusted event data block below is one event: handle every one.";

type Merge = (webhookId: string, deliveryId: string, sameConversation: boolean, merge: (prompt: string) => string | null) => { id: string } | null;

let capOf: (webhookId: string) => number | undefined = () => undefined;

/** Where a webhook's "Unfinished tasks at once" setting is read from. */
export function burstCaps(read: (webhookId: string) => number | undefined): void {
  capOf = read;
}

/** With one chat a burst never meets the queue-depth refusal: its events join a waiting run or wait in a new one. */
export function burstPending(count: number): number {
  return oneChatOn() ? 0 : count;
}

/** A webhook run's prompt with one more delivery's event data, or null once the run holds its share of events. */
export function joinWebhookEvent(prompt: string, event: string): string | null {
  const start = prompt.indexOf(WEBHOOK_EVENT_DATA), at = event.indexOf(WEBHOOK_EVENT_DATA);
  if (start === -1 || at === -1) return null;
  const block = event.slice(at), events = prompt.split(WEBHOOK_EVENT_DATA).length - 1;
  if (events >= MAX_EVENTS_PER_RUN || prompt.length - start + block.length > MAX_EVENT_CHARS) return null;
  return events === 1 ? `${prompt}\n\n${JOINED_NOTE}\n\n${block}` : `${prompt}\n\n${block}`;
}

/** Puts an outside delivery into its webhook's run that has not started yet, so a burst becomes one run. */
export function mergeWebhookDelivery(merge: Merge, input: { webhookId: string; deliveryId: string; prompt: string; sameConversation?: boolean; byPerson?: boolean }): { id: string } | null {
  if (!oneChatOn() || input.byPerson) return null;
  return merge(input.webhookId, input.deliveryId, input.sameConversation === true, (prompt) => joinWebhookEvent(prompt, input.prompt));
}

/** An outside event's run waits while its webhook already works on as many runs as it allows at once. */
export function heldByBurst(runs: readonly RoutineRun[], run: RoutineRun): boolean {
  if (!oneChatOn() || run.triggerSource !== "webhook" || run.byPerson) return false;
  const cap = capOf(run.routineId) ?? DEFAULT_MAX_PENDING_RUNS;
  return runs.filter((other) => other.id !== run.id && other.routineId === run.routineId && (other.status === "running" || other.status === "waiting")).length >= cap;
}
