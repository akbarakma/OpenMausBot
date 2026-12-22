import { loginMatchesHost, loginSite, type LoginPlace } from "../shared/logins.ts";
import type { Surface } from "../shared/wire.ts";
import { oneChatOn } from "./one-chat.ts";

const RELEASED_MS = 30 * 60_000;

/** Turns down a bot's first request_sign_in for a site it holds a saved login for, and points it at fill_login. The
 * second one always reaches the person, so a CAPTCHA, a passkey or a payment is asked for at most one call later. */
export function createSavedLoginFirst(sitesFor: (botId: string) => readonly LoginPlace[], now: () => number = Date.now) {
  const releasedAt = new Map<string, number>();
  const released = (key: string) => now() - (releasedAt.get(key) ?? -Infinity) < RELEASED_MS;

  return {
    fillTried(threadId: string): void {
      releasedAt.set(threadId, now());
    },
    refusal(ask: { botId: string; threadId: string; place: Surface; host: string }): string | null {
      if (!oneChatOn() || ask.place !== "browser") return null;
      const siteKey = `${ask.threadId} ${loginSite(ask.host)}`;
      if (released(ask.threadId) || released(siteKey)) return null;
      if (!sitesFor(ask.botId).some((login) => loginMatchesHost(login, ask.host))) return null;
      releasedAt.set(siteKey, now());
      return `The person was not asked: you have a saved login for ${ask.host}. Open its sign-in page in your browser and call fill_login first. If fill_login fails, or the page needs a step only the person can do, such as a CAPTCHA, a passkey, a code you cannot read or a payment, call request_sign_in again and they will be asked.`;
    },
  };
}
