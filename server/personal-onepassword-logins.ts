import { oneChatOn } from "./one-chat.ts";

/** A Login item whose password or username an `op://` reference reads, which upstream fills only into a sign-in page. */
export interface LoginReference {
  id: string;
  vaultId: string;
  vault: string;
  itemId: string;
  name: string;
}

export type LoginReferenceField = "password" | "username";

const FIELDS: readonly LoginReferenceField[] = ["password", "username"];

export const readsLoginReferences = (category: string): boolean => category === "Login" && oneChatOn();

export function loginReference(vault: { id: string; title: string }, item: { id: string; title: string }): LoginReference {
  return { id: `1password-login:${vault.id}:${item.id}`, vaultId: vault.id, vault: vault.title, itemId: item.id, name: item.title.trim() || "Login" };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one Login a reference names, and its field (password when none is named). Null when a secret item of another
 * id has the same vault and name, so a reference two items fit is refused, as upstream refuses it. */
export function findLoginReference(
  logins: readonly LoginReference[],
  secrets: ReadonlyArray<{ vaultId: string; vault: string; itemId: string; name: string }>,
  ref: { vault: string; item: string; field?: string },
): { login: LoginReference; field: LoginReferenceField } | null {
  if (!oneChatOn()) return null;
  const field = FIELDS.find((one) => same(one, ref.field ?? "password"));
  if (!field) return null;
  const named = (entry: { vaultId: string; vault: string; itemId: string; name: string }) =>
    (entry.vaultId === ref.vault || same(entry.vault, ref.vault)) && (entry.itemId === ref.item || same(entry.name, ref.item));
  const found = logins.filter(named);
  if (found.length !== 1) return null;
  const login = found[0]!;
  return secrets.some((secret) => named(secret) && secret.itemId !== login.itemId) ? null : { login, field };
}
