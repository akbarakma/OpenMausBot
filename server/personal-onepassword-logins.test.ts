import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ONE_CHAT_ENV } from "./one-chat.ts";
import { OnePasswordLogins, sdkOnePasswordClient } from "./onepassword.ts";
import { fakeOnePasswordSdk } from "./testing/fake-onepassword.ts";
import { findLinkedSecret, linkedSecrets, readLinkedSecret } from "./vault/providers.ts";

// Obvious fakes only; no network.
const TOKEN = "ops_fake-service-account-token";
const MAIL_PASSWORD = "fake-mail-password";
const API_PASSWORD = "fake-api-login-password";
const CLIENT_SECRET = "fake-client-secret";

const field = (id: string, title: string, fieldType: string, value: string) => ({ id, title, fieldType, value });

function setup(itemGrants: Record<string, string[]> = {}) {
  const { sdk } = fakeOnePasswordSdk({
    token: TOKEN,
    vaults: { v1: { title: "Bot Agent", items: [
      { id: "m1", title: "Juxtalabs WebMail", urls: ["https://webmail.example.com"], username: "me@example.com", password: MAIL_PASSWORD, totp: "JBSWY3DPEHPK3PXP" },
      { id: "a1", title: "Partner API", urls: ["https://partner.example.com"], username: "partner-user", password: API_PASSWORD,
        fields: [field("cs", "Client Secret", "Concealed", CLIENT_SECRET)] },
      { id: "n1", title: "No site", urls: [], username: "plain-user", password: "fake-no-site-password" },
      { id: "d1", title: "Twice", urls: [], password: "fake-login-twice" },
      { id: "d2", title: "Twice", category: "Password", urls: [], password: "fake-secret-twice" },
    ] } },
  });
  return new OnePasswordLogins({ token: () => TOKEN, itemGrants: () => itemGrants, connect: (token) => sdkOnePasswordClient(sdk, token, "test") });
}

async function read(source: OnePasswordLogins, reference: string, bot = "mira") {
  const use = findLinkedSecret([source], reference, bot);
  return use ? readLinkedSecret(use) : null;
}

describe("1Password Login references", () => {
  const saved = process.env[ONE_CHAT_ENV];
  beforeEach(() => { process.env[ONE_CHAT_ENV] = "1"; });
  afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

  it("reads a Login's password and username by op:// reference, password when no field is named", async () => {
    const source = setup();
    await source.refresh();
    expect(await read(source, "op://Bot Agent/Juxtalabs WebMail/password")).toBe(MAIL_PASSWORD);
    expect(await read(source, "op://bot agent/juxtalabs webmail/Username")).toBe("me@example.com");
    expect(await read(source, "op://Bot Agent/Juxtalabs WebMail")).toBe(MAIL_PASSWORD);
    expect(await read(source, "op://v1/m1/password")).toBe(MAIL_PASSWORD);
    expect(await read(source, "op://Bot Agent/No site/password"), "a Login without a website").toBe("fake-no-site-password");
  });

  it("still reads a Login's extra fields, and its password beside them", async () => {
    const source = setup();
    await source.refresh();
    expect(await read(source, "op://Bot Agent/Partner API")).toBe(CLIENT_SECRET);
    expect(await read(source, "op://Bot Agent/Partner API/Client Secret")).toBe(CLIENT_SECRET);
    expect(await read(source, "op://Bot Agent/Partner API/password")).toBe(API_PASSWORD);
  });

  it("lists no Login password as a secret name, so prompts and the Vault page stay as they are", async () => {
    const source = setup();
    await source.refresh();
    expect(linkedSecrets(source, "mira").map((secret) => [secret.name, secret.fields])).toEqual([["Partner API", ["Client Secret"]], ["Twice", []]]);
    expect(JSON.stringify(source.items())).not.toContain(MAIL_PASSWORD);
    expect(findLinkedSecret([source], "Juxtalabs WebMail password", "mira")).toBeNull();
  });

  it("refuses a one-time code, another vault, an item two entries fit, and a bot the item is kept from", async () => {
    const source = setup({ "v1:m1": ["kara"] });
    await source.refresh();
    expect(await read(source, "op://Bot Agent/Juxtalabs WebMail/one-time password", "kara")).toBeNull();
    expect(await read(source, "op://Private/Juxtalabs WebMail/password", "kara")).toBeNull();
    expect(await read(source, "op://Bot Agent/Twice/password"), "a secret item keeps its reference").toBe("fake-secret-twice");
    expect(await read(source, "op://Bot Agent/Twice/username"), "a Login and a secret of one name").toBeNull();
    expect(await read(source, "op://Bot Agent/Juxtalabs WebMail/password", "mira")).toBeNull();
    expect(await read(source, "op://Bot Agent/Juxtalabs WebMail/password", "kara")).toBe(MAIL_PASSWORD);
  });

  it("reads no Login password by reference with one chat off, as upstream does", async () => {
    delete process.env[ONE_CHAT_ENV];
    const source = setup();
    await source.refresh();
    expect(findLinkedSecret([source], "op://Bot Agent/Juxtalabs WebMail/password", "mira")).toBeNull();
  });
});
