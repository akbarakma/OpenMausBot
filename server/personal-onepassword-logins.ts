import { CUSTOM_SECRET_LABEL_MAX } from "../shared/credential-request.ts";
import type { OnePasswordStatus } from "../shared/logins.ts";
import { oneChatOn } from "./one-chat.ts";

interface NamedItem {
  vaultId: string;
  vault: string;
  itemId: string;
  name: string;
}

/** A Login item whose password or username an `op://` reference reads, which upstream fills only into a sign-in page. */
export interface LoginReference extends NamedItem {
  id: string;
  username: string;
}

export type LoginReferenceField = "password" | "username";

const FIELDS: readonly LoginReferenceField[] = ["password", "username"];

export const readsLoginReferences = (category: string): boolean => category === "Login" && oneChatOn();

export function loginReference(vault: { id: string; title: string }, item: { id: string; title: string }, username: string): LoginReference {
  return { id: `1password-login:${vault.id}:${item.id}`, vaultId: vault.id, vault: vault.title, itemId: item.id, name: item.title.trim() || "Login", username };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one Login a reference names, and its field (password when none is named). Null when a secret item of another
 * id has the same vault and name, so a reference two items fit is refused, as upstream refuses it. */
export function findLoginReference(
  logins: readonly LoginReference[],
  secrets: readonly NamedItem[],
  ref: { vault: string; item: string; field?: string },
): { login: LoginReference; field: LoginReferenceField } | null {
  if (!oneChatOn()) return null;
  const field = FIELDS.find((one) => same(one, ref.field ?? "password"));
  if (!field) return null;
  const named = (entry: NamedItem) =>
    (entry.vaultId === ref.vault || same(entry.vault, ref.vault)) && (entry.itemId === ref.item || same(entry.name, ref.item));
  const found = logins.filter(named);
  if (found.length !== 1) return null;
  const login = found[0]!;
  return secrets.some((secret) => named(secret) && secret.itemId !== login.itemId) ? null : { login, field };
}

/** Any label meant as a 1Password address, well formed or not: it is only ever read, never typed into a card. */
export const isOnePasswordAddress = (label: string): boolean => oneChatOn() && /^\s*op:\/\//iu.test(label);

/** An item as a bot asks for it: `address` with one of `fields` after it. Never a value. */
export interface ItemAddress {
  address: string;
  /** What the item is called, when its address holds ids instead. */
  called?: string;
  fields: string[];
  login: boolean;
}

const plain = (part: string) => !/[/?\p{Cc}]/u.test(part);

/** The addresses of the items `usable` allows. An item goes by its title, or by its id when the title would not find it:
 * two items share it, it holds a character addresses use, or a label would cut it short. */
export function itemAddresses<S extends NamedItem & { main?: string; fields: readonly string[] }>(
  logins: readonly LoginReference[], secrets: readonly S[], usable: (item: NamedItem) => boolean,
): ItemAddress[] {
  const all: NamedItem[] = [...logins, ...secrets];
  const items = new Map(all.filter(usable).map((item) => [`${item.vaultId}:${item.itemId}`, item]));
  return [...items.values()].map((item) => {
    const mine = (entry: NamedItem) => entry.vaultId === item.vaultId && entry.itemId === item.itemId;
    const login = logins.find(mine);
    const secret = secrets.find(mine);
    const fields = [...new Set([...(login ? FIELDS.filter((field) => field === "password" || login.username) : []), ...(secret?.main ? [secret.main] : []), ...(secret?.fields ?? [])])].filter(plain);
    const vault = plain(item.vault) ? item.vault.trim() : item.vaultId;
    const byTitle = `op://${vault}/${item.name}`;
    const longest = Math.max(0, ...fields.map((field) => field.length + 1));
    const finds = plain(item.name) && byTitle.length + longest <= CUSTOM_SECRET_LABEL_MAX
      && !all.some((other) => other.vaultId === item.vaultId && other.itemId !== item.itemId && same(other.name, item.name));
    if (finds) return { address: byTitle, fields, login: Boolean(login) };
    const called = `${item.name}${login?.username ? `, ${login.username}` : ""}`.replace(/[\p{Cc}\s]+/gu, " ").slice(0, CUSTOM_SECRET_LABEL_MAX);
    return { address: `op://${vault}/${item.itemId}`, called, fields, login: Boolean(login) };
  });
}

const SHOWN = 40;

function listed(items: readonly ItemAddress[]): string {
  const shown = items.slice(0, SHOWN).map(({ address, called, fields }) => {
    const about = [...(called ? [called] : []), ...(fields.length ? [fields.join(", ")] : [])].join(": ");
    return about ? `${JSON.stringify(address)} (${about})` : JSON.stringify(address);
  });
  return `${shown.join("; ")}${items.length > shown.length ? `; and ${items.length - shown.length} more` : ""}`;
}

/** Upstream's prompt names a Login by site and username, which `fill_login` takes but an address does not. */
export function loginAddressesPrompt(items: readonly ItemAddress[]): string {
  const logins = items.filter((item) => item.login);
  if (!logins.length) return "";
  return ` 1Password logins you may read, each by its address, with the fields it has: ${listed(logins)}. To read one, call request_credential with address/field as the label, such as ${JSON.stringify(`${logins[0]!.address}/password`)}. One added a moment ago may be missing here: ask for it by its title anyway, and the answer lists every item there is now.`;
}

/** What a bot hears instead of a card when an address read nothing. */
export function unreadAddressText(label: string, status: OnePasswordStatus, items: readonly ItemAddress[]): string {
  const asked = JSON.stringify(label.trim());
  if (!status.connected) return `${asked} was not read, and the person was not asked: 1Password is not connected to OpenMausBot.`;
  if (status.error) return `${asked} was not read, and the person was not asked: ${status.error} Try once more in a minute; if it still fails, tell the person what 1Password said.`;
  const found = items.length ? `The items you may read, each with its fields: ${listed(items)}. If one of them is what you need, ask again now with its address/field as the label.` : "There is no item in 1Password you may read.";
  return `Nothing in 1Password that you may read is at ${asked}, and the person was not asked. ${found} If none is, tell the person which item is missing so they can add it to 1Password. If they say they just added it, wait a minute and ask once more first: 1Password is read again at most once a minute. Only when the person asks for a card to type it into, call request_credential with a plain name as the label.`;
}

const MISS_REREAD_MS = 60_000;

/** Whether a miss may read 1Password again: upstream waits `staleMs` after the last miss, one chat a minute after any read. */
export function missMayReread(at: { now: number; missedAt: number | null; readAt: number | null; staleMs: number }): boolean {
  const since = (then: number | null) => at.now - (then ?? -Infinity);
  return oneChatOn() ? Math.min(since(at.missedAt), since(at.readAt)) >= MISS_REREAD_MS : since(at.missedAt) >= at.staleMs;
}
