# OpenMausBot agent notes

## Personal fork

This public fork customizes the desktop interface for Akbar's mb-0 and the
server bb-1 runs. The upstream repository is `milind-soni/OpenMausBot`.

Before starting Personal development or packaging, read
[`docs/personal-development.md`](docs/personal-development.md) for profile isolation and the authenticated client workflow.

- mb-0 is only a client: Personal starts no local server or updater. Keep the `personalClient` hooks listed in `docs/personal-development.md` under "No local server".
- bb-1 runs this fork's server package. Build it with `corepack pnpm package:personal-server` and install it with the steps in the `upstream-release` skill. Nothing updates by itself: Akbar asks for each update.
- Do not change bb-1's other services: the Gmail relay and its tunnel, the watch timers and `otp-cleaner`.
- When Akbar corrects work done under a skill in `.claude/skills/`, or you find your own miss, add the step that would have caught it to that skill in the same run. Commit only that file, and say so in your report. This edit needs no go.
- Put a server change in a new file and call it from upstream's file in one line. Every such line is listed in [`docs/personal-one-chat.md`](docs/personal-one-chat.md); read that doc before changing the server or picking an upstream commit that touches a file it lists.
- Keep each server change behind the one-chat setting (`oneChatOn()` in `server/one-chat.ts`), so upstream's tests pass with it off.
- A change to saved data only adds fields. An official package must still read the data folder.
- Preserve the server's existing API contracts and authentication.
- Keep the iOS app in `ios-personal/`; install it with `ios-personal/run-sim.sh` on the simulator and `ios-personal/run-device.sh` on Akbar's iPhone. Upstream has no `ios/`, so leave upstream files alone for iOS work.
- Install on the iPhone only through `ios-personal/run-device.sh`, not from Xcode. On a free Apple ID, Xcode reuses the cached profile until it expires, so a reinstall keeps the old expiry date. The script deletes that profile first, so each install gets 7 days from that moment.
- Show an iOS change to Akbar on the simulator (`ios-personal/run-sim.sh`) and wait for his OK before `ios-personal/run-device.sh` installs it on his iPhone. State this step in the plan instead of asking about it.
- Test an iOS change yourself: drive the simulator with the device tools and look at the screens you changed, and run `swift test --filter` on the unit tests named after the changed files. Do not run the XCUITest files in `ios-personal/UITests` unless Akbar asks; each test relaunches the app, and a few files take over 10 minutes.
- Defer release notifications until Akbar requests them.
- Use isolated fixtures for development and verification; do not mutate live conversations or settings during tests.
- When a check needs a real engine on bb-1, use only Test Bot 1 (DeepSeek) and Test Bot 3 (Haiku). Never test on Mira, Maui, Frosty or Kara.
- The installed app is MausBot (`com.akbarakma.mausbot`), the only OpenMausBot app on mb-0. Do not install the official app there.
- Disable upstream binary auto-updates or point them at this fork's releases before installing a custom build.
- Installed Personal shows its bundled UI; bb-1 answers only API, stream, upload and WebSocket requests.
- Build and install Personal with `corepack pnpm package:personal --install`; use `dev:personal` while editing.
- Before reporting a UI change as installed, confirm the running Personal window shows it, not only that the bundle contains it.
- Take single upstream commits with the `upstream-release` skill. Never merge an upstream tag or upstream `main`.
- Before picking an upstream commit that touches `src/components/bot-panel/` or another file listed in [`docs/personal-bot-panel.md`](docs/personal-bot-panel.md), read that doc.
- Before picking an upstream commit that touches a file listed in [`docs/personal-sidebar.md`](docs/personal-sidebar.md), read that doc.
- Test a Personal UI change with only the test files named after the changed files, for example `corepack pnpm exec vitest run WorkingRing ChatView.controls`, plus `typecheck` and `lint`. This takes seconds.
- `corepack pnpm test` runs the whole kept suite in a few minutes. Run it after upstream picks or a change across several areas, not for a small UI change. Do not use `vitest related`: it follows imports and pulls in most of the suite.
- The suite is green on `main`, so a failing test is yours to settle in the same run. Fix the code when it broke. When the fork changed the behaviour on purpose, update the test, or delete it when nothing is left to check. Name each test you updated or deleted in your report.
- Keep the suite small: this fork holds only tests for code it changed, plus login, secrets, saved data and wording. Upstream's CI tests the rest. Delete a test that always skips on mb-0. To bring one back, run `git checkout v0.1.171 -- <file>`.
- Show a UI change to Akbar in `dev:personal` and wait for his OK before `package:personal --install`.
- Change UI text in `src/locales/en.json` only. This fork ships English only, so leave the other locale files and `source-hashes.json` as they are, even when their translation goes stale. Skip `generate-locale.mjs` and `pnpm i18n:check`.

## Public repository credentials

- Keep provider credentials on the server; do not copy them into this checkout.
- Store local secrets in OS credential storage or ignored `.env.local` files.
- Commit only dummy values in `.env.example` or `.env.*.example` files.
- Treat `VITE_*` variables and packaged frontend code as public; never put secrets in them.
- Keep passwords, tokens, private keys, pairing links, session data, and signing credentials out of tracked files and screenshots.
- Keep inherited deployment and release workflows disabled until Akbar requests their setup.
- Before committing, inspect `git diff --cached` and `git diff --cached --name-only` for credentials and private files.
- Check each local secret file with `git check-ignore -v -- <path>` before committing or pushing.
- Stop publication if a secret appears; redact it when reporting the problem.

Before claiming a server or conversation change works, follow
[`docs/verification/README.md`](docs/verification/README.md). Always launch an
isolated fixture; never verify mutations against the user's live app or data.

UI changes follow [`DESIGN.md`](DESIGN.md).

## Comments

Write a comment only for what the code cannot say:

- a license or attribution notice;
- a fact forced by something outside this code (a vendor, CLI, OS, browser,
  Electron or protocol behaviour), with its version when it has one;
- the doc comment of a public contract: the wire types in `shared/`, the
  driver interface, the preload bridge, `config.json` fields people edit;
- a link to an upstream issue;
- a security invariant or a known open risk.

Do not narrate what the next line does, restate a name, record history ("used
to", "no longer", PR or issue numbers, plan or slice names: git has it), point
at other files, draw banners or leave commented-out code. When our own code
needs a paragraph to explain a surprise, change the code instead: a better
name, a type, an extracted function, one shared helper. A rule ("never X",
"must match Y") belongs in a type, a test or a lint rule. Never suppress a lint
rule that guards correctness; fix the code.

More specific `AGENTS.md` files override this note within their directories.
