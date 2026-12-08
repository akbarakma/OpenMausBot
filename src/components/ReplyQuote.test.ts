import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { Message } from "@/state/store";
import { ComposerReplyStrip, ReplyQuote } from "./ReplyQuote";

setLocale("en");
const target = { id: "m1", role: "bot", kind: "text", at: 1, text: "The user answered your questions.\nSecond line", from: { botId: "w", name: "Willow", color: "green" } } as Message;

describe("composer reply strip", () => {
  const html = renderToStaticMarkup(createElement(ComposerReplyStrip, { message: target, botColor: "pink", onClear: () => {} }));

  it("names who it answers in the bot's colour, above a one-line excerpt, with an x", () => {
    expect(html).toMatch(/role="group" aria-label="Replying to Willow"/);
    expect(html).toMatch(/data-bot-color="green" class="[^"]*bot-identity[^"]*">Replying to Willow</);
    expect(html).toContain("truncate");
    expect(html).toContain("The user answered your questions.");
    expect(html).toContain('aria-label="Cancel reply"');
    expect(html).toContain('dir="auto"');
  });

  it("falls back to the chat's bot colour, and draws no colour for the person's own message", () => {
    const fromChat = renderToStaticMarkup(createElement(ComposerReplyStrip, { message: { ...target, from: undefined }, botColor: "pink" }));
    expect(fromChat).toContain('data-bot-color="pink"');
    const own = renderToStaticMarkup(createElement(ComposerReplyStrip, { message: { ...target, role: "user", from: undefined } as Message, botColor: "pink" }));
    expect(own).not.toContain("data-bot-color");
  });
});

describe("reply quote in a sent message", () => {
  const html = renderToStaticMarkup(createElement(ReplyQuote, { message: { ...target, text: "So `--category` sets **the** new category." }, onJump: () => {} }));

  it("is one inset button: bar, name, two lines of plain text", () => {
    expect(html).toMatch(/^<button type="button" data-reply-quote/);
    expect(html).toContain("bg-inset");
    expect(html).toContain(">Willow<");
    expect(html).toContain("line-clamp-2");
    expect(html).toContain("So --category sets the new category.");
    expect(html).toContain('<span class="sr-only">Replying to Willow: </span>');
  });
});
