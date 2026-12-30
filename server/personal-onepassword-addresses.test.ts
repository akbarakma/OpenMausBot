import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BotLogins } from "./bot-logins.ts";
import { createSecretCards, type SecretCardsDeps } from "./host/secret-cards.ts";
import { ONE_CHAT_ENV } from "./one-chat.ts";
import { OnePasswordLogins, sdkOnePasswordClient } from "./onepassword.ts";
import { Store } from "./store.ts";
import { fakeOnePasswordSdk, type FakeItem } from "./testing/fake-onepassword.ts";
import { VaultStore } from "./vault-store.ts";

// Obvious fakes only; no network.
const TOKEN = "ops_fake-service-account-token";
const PASSWORD = "fake-dashboard-password";
const dashboard: FakeItem = { id: "d1", title: "Nordlabs Dashboard", urls: ["https://dashboard.example.com"], username: "dash-user", password: PASSWORD };
const RIGHT = "op://Bot Agent/Nordlabs Dashboard/password";
const WRONG = "op://Bot Agent/Nord Labs Dashboard/password";

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function world(items: FakeItem[], options: { itemGrants?: Record<string, string[]>; fail?: () => Error | null } = {}) {
  const clock = { now: 0 };
  const { sdk, calls } = fakeOnePasswordSdk({ token: TOKEN, vaults: { v1: { title: "Bot Agent", items } }, ...(options.fail ? { fail: options.fail } : {}) });
  const onePassword = new OnePasswordLogins({
    token: () => TOKEN, itemGrants: () => options.itemGrants ?? {}, now: () => clock.now, connect: (token) => sdkOnePasswordClient(sdk, token, "test"),
  });
  const dataDir = mkdtempSync(join(tmpdir(), "omb-op-address-"));
  folders.push(dataDir);
  const vaultStore = new VaultStore({ dataDir });
  const logins = new BotLogins(vaultStore, onePassword);
  const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
  const bot = store.createBot({ name: "Kara" });
  const reader = {} as ReturnType<SecretCardsDeps["vaultReader"]>;
  const cards = createSecretCards({
    store, cfg: {}, botLogins: logins, vaultStore, vaultReader: () => reader, dataDir, layerFolder: () => dataDir, turnVm: () => undefined,
    connectorThread: () => ({ bot, group: undefined }), answerCardNode: () => true, followCard: () => {}, providerKeysRefused: false,
    phoneSecrets: {}, phoneSecretSubmissions: { has: () => false },
  } as unknown as SecretCardsDeps);
  return {
    clock, bot,
    reads: () => calls.filter((call) => call === "vaults.list").length,
    ask: (label: string, more: Record<string, unknown> = {}) => cards.requestCredential(bot, bot.threadId, { label, reason: "For a test", delivery: "ref", ...more }),
    cards: () => store.messagesFor(bot.threadId).filter((message) => message.kind === "secret").length,
    load: () => onePassword.refresh(),
    prompt: (botId = bot.id) => logins.secretsPrompt(botId, reader),
    addresses: (botId = bot.id) => onePassword.addresses(botId),
  };
}

describe("asking for a 1Password address", () => {
  const saved = process.env[ONE_CHAT_ENV];
  beforeEach(() => { process.env[ONE_CHAT_ENV] = "1"; });
  afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

  it("answers a wrong title with the right address instead of a card, and that address then reads", async () => {
    const w = world([dashboard]);
    const missed = await w.ask(WRONG);
    expect(missed.status).toBe(404);
    expect(missed.body.error).toContain('"op://Bot Agent/Nordlabs Dashboard" (password, username)');
    expect(JSON.stringify(missed.body)).not.toContain(PASSWORD);
    const found = await w.ask(RIGHT);
    expect(found).toMatchObject({ status: 200, body: { text: expect.stringContaining("secret-ref:") } });
    expect(JSON.stringify(found.body)).not.toContain(PASSWORD);
    expect(w.cards()).toBe(0);
  });

  it.each<[why: string, label: string, more?: Record<string, unknown>]>([
    ["a field the item lacks", "op://Bot Agent/Nordlabs Dashboard/api key"],
    ["a title two items share", "op://Bot Agent/Twice/password"],
    ["a vault the token does not reach", "op://Private/Nordlabs Dashboard/password"],
    ["an address that is not whole", "op://Bot Agent"],
    ["the saved one being called wrong", WRONG, { replace: true }],
  ])("opens no card for %s", async (_why, label, more) => {
    const w = world([dashboard, { ...dashboard, id: "t1", title: "Twice" }, { ...dashboard, id: "t2", title: "Twice" }]);
    expect(await w.ask(label, more)).toMatchObject({ status: 404, body: { error: expect.stringContaining("the person was not asked") } });
    expect(w.cards()).toBe(0);
  });

  it("reads 1Password again when asked to replace an address, since a card cannot change the item", async () => {
    const w = world([dashboard]);
    expect((await w.ask(RIGHT, { replace: true })).status).toBe(200);
    expect(w.cards()).toBe(0);
  });

  it("says 1Password could not be read, rather than that the item is missing, and opens no card", async () => {
    const w = world([dashboard], { fail: () => new Error("getaddrinfo ENOTFOUND my.1password.com") });
    const { status, body } = await w.ask(RIGHT);
    expect(status).toBe(404);
    expect(body.error).toContain("Could not reach 1Password.");
    expect(body.error).not.toContain("missing");
    expect(w.cards()).toBe(0);
  });

  it("finds an item added since the last read, and reads again at most once a minute", async () => {
    const items: FakeItem[] = [];
    const w = world(items);
    await w.load();
    items.push(dashboard);
    w.clock.now += 60_000;
    expect((await w.ask(RIGHT)).status).toBe(200);
    const reads = w.reads();
    for (let i = 0; i < 5; i++) await w.ask(WRONG);
    expect(w.reads()).toBe(reads);
    w.clock.now += 60_000;
    await w.ask(WRONG);
    expect(w.reads()).toBe(reads + 1);
  });

  it("names only the items a bot may use", async () => {
    const w = world([dashboard, { ...dashboard, id: "p1", title: "Payroll" }], { itemGrants: { "v1:p1": ["mira"] } });
    const { body } = await w.ask(WRONG);
    expect(body.error).not.toContain("Payroll");
    expect(w.prompt()).not.toContain("Payroll");
    expect(w.prompt("mira")).toContain("Payroll");
  });

  it("still opens a card for a secret with a plain name, and for an address with one chat off", async () => {
    const w = world([dashboard]);
    expect((await w.ask("Stripe secret key")).status).toBe(201);
    delete process.env[ONE_CHAT_ENV];
    expect((await w.ask(WRONG)).status).toBe(201);
    expect(w.cards()).toBe(2);
  });
});

describe("the addresses a bot is given", () => {
  const saved = process.env[ONE_CHAT_ENV];
  beforeEach(() => { process.env[ONE_CHAT_ENV] = "1"; });
  afterEach(() => { if (saved === undefined) delete process.env[ONE_CHAT_ENV]; else process.env[ONE_CHAT_ENV] = saved; });

  it("all read their item, whatever its title", async () => {
    const w = world([
      dashboard,
      { ...dashboard, id: "s1", title: "Tokopedia / Shopee?" },
      { ...dashboard, id: "t1", title: "Google", username: "a@example.com" },
      { ...dashboard, id: "t2", title: "google", username: "b@example.com" },
      { ...dashboard, id: "l1", title: "A very long title ".repeat(6) },
      { ...dashboard, id: "n1", title: "No username", username: undefined },
      { id: "k1", title: "Partner API", category: "Login", urls: [], username: "u", password: "fake", fields: [{ id: "cs", title: "Client Secret", fieldType: "Concealed", value: "fake-client-secret" }] },
      { id: "c1", title: "Deploy key", category: "Password", urls: [], password: "fake-deploy" },
    ]);
    await w.load();
    const items = w.addresses();
    expect(items).toHaveLength(8);
    for (const { address, fields } of items) for (const field of fields) {
      expect((await w.ask(`${address}/${field}`)).status, `${address}/${field}`).toBe(200);
    }
    expect(w.cards()).toBe(0);
    expect(items.flatMap((item) => item.called?.match(/^google.*/iu) ?? [])).toEqual(["Google, a@example.com", "google, b@example.com"]);
  });

  it("are in its prompt for Logins, with no value, and only with one chat", async () => {
    const w = world([dashboard]);
    await w.load();
    expect(w.prompt()).toContain('"op://Bot Agent/Nordlabs Dashboard" (password, username)');
    expect(w.prompt()).toContain(`"${RIGHT}"`);
    expect(w.prompt()).not.toContain(PASSWORD);
    delete process.env[ONE_CHAT_ENV];
    await w.load();
    expect(w.prompt()).not.toContain("Nordlabs Dashboard");
  });
});
