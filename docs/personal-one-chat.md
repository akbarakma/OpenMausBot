# One chat per bot

Each bot has one chat that the person sees, titled "Main Chat". Everything
that runs in the background ends there. Read this before you change the
server, or merge an upstream release tag that touches a file in the table
below.

## What it does

- **Automations.** A routine's, webhook's or app event's run still happens in
  upstream's hidden run thread. Its report goes to the main chat. Upstream
  sent a webhook's and an app event's report to a "<name> · Results" chat.
  A run that ends on `NOTHING NEW` leaves nothing in the chat, as upstream's.
  The Automations page row says "checked 2:55 PM, nothing new" for it. Older
  "Nothing new" posts (`automation.quiet`) stay out of the bot's context and
  every client hides them.
- **Webhook bursts.** Upstream refuses a webhook's or app event's delivery
  with 429 once it has 3 unfinished runs, so a sender that does not retry
  loses it. With one chat, a delivery joins the webhook's run that has not
  started yet, up to 20 events and 48,000 characters a run, as upstream's app
  events already do, and is never refused for queue depth. A run waits while
  its webhook already works on as many runs as "Unfinished tasks at once"
  allows (3 unless set). `server/personal-webhook-burst.ts` holds this.
- **Activity.** `GET /api/bots/<id>/activity` also lists, as rows with a
  `change` field, the lines the main chat no longer shows: a change that
  applied on its own (its card, long texts cut to 300 characters), a
  check-back and a side job's start and end. `label` is a plain line for a
  client that does not read `change`, such as the iPhone's overview.
  `server/personal-activity-changes.ts` builds them from the main chat, at
  most 200, beside upstream's tool rows.
- **Bot to bot.** A message from another bot runs in one hidden thread per
  sender, upstream's "@sender · work" thread. The receiving bot's main chat
  gets one row for the message and one for its answer: "Message from Kara: …"
  and "Replied to Kara: …". Each row carries a `threadRef` to the hidden
  thread. The sender's chat gets upstream's own request and result rows.
  A bot that sends from one of its hidden work sessions also gets a copy of its
  "Sent to Chloe" row in its main chat (`echoSentToMainChat`), which every
  client shows as "Messaged Chloe".
  `GET /api/bots/<a>/exchange/<b>` returns what two bots said to each other,
  both ways, oldest first, at most 200 lines, with secrets redacted.
- **Side jobs.** `start_thread` on the bot itself always reports back
  (upstream's `report_back`), so the job runs hidden and its result resumes
  the chat that started it.
- **Burst parts and Bot API chats** are hidden.
- **Problems.** The Chief hears of a teammate's failed run in its main chat,
  not in a "Problems to look at" thread.
- **Webhook posts** (`delivery: "post"`) go to the main chat, not "Updates".
- **Tools.** A bot does not see `list_threads`, `close_thread` or
  `rename_thread`. `start_thread`, `post_to_thread` and the threads paragraph
  of the prompt describe hidden work. `post_to_thread` takes `thread_id`
  `"main"` for the bot's main chat. The `trigger` tool's description tells
  a bot to write "reply only NOTHING NEW" for a run with nothing to tell. A
  note on its `instructions` field was not enough: a bot read it and still
  wrote "end quietly". Without it, a bot wrote its own empty reply, such as "nothing to
  report", and every such run posted it as a report.
- **Recall.** A teammate's message and a scheduled or manual routine run
  recall the bot's other conversations, as a person's message does. A side
  job or Burst part the bot started itself does not: its best match was the
  request that started it, and it repeated that request. It reads the main
  chat with `session_search`. A webhook's or app event's run and a Bot API
  chat do not:
  they read text from outside, which could word itself to pull a private
  passage in.
- **New bots** start with a chat titled "Main Chat".
- **Titles.** Upstream titles a new thread from its first message, but only one
  still titled "New thread" or "New task" (`titleTaskFromFirstMessage`), so
  "Main Chat" keeps its name. Only a person's Regenerate title or Rename in
  Advanced mode renames it.
- **Automation turns.** A wait's follow-up runs in the chat that set it, so in one chat it runs in the main
  chat. Upstream treats a chat as an automation's for good once any run used it, which would stop skill
  review, memory capture and cache keep-warm for the bot's only chat. `automatedThread` counts a chat as
  an automation's only while a run works in it, and a run's own thread always.
- **Skill review.** Upstream's review reads a thread's last 40 entries and a digest of everything older,
  up to 40,000 characters. A main chat never ends, so that digest reaches back weeks, and a review wrote a
  replaced rule back into a skill from it. A review that answered stores `reviewedAt`, the time it started,
  on its counter in `skill-review.json`, and `reviewWindow` gives the next review only the messages after
  it. A failed review leaves it as it was. A counter without `reviewedAt` reads the whole chat once.

- **Warm engines.** On a server that does not ration memory, such as bb-1, upstream keeps every idle engine 10
  minutes. With one chat, the chat a person saw in the last 30 minutes keeps it 60 minutes, the prompt cache's
  time on bb-1, and a run or side job nobody watches gives it back after 30 s. Upstream's "Claude starts before you
  send" only starts an engine for a new conversation without a browser or connected apps, so it never fires for
  a bot's one chat.
- **Summarize before the cache goes cold.** A switch in General settings, saved as `restAfter3h` in
  `personal.json` (`server/personal-rest.ts`). On, keep-warm sends no pings, whatever its own switch and window say.
  A chat upstream would summarize while idle (over 100k tokens) is summarized a chosen number of minutes after its
  last turn, while the hour-long prompt cache of that turn still holds it. The "Summarize after" dropdown under the
  switch offers 5 to 50 minutes, saved as `restSummaryMinutes`, with 45 when unset. A new value also moves every
  waiting summary to its turn plus the new minutes, or 30 s from now when that time has passed. Pending summaries are saved in
  `personal-rest-pending.json`, so a restart keeps them. A stop also saves how each waiting chat's Claude process was
  launched, credentials included, in `personal-rest-forks.enc`, sealed under a one-time key in `hook-tokens`
  (`server/personal-rest-forks.ts`). The next start reads both and deletes them; without that launch, the summary
  could not reach the chat's cache. A crash saves nothing, so its waiting summaries fail. A summary still waiting 55 minutes after the turn, for a busy
  bot or a restart, is dropped, because the cache may be gone. A new turn cancels it. A chat near the engine's own
  compaction point (`soon` or `ahead`) is still summarized at once. Off, upstream's 3-minute idle summary runs
  unchanged. While it is on, the keep-warm rows under Limits are hidden.
- **Context meter after a summary.** The engine measures a summarized context only on its next turn, so the meter
  kept the full reading from before. After an idle summary, Compact now or an idle fold, `forgetContextReading`
  (`server/personal-context-reset.ts`) drops `usage.context` and `lastContextModel`. The desktop hides the meter until
  the next turn reports. An idle summary also leaves the "Earlier context summarized" row Compact now leaves, not an
  activity line.
- **Skill paths.** A bot's prompt names a revisioned skill by its `.claude/skills/<name>` link, not its
  `.revisions/<hash>` folder, when the link resolves to that folder (`server/personal-skill-path.ts`). Every skill
  review rewrite made a new folder, so the prompt changed and the next turn re-wrote the whole prompt cache.
- **Memory capture.** The capture step's topic list carries what the topic files already say, newest first, up to
  12,000 characters (`server/personal-capture-topics.ts`). It saw only MEMORY.md, so a fact the bot had filed in a
  topic file came back reworded, or in a new thin topic file.
- **Check-backs.** Upstream's `check_back` is refused unless a person started the turn, so a bot sets one only in
  its main chat, and it wakes there.
- **Live browser.** agent-browser 0.37 runs one command per browser at a time, so upstream's live view waits behind
  a bot's slow command, such as a Google sign-in step. While a bot or person works in the browser,
  `streamPortWhileWorking` in `server/personal-browser-stream.ts` reads the daemon's stream port from its `.stream`
  file and opens the view at once. Its stream server sends frames during the command. It takes that port only when
  the `.pid` process is alive and the `.stream` file is no older than `.pid`, so a dead daemon's port, which may
  now be another bot's browser, is never used. The page-dialog watch then reads Chrome's DevTools address from
  `DevToolsActivePort` in the profile (`devToolsUrlWhileWorking`), since the daemon's `cdp_url` waits too.

- **Photo caching.** Upstream sends a message's screen image, its files and its stored images with `no-store`, so
  every view downloads them again. A server with one chat has one person, so the reason upstream gives for
  `no-store` on `/api/attachments/`, one member's copy reused for another, does not apply. With one chat they are `private, max-age=2592000, immutable`: the desktop and phone keep them 30 days,
  and `private` keeps Cloudflare from storing them. A media grant's range responses stay `no-store`.
  A client that hangs up while the file route is still opening a file, such as a phone scrolling past a photo, has
  already fired `close`. Upstream's stream then never closes the file, and Node ends the server when it
  garbage-collects the handle. The route closes it at once (`closeIfClientLeft`).

- **1Password cards.** Upstream skips 1Password Credit Card items. With one chat, each one is a Vault secret whose
  name reads the card number and whose fields read the cardholder name, type, CVV, expiry date and any custom text
  field. `@1password/sdk` 0.5.0 returns a card's built-in expiry as `Unsupported` with no value, so the server reads
  that one field with the `op` CLI (`op read op://<vault id>/<item id>/expiry`, token in its environment) and gives
  it as `MM/YYYY`. Without `op` on the server's `PATH`, the card still works but has no expiry.

- **1Password Login references.** Upstream fills a Login's password only into its website's sign-in page, so
  `op://<vault>/<Login>/password` opened a card that asked the person to paste a password already in 1Password.
  With one chat, a reference to a Login's `password` or `username` reads it, through the same bots as the item,
  and `password` is read when no field is named. A reference that a secret item of the same name also fits is
  refused. `server/personal-onepassword-logins.ts` holds this.

- **1Password addresses never open a card.** Upstream answers an `op://` reference it cannot read with a card that
  asks the person to type the password, although the reference says 1Password holds it. With one chat, the bot gets
  an error with the reason and the address of every item it may use, and nothing is posted. `replace` is ignored for
  a reference, because a card cannot change the item. Each bot's prompt lists its Logins by address, since upstream
  names them by site and username only. An address holds the item's id when its title would not find it: two items
  share the title, it has a `/` or `?`, or the 80-character label limit would cut it. Before a miss is answered,
  1Password is read once more unless it was read in the last minute (upstream: 10 minutes after the last miss). A
  secret with a plain name still opens a card.

- **Saved login first.** A bot's first `request_sign_in` for a site it holds a saved login for, in its own browser,
  is refused with a pointer to `fill_login` (`server/personal-saved-login-first.ts`). The second one in the same
  conversation within 30 minutes, or any after a `fill_login`, reaches the person, so a CAPTCHA, a passkey or a
  payment still does. Upstream's own guard lets every ask with a `reason` through, and the bots always give one.

- **Reactions from bots.** A bot gets the `react` tool (`server/drivers/personal-react-tool.ts`): it puts 👍 👎 ❤️ 😂
  🎉 👀 on the person's newest line, or on one of their last 10 lines whose text holds the `quote` it gives, stored as
  `{ emoji, by: <bot id>, name, at }`. A second call replaces it. `server/personal-bot-react.ts` checks the call; a
  routine's run or a side job has no line of the person's to react to and is refused. The one-chat prompt tells the bot to
  react, and write nothing, when it would only acknowledge. A turn that only reacted still marks the chat unread, and its
  notification reads "Reacted 👍 to “okay thanks”". Claude loads the tool up front, not behind its ToolSearch.

- **Browser screenshots and attachments.** Upstream auto-posts an end-of-turn browser snapshot (`kind: "screen"`) after
  polling the browser every 6 s, and auto-attaches every `fromTool` image returned by `agent_browser_screenshot` or
  `Read` onto the reply. With one chat (`server/personal-browser-media.ts`), `browserCapture` stays out of
  `screenPollers` (eliminating background polling, lane contention, end-of-turn stalls and automatic `kind: "screen"`
  posts; the WebSocket live view is unchanged), and `fromTool` images are dropped so screenshots and `Read` inspections
  stay private to the bot. `attach_file` loads up front in Claude (not behind ToolSearch), accepts exact screenshot paths
  recorded from the current turn's `agent_browser_screenshot` / `agent_browser_snapshot` calls directly (without opening
  `.agent-browser` or `DATA_DIR` broadly, and with Chrome's `agent_browser_screenshot` also saving to disk), and parks
  its attachments onto the turn's single reply bubble via `landTurnFiles` instead of posting separate empty-text bubbles
  above it (excluded from `generate_image`'s per-turn cap). The browser and workspace prompts note that
  `agent_browser_screenshot` and `Read` images are private unless sent with `attach_file`.

A hidden thread is a thread whose `routineRunId` starts with `work:`. Every
client already hides a thread that has a `routineRunId`, and a person who
writes in a routine's run thread reveals it; a `work:` thread stays hidden.
No field is new, so an official package reads the same data and shows these
threads as hidden runs.

## The setting

`personal.json` in the data folder with `{ "oneChat": true }` turns it on.
The server reads it at start (`loadOneChat`) and sets `OMB_ONE_CHAT=1` for
itself and the tool processes it starts. With the file absent, the server
behaves as upstream's. Tests turn it on with the launcher's `oneChat` option.

## Files

`server/one-chat.ts` holds the logic, and `server/one-chat-exchange.ts` the
exchange route. The rows' words are `server.oneChat.*` in `en.json`,
`de.json` and `pt-br.json`. `server/one-chat.test.ts` and
`server/one-chat.e2e.test.ts` cover it, with `server/one-chat-automated.e2e.test.ts` and
`server/one-chat-review.e2e.test.ts` for the skill review. Upstream's files only call it:

| File | Line the fork adds |
|---|---|
| `server/index.ts` | `loadOneChat(DATA_DIR)` at start |
| `server/index.ts` | `oneChatMainThread`, used by `resolveResultsThread`, `eventResultsThread`, `resolvePostThread` and `createChiefNotices` |
| `server/index.ts` | in `coordinateBots`: `pairThread` after `workThreadFor`, `hideWorkSession` for a thread it creates, `markPairExchange` "asked" after the enqueue |
| `server/index.ts` | in `coordinateBots`: `echoSentToMainChat` around upstream's `sentRow(…)` |
| `server/index.ts` | in the coordinator's `report`: `markPairExchange` "replied", after upstream's check for a result row it already wrote, so a restart adds no second row |
| `server/index.ts` | `start_thread`: `oneChatOn()` joins `body.reportBack === true` |
| `server/index.ts` | `hideWorkSession` in the Burst and Bot API `opened` callbacks |
| `server/index.ts` | `withMainThread` around the `post-to-thread` body |
| `server/runtime/envelope.ts` | `sideJobQuote` around the person's quoted request: a side job's note does not quote it |
| `server/host/handoff-sent.ts` | `sideJobLine` around the two rows a side job leaves: "Started a side job: Title" and "Side job finished: Title" |
| `server/index.ts` | `mainChatPosts(store, …)` as the store `leaveThreadPost` writes to: a bot's own post into its main chat is stored as its text, so every client shows it |
| `server/index.ts` | `workSessionRecalls` in the direct turn's `autoRecallPrompt` call |
| `server/index.ts` | `automatedThread(routines, store, …)` in place of `routines?.runForThread(…)` in the skill review, memory capture, memory restore, dream and cache keep-warm checks |
| `server/index.ts` | `reviewWindow(store.activePath(…), since)` in the skill review's `transcript` dep |
| `server/skill-review.ts` | `Counter.reviewedAt`, set by `settleCounter` from a review's `startedAt` when it answered, and passed to `deps.transcript` as `since` |
| `server/index.ts` | `exchangeRoute` from `server/one-chat-exchange.ts`, before the bot overview route |
| `server/index.ts` | `threadsPrompt(THREADS_PROMPT)` in the direct turn's prompt |
| `server/index.ts` | a person's message reveals a run thread only when `!isWorkSession(task)` |
| `server/host/chief-notices.ts` | `deps.mainChat` before the notices thread lookup |
| `server/default-bot.ts` | the intro goes to the bot's chat when `oneChatOn()` |
| `server/store.ts` | "Main Chat" as a new bot's first title, and for the chat made when the last one is deleted |
| `server/host/bot-link-host.ts` | `hideWorkSession` on the "@sender · work" thread `openThread` makes when a bot of the person's other place hands work over |
| `server/agents-turn.ts` | `OMB_ONE_CHAT` in the tool process's environment |
| `server/drivers/agents-catalog.ts` | `oneChatTools` in `availableTools`; `BOT_REACT_TOOL_DEFINITION` after `THREAD_POST_TOOL_DEFINITION`, which `oneChatTools` drops without one chat |
| `server/drivers/agents-call.ts` | `callBotReactTool` after the `post_to_thread` call |
| `server/drivers/agents-claude-defer.ts` | `withDeferMarks` leaves `react` loaded |
| `server/index.ts` | `botReact` as `/api/internal/react` before `post-to-thread`; `replyOrReaction` around the reply of a direct turn's "done" notification |
| `scripts/control-omb.ts` | the launcher's `oneChat` option |
| `scripts/testing/control-omb-ui.ts` | `ui launch --one-chat`: a one-chat fixture whose fake engine reads `room-plan.json` in its data folder |
| `server/automation-reports.ts` | `newestAutomationLines` skips an old quiet post |
| `server/routines.ts` | `heldByBurst(this.runs, run)` in the `held` test of `tick` |
| `server/index.ts` | `mergeWebhookDelivery` before `enqueueWebhook` and `burstPending` around `activeWebhookRunCount` in the `WebhookManager` options; `burstCaps` after `tieAutomationsToBots` |
| `server/app-trigger-host.ts` | `burstPending` around the app triggers' `pending` count |
| `server/routes/status.ts` | `withChangeRows` around `readBotActivity` in the bot activity route |
| `packages/phone-protocol/src/activity.ts` | `ActivityRow.change` |
| `server/delta-context.ts` | `isContextMessage` leaves out a post with `automation.quiet` |
| `packages/phone-protocol/src/routine-run.ts` | `AutomationLine.quiet` |
| `server/index.ts` | `autoCompactAt` after `nativeCompactTokens`: a turn's context reading carries `compactAt`, the point `compactBudget` gives, so the app can mark it. It is absent with `context.autoCompact` off |
| `server/store.ts`, `packages/phone-protocol/src/wire.ts` | `TaskUsage.context.compactAt` |
| `server/index.ts` | `createInboxMutes` before `createTeamMessages`, its `shape` passed to `createPlaceInbox`, `inboxMuteRoutes` after `createInboxRoutes`, and `dotted` passed to `createAutomationReports` |
| `server/automation-reports.ts` | the optional `dotted` dep: a report it allows also marks its chat unread |
| `server/host/place-inbox.ts` | the optional `shape` dep, applied to the list `view` returns, so `count` follows it |
| `packages/phone-protocol/src/inbox.ts` | `InboxRow.automation` and `InboxView.mutedAutomations` |
| `server/index.ts` | `sendNtfy` from `server/personal-ntfy.ts`, after `phonePush.offer` in `broadcast` |
| `scripts/control-omb.ts` | `OMB_NTFY_URL` (loopback only) with `OMB_NTFY_TOPIC`, and `OMB_ONE_CHAT`, cross into the fixture |
| `server/host/place-inbox.ts` | `readWork` only without one chat: a report the person read stays listed until Mark done |
| `server/drivers/session-idle.ts` | `oneChatIdleMs` in `engineIdleMs` where memory is not rationed: a chat a person saw in the last 30 minutes keeps its idle engine 60 minutes, and other threads 30 s |
| `server/browser-live.ts` | `streamPortWhileWorking` in `connect`, after `launchReady` and before the status check |
| `server/browser-live.ts` | `hostShortcutModifiers` from `server/personal-browser-keys.ts` at the top of `input`: a Mac viewer's Cmd and a letter reach Chrome on Linux as Ctrl and that letter, which Chrome there takes for select all, copy, cut, paste and undo |
| `server/browser-runtime.ts` | `scrollToTarget` from `server/personal-browser-scroll.ts` before the `StepCall` in `agentRequest`: agent-browser clicks an element found by CSS or text outside the window when it shows only in part, and answers success |
| `server/host/browser.ts` | `devToolsUrlWhileWorking(port)` before the `cdp_url` relay in the live view's `devTools.url` |
| `server/host/browser.ts` | `holdLimits: personalHoldLimits()` from `server/personal-browser-hold.ts` in the `BrowserLive` options: a hold whose last view dropped, such as a phone in the background, lasts until the 5-minute idle limit instead of 2 minutes |
| `server/onepassword.ts` | `readsCards` from `server/personal-onepassword-cards.ts` in the `wanted` filter of `load`, `cardFields` and `cardMainTitle` at the top of `secretValues` and `mainTitle`, and `fillCardExpiry` before `contents` returns in `sdkOnePasswordClient`; from `server/personal-onepassword-logins.ts`, the `loginRefs` field set in `load` and emptied in `clear`, `findLoginReference` in the `loginReference` method that `resolve` falls back to, the `loginRefs` branch at the top of `read`, `loginRefs` in `markUsed`, `itemAddresses` as the `addresses` method, and `missMayReread` at the top of `refreshOnMiss` |
| `server/bot-logins.ts` | from `server/personal-onepassword-logins.ts`: `loginAddressesPrompt` at the end of `secretsPrompt`, the second lookup after `refreshOnMiss` in `linkedSecret`, and the `unreadAddress` method |
| `server/host/secret-cards.ts` | `unreadAddress` in `requestCustomSecret` before the card is posted, and `!isOnePasswordAddress(label)` on `replace` in `customRequest` |
| `server/host/warm-summary-host.ts` | `createRestWarmSummary(…)` in place of `createWarmSummary`, its `fork` option, and `fork: warm.forkOf(threadId)` in the `compact` call |
| `server/drivers/claude-warm-summary.ts`, `server/contracts.ts` | `cacheKeepWarm.fork`, and `compact`'s `fork` option, used when the thread has no process or parked launch of its own |
| `server/host/warm-summary-host.ts` | `forgetContextReading` after `setHandedMessages` in `native` and after a fold that wrote a summary; `oneChatOn()` joins `askedByPerson` for the compaction row |
| `server/index.ts` | `restWindowMs(…)` around the window in the keep-warm `windowMs` dep |
| `server/index.ts` | `restRoutes` after `inboxMuteRoutes`, with the same owner test |
| `server/skills.ts` | `stableSkillFile` around a manifest skill's path in `skillsSystemPrompt` |
| `server/memory-upkeep.ts` | `topicsWithNotes` around `memoryTopicIndex` in the capture call's prompt |
| `server/index.ts` | `dictationRoutes({ upgrades })` from `server/personal-dictation.ts`, after `restRoutes` |
| `server/index.ts` | `savedLoginFirst`: `refusal` in `requestSignIn` before the card, `fillTried` in the `/api/internal/fill-login` route |
| `server/routes/threads.ts` | `messageMediaCacheControl()` from `server/personal-media.ts` as the `cache-control` of the screen image route, the message file route except a media grant's, and an image from `GET /api/attachments/<name>` |
| `server/routes/threads.ts` | `closeIfClientLeft(stream, res)` from `server/personal-media.ts` after the message file route's `close` listener |
| `server/index.ts` | from `server/personal-browser-media.ts`: `turnScreenshots` alongside `turnAttachmentsByTurn` (`endTurn` in `revokeInternalCapabilityGeneration`, `note` after `/api/internal/browser/mcp`, `allowed` in `saveTurnFile`), `generatedImageCount` in `imageTools`, `!dropToolImage(event)` on `assistant_image`, `!skipBrowserScreenPoller()` around `browserCapture`, `browserMediaPrompt()` in `browserPromptFor`, and `publishTurnAttachment` in `/api/internal/attach-file` |
| `server/bot-attachment.ts` | `allowedFiles` option in `SaveBotAttachmentInput` and `openAllowedTurnFile` fallback in `openSource` |
| `server/browser/dispatch.ts` | `savePersonalBrowserScreenshot` in `agent_browser_screenshot`, appending `Screenshot saved at <path>` |
| `server/drivers/agents-claude-defer.ts`, `server/drivers/agents-mcp.ts` | `oneChat` flag to `withDeferMarks` and `alwaysLoadPersonalTool` so `attach_file` loads up front in Claude under one chat |
| `server/drivers/agents-call.ts` | `attachFileReplyText` for `attach_file`'s parked reply wording |
| `server/workspace.ts` | `workspaceMediaPrompt()` in `workspaceLocationsPrompt` when `attachFile` is on |

`server/index.ts` and `server/store.ts` are at their size limit in
`scripts/testing/file-size-ratchet.test.ts`, so each line above joins an
existing line.

## Dictation through Wispr Free

The composer mic in the desktop and iPhone apps streams to `/api/personal/dictation`, a WebSocket that
`server/personal-dictation.ts` relays to a Wispr Free server's live route (`/v1/dictations`), the protocol Orebyte
uses. The client sends 16 kHz mono 16-bit PCM as binary messages, then `{"type":"stop"}`, and gets one
`{"type":"transcript","text"}` or `{"type":"error","code","message"}` before the socket closes. The token stays on
the server. A plain `GET` answers `{"available"}`, so the desktop shows the mic only when the server can transcribe.

- `OMB_WISPR_TOKEN` turns it on, and `OMB_WISPR_URL` replaces `http://127.0.0.1:3011`. On bb-1 both are in the
  drop-in `~/.config/systemd/user/openmausbot.service.d/wispr.conf`, readable by its owner only.
- Each recording sends Orebyte's defaults: light cleanup, formal style, automatic language.
- `dictation-dictionary.json` in the data folder is the word list: `[{ "word": "Tailscale" }, { "word": "cloud",
  "replacement": "claude" }]`. Every word goes to Wispr Free as a keyterm, 200 at most, and each `replacement`
  swaps the whole heard word in the answer, case-insensitively. Each recording reads the file again, so an edit
  needs no restart. A malformed file or entry is skipped.
- A refusal (bad token, every account at its limit) goes straight to the client. If the live socket breaks or
  gives no answer within 60 s of stop, everything recorded goes once through `/v1/audio/transcriptions`.

The desktop's composer uses it through `wisprSpeech` in `src/lib/personal-dictation.ts`, only in a window on a
remote server that answers `available: true`; calls keep upstream's speech bridges. Upstream files it changes:

| File | Change |
|---|---|
| `src/lib/use-composer-dictation.ts` | `useWisprDictation` joins `ready`, and a recording picks `wisprSpeech` while it is on |
| `src/components/Composer.tsx` | no call buttons; the mic shows while the bot works; Simple mode always shows the mic and one round button: Stop while the bot works and the field is empty, else Send, dimmed while there is nothing to send |

The iPhone app streams the same way (`ios-personal/App/SpeechDictation.swift`, a port of Orebyte's capture and
stream), with the same two-button composer, and colours your bubble and the round button with the bot's
`userBubbleTone` shade (`MyBubble` in `ios-personal/App/SpeechBubble.swift`); a room keeps grey and the accent.

## Phone alerts through ntfy

The iPhone app is signed with a free Apple ID, which cannot receive Apple push,
so upstream's phone push never reaches it. With `OMB_NTFY_TOPIC` set, each
approval, question, sign-in and finished reply is posted to that topic on
ntfy.sh, and the ntfy app shows it. The alert holds the notification's title,
or only the bot's name for a finished reply outside a room, then the first
200 characters of its text, and `openmausbot://chat/<threadId>` as
its click link, so a tap opens the chat in MausBot. The server sends none while
the iPhone app holds a live stream: a stream with a phone key and without the
desktop's `window=1`. `OMB_NTFY_URL` replaces `https://ntfy.sh`. On bb-1 both
are set in the drop-in `~/.config/systemd/user/openmausbot.service.d/ntfy.conf`.

## Inbox

A routine's report lands in the bot's Main Chat and in the Inbox, so one
busy automation can fill the Inbox. "Mute in Inbox" takes one automation's
reports out of it, old ones included. Its questions, approvals and failures
still show, and its Main Chat post and notification are unchanged.

Upstream marks a chat unread for a report only when it failed, asked a
question or needs review. One chat also marks the bot's Main Chat unread for
any other report the Inbox lists, so the sidebar shows a dot. A muted
automation's report and a "Nothing new" post leave it read. `inboxMutes.dots`
decides this through `createAutomationReports`'s `dotted` dep.

Upstream moves a report the person has read to Done. One chat keeps it listed until Mark done, so a report read
in the reading view is still there on return. Upstream's Pinned and Finished lists opened old threads and are
left out, and "Active Threads" leaves out a chat that is only unread, because each report already marks the
bot's Main Chat unread and the sidebar dot shows it. The Inbox count stays the asks only. A collapsed "Done" foot
lists what was marked done or answered.

`server/inbox-mutes.ts` keeps the muted automation ids in `inbox-mutes.json`
in the data folder. A report's line in `place-inbox.json` names no
automation, so `automationOf` matches the "<name>: " its text starts with
against the bot's routines, webhooks and run names. A run's name covers an
app event's trigger and a name before a rename. `shape` labels each matched
row with `automation` and drops a muted automation's `result` rows.
`POST /api/inbox/automations/<id>/mute` and `/unmute` answer with the new
list, for the place's owner only.

The desktop app mutes from a report read in full (`InboxReading.tsx`), with
Undo on a toast, and from a grey bell beside each switch on the bot panel's
Automations page (`AutomationsPage.tsx`). The bell is always shown in the same
place, and a muted one has a filled background. The Inbox and the bot panel share
one slot: `slotGivesWay` in `simple-side-panel.ts` closes the one open
before, and a bot panel closed that way stays wanted, so it returns when the
Inbox closes.

## Desktop app

`ONE_CHAT` in `src/lib/one-chat.ts` is true in this app.

- A message between two bots shows in each bot's chat as one centered line,
  "Messaged Kara" or "Message from Kara", with Kara's face and no text.
  A click opens the exchange in a modal: both bots' messages, oldest first,
  with the time under each reply.
- In hidden work, a side job shows one centered line when it ends: "Side job
  finished · Count again", "Side job failed" in red, or "Side job stopped".
  Its start row and its result box are not drawn, because the bot says both
  in its own words. `oneChatRow` in `src/lib/bot-exchange.ts` picks these rows and the
  exchange rows; `OneChatLine` draws them.
- A bot's main chat leaves four kinds of line to the Activity page
  (`movedToActivity` in `src/components/moved-to-activity.ts`): a quiet run,
  a change it made on its own, a check-back and a side job's rows. A teammate
  exchange stays. Hidden work in the modal still shows every row. The iPhone
  app hides the same four (`movedToActivity` in
  `ios-personal/Sources/CompanionCore/OneChat.swift`), and its Home row and
  update pill preview the last line the chat still shows.
- `movedToActivity` on both apps also leaves out the prompt that a wait's
  follow-up or a "when the usage limit resets" automation starts its turn
  with: a user line with `automated` and no `peerAsk`. The bot keeps it in
  its history, and the wait's card on Activity shows the follow-up.
- The Activity page opens on Changes, with Tools and All beside it
  (`src/components/ActivityChanges.tsx`). A change row offers Undo, or Cancel
  for a wait, except a team setup, whose Undo deletes the bots it added, and
  a department memory save. A pending check-back offers Cancel, and a side
  job's row opens the job. Undo and Cancel ask in a confirm dialog first.
- The sidebar's bot preview skips the lines the chat leaves to Activity
  (`src/components/Sidebar.tsx`), so an old "Nothing new" post is never the preview.
- On iPhone, an automation post's name and time sit inside its bubble, as on
  the desktop.
- Where a change line is still drawn, in hidden work, it reads like "Test
  Bot 1 added a skill: browser-site-login", with no Undo, Cancel, Details or
  Share. A click on the line opens the place that holds the change: a skill's page, the
  Automations page, the Model card, Bot settings (with the Instructions
  editor when the instructions changed), or the team map for a team setup
  or a department memory save. A deleted skill, automation or bot, a wait
  and an app setting are plain text. A running wait shows its follow-up on
  hover; a person stops it by asking the bot, which has `cancel_wait`.
- No centered line has a chevron.
- Outside the main chat, a check-back is a centered line: "Will check back Fri 9:00 AM · Cancel", then
  "Checked back Fri 9:00 AM". Hovering shows the bot's note.
- "Messaged Kara" shows no hand-off status chip.
- A run's post starts with the automation's line inside the post: an icon
  for what started it (webhook, clock, plug for an app event, hourglass for
  a wait, play for Run now), its name and its time. The whole line opens the
  run, so there is no "See run". A failed run says "didn't finish" in red
  with a red left edge, and one that waits on the person says "needs you" in
  amber with an amber edge. A quiet run is the line alone. The post is never
  split into several bubbles or table cards. A copied card keeps the line
  above it. `AutomationHead` in `src/components/AutomationHead.tsx` draws it.
- A click on anything that names hidden work opens it read only in the same
  modal: an automation post's first line, a side job row, an Inbox line, a notification, a
  `#Title` link. `openThread` in
  `src/state/thread-navigation.ts` decides it for all of them, by the
  thread's `routineRunId`, and opens upstream's fork panel state, which
  `WorkModal` shows instead of the side panel. With no chat on screen it
  shows that bot's chat first.
- A run shows no "Run details" bar. Its "Back to results" led to the main
  chat behind the modal, and the Automations page has each automation's
  Logs.
- Hidden work has no message box and no note in its place. A bot reads its
  own hidden sessions with `session_search` when asked why something failed.
- Nothing starts or switches threads: the chat ⋯ menu has no New thread and
  no thread list, the sidebar's bot menu has no thread items, the + menu has
  no "New conversation with", ⌘⇧N does nothing, a message has no Fork, and
  hovering a Simple bot row opens no list of its threads. A bot row lists
  nothing under it: its face and line show a running automation or side job,
  and a side job's question reaches the Inbox's Needs you tab.
- A compaction is one line across the chat with a rule on each side,
  "Context compacted", as T3 Code draws it. The engine's own compaction and
  OpenMausBot's summary draw the same line, with no hint, no summary and no
  "New chat" offer. It shows only while Tool calls is on (`quietRow`); a
  Fresh start divider always shows. The bot can still find older messages
  with `session_search`.
- The Context card shows no percent: one row with the bar and "116k / 1M".
  A tick on the bar marks `compactAt`, and hovering the bar says "Compacts on
  its own at 180k". The percent counted against the whole window, so a 1M bot
  read 12% just before a compaction at 180k. The Advanced composer meter shows
  the same. Compact now shows from half of `compactAt` (90k for Mira),
  because the 80% rule that showed it is 800k on a 1M window, past the point
  where the bot compacts, and below half a compaction frees little. Like the
  old rule, it hides after a compaction until the bot replies, and with no
  `compactAt` it falls back to 80% of the window (`compactOffered` in
  `src/lib/context-warning.ts`). It asks "Compact Mira's conversation?" first, because a compaction can't
  be undone. `useCompact` in `src/components/ContextWarning.tsx` asks it for
  the card, the composer meter and the context warning.
- The model is picked only on the panel's Setup card. The chat header has no
  model chip, and the card has no Reasoning row. Its Model row reads like
  "Opus 5.5 · Medium", and its menu has the Thinking row, stays open after a
  pick so the level can be set next, and opens to the thinking level while
  the bot works, as the header menu does upstream. In Advanced mode a stalled
  first reply's Switch AI opens bot settings, since no header chip exists.
- A model's name has no provider: "Opus 5.5", not "Claude Opus 5.5", and
  "DeepSeek V4.1 Flash (Juxta)", not "Cliproxy · DeepSeek V4.1 Flash (Juxta)".
  The menu's headings and the engine icon still tell the engines apart. A
  one-word name such as Cursor's "Auto" keeps its provider. Only the desktop
  drops it; a saved pick stores ids, so nothing else changes.
- A failed reply that a model change fixes (out of credit, at a limit,
  overloaded) offers "Switch model", which opens the panel's Model row.
  Upstream puts a full model picker in the chat there.
- There is no Start fresh. Its divider cut off the bot's context in its only
  chat with one click and no undo. A long chat is summarized by
  auto-compaction, or by Compact on the panel's Context card.

| File | Change |
|---|---|
| `src/state/thread-navigation.ts` | `openThread` opens hidden work in the fork panel |
| `src/state/fork-panel.ts` | `openForkPanel` leaves the bot panel and other side panels open |
| `src/components/ApprovalCard.tsx` | `AppliedLine` for any change that applied on its own, a new automation included, before upstream's `TriggerCard` |
| `src/components/bot-panel/panel-link.ts`, `page-registry.ts`, `PanelShell.tsx` | a panel link may name one item (`detail`), so the panel opens on that skill |
| `src/components/ThreadChip.tsx` | `oneChatRow` draws a bot exchange or side job row as `OneChatLine` |
| `src/components/ChatView.tsx` | no message box and no note for hidden work in the fork panel; no Fork on a message; `AutomationHead` inside an automation's post, or above its copied card, in place of `AutomationCaption`; no run details bar; no model chip |
| `src/components/ChatView.tsx` | `movedToActivity` filters the main chat's rows |
| `src/components/ActivityPanel.tsx` | the Changes, Tools and All tabs and `ChangeLine` for a row with `change` |
| `src/lib/automations.ts` | `statusLine` says "checked …, nothing new" for a quiet latest run |
| `src/components/ChatMoreMenu.tsx` | no `new-thread`, `threads` and `start-fresh` items |
| `src/components/settings/pages/AppPages.tsx` | `RestAfterRow` in Simple's General rows, `RestAfterGroup` above Privacy in Advanced's General page |
| `src/components/CacheKeepWarmSettings.tsx` | no rows while `useRestAfter()` is on |
| `src/components/SidebarBotMenu.tsx` | no thread items in Simple's bot menu |
| `src/components/Sidebar.tsx` | no "New conversation with" in the + menu; no activity rows under a bot row, because a row switched the chat to a hidden thread (`Sidebar.one-chat.test.ts`); the bot preview skips `movedToActivity` lines |
| `src/App.tsx` | ⌘⇧N starts no thread; `WorkModal` in place of `ForkPanel`, which neither collapses the sidebar nor closes on a narrow window |
| `src/components/bot-panel/PanelHome.tsx` | no `BotConversations` and no Start fresh row |
| `src/components/DigestChip.tsx` | `CompactionChip` draws the "Context compacted" line |
| `src/components/chat-bubble.ts`, `ChatView.tsx`, `GroupView.tsx` | `quietRow` hides the "Context compacted" line while Tool calls is off |
| `src/components/bot-panel/ContextCard.tsx`, `src/components/ComposerContextMeter.tsx`, `src/lib/context-meter.ts` | no percent, the `compactAt` tick on `ContextBar`, and Compact now from half of `compactAt` |
| `src/components/ContextWarning.tsx` | `useCompact`: Compact asks first |
| `src/components/bot-panel/PanelHome.tsx`, `src/components/ModelPicker.tsx` | no Reasoning row; the Setup card's Model row (`row`) carries Thinking and the level (`reasoningElsewhere`) |
| `src/components/FirstReplyRescueRow.tsx` | Switch AI opens bot settings in Advanced mode |
| `src/lib/simple-model-menu.ts` | `bareModelLabel` drops the provider from a model's name |
| `src/components/inbox/InboxPanel.tsx`, `InboxRow.tsx`, `InboxReading.tsx` | rows with 32px faces and day headers, a "Needs you" pill on asks and one round Mark done check on hover for news; rows leave out the automation's name, which the reading view shows in full on its own line; the list keeps its scroll and marks the line just read; the reading view has no breadcrumb or menu, and Open in chat, Mark done and Mute in Inbox as buttons |
| `src/components/FailedTurnFix.tsx` | with `ONE_CHAT`, the model fix is a Switch model button that calls `openBotSettings(dispatch, "model")` |
| `src/components/DigestChip.tsx` | `CompactionChip` returns the one-chat line before upstream's `onNewChat` hint |
| `src/components/inbox/inbox-view.ts` | `textOf` drops the automation's name a report starts with |
| `src/components/bot-panel/AutomationsPage.tsx` | the Mute in Inbox bell beside each switch |
| `src/components/bot-panel/simple-side-panel.ts` | `slotGivesWay`: the Inbox and the bot panel share one slot |
| `src/components/inbox/InboxActive.tsx` | `!ONE_CHAT` before the unread-only test in `inboxAttentionEntries` |
| `src/components/inbox/InboxPanel.tsx` | the fork's list with day headers, then upstream's Done foot and `InboxActive` with the open chat marked; no `PinnedThreads` or `FinishedThreads`, and a finished notice opens the reading view, not the chat |
| `src/components/CheckBackLine.tsx` | a centered 28px line like `OneChatLine`, with Cancel |
| `src/components/ThreadChip.tsx` | `OneChatLine` gets no `HandoffStatusChip`: Akbar keeps "Messaged Kara" as it is |
| `src/components/ChatView.tsx` | in the fork panel, upstream's Chat activity filter and unread card stay off, so hidden work shows every row |

Upstream's tests for those menus, the applied-change line, the run details bar, the compaction rows, the context meter, the model picker, the model menu and the rescue row mock `@/lib/one-chat` with `ONE_CHAT: false`,
so they still test upstream's paths. Add that mock to a new upstream test
that fails on a missing thread item.

## Merging an upstream release

1. For a conflict in a file above, keep upstream's change and put the fork's
   line back.
2. If upstream adds a place that calls `store.createTask` for a bot, decide
   where it leads: the main chat, or a hidden thread with `hideWorkSession`.
   List it here.
3. Run `corepack pnpm exec vitest run server/one-chat src/lib/bot-exchange ThreadChip thread-navigation ChatMoreMenu ApprovalCard TriggerCard panel-link ChatView.controls ChatView.automation ChatView.one-chat-automation RoutineResultsNavigation DigestChip ContextCard ComposerContextMeter context-warning ModelPicker simple-model-menu FirstReplyRescueRow FailedTurnRow CompactionChip Sidebar.advanced-back server/store server/automation-reports SidebarBotRead Sidebar.simple-mode Sidebar.one-chat Sidebar.plus-menu Sidebar.working-folder server/inbox-mutes server/host/place-inbox src/components/inbox simple-side-panel CheckBackLine server/drivers/session-idle file-size-ratchet`,
   then upstream's tests named after each server file above, with the
   setting off.
