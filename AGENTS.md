# AGENTS.md

Guidance for AI coding agents (and humans) working on Pixel, the assistant bot for the Pixelbar hackerspace.

Before making structural changes, read:
- [`docs/architecture.md`](docs/architecture.md): design, phase 1 scope, configuration
- [`docs/identity-and-access.md`](docs/identity-and-access.md): tiers and authorisation. **Read this before touching anything auth-related.**
- [`docs/infra.md`](docs/infra.md): how Azure, GitHub, Discord, Home Assistant and Sentry fit together (diagrams). **Read this before touching `infra/`.**
- [`docs/home-assistant.md`](docs/home-assistant.md) and [ADR 0011](docs/adr/0011-home-assistant.md): setup, threat model and the Home Assistant client choices. **Read these before touching Home Assistant.**
- [`docs/discord-components.md`](docs/discord-components.md): buttons, select menus, modals and layout components, when to use them over slash options, and the security rules for clicks. **Read this before adding a component or moving a command off slash options.**

## Current scope: phase 1

Build **the core, the Discord adapter, and the Mastodon publisher (outbound only)**. Do not add Telegram, a database or account linking unless a human asks for it. Design for them, but don't build them. **Terraform:** bootstrap (`infra/bootstrap`, #8) is applied; the Container Apps module, `dev` (`infra/envs/dev`, #9, live) and `prod` (`infra/envs/prod`, #12) are in repo. **Do not apply prod** (`just tf-apply prod` refuses unless `PIXEL_APPLY_PROD=1`) and do not write prod secrets. **CD:** `just deploy dev` rolls Azure `dev`; merges to `main` publish GHCR only. Prod and the docs site ship from the Release workflow (`workflow_dispatch` on `main`, Environment `prod` for Azure). Never copy the Mini / Pixel Dev Discord token into prod. Do **not** start Pixel locally on the same token while `pixel-dev` is up. Do **not** add Postgres or any database; access, schedules and planned linking are files. Do not treat old GitHub issues as ground truth if they disagree with this file, `docs/architecture.md` Deployment, `docs/infra.md`, or `docs/runbook.md`.

## Project at a glance

- TypeScript on Node.js LTS, ESM only. All user-facing text is in English.
- Tiers: `guest` < `friend` < `member` < `admin`. `friend` and `member` are both paid memberships. Everyone else is a guest.
- Tiers come from two gitignored YAML files: `config/admins.yaml` and `config/members.yaml`.
- Every command goes through one dispatcher: check rate limit, resolve identity, check access, then run the handler. Opening a command's form (`prepareForm`) takes a rate-limit token and checks access first too.
- Sentry handles errors, pino writes logs, and `just` runs local tasks.

## Commands

Always go through `just`:

```sh
just dev              # run locally with hot reload
just check            # lint + typecheck + tests with coverage thresholds; must pass before you call a change done
just test             # tests only
just fmt              # auto-format (Biome, and Terraform if `terraform` is on PATH)
just validate-config  # validate the access list files
just validate-secrets # validate infra/secrets.manifest.yaml and list the Key Vault secrets
just pull dev         # pull tfvars, app secrets and every share file (members, devices, data/) for that env
just push dev         # diff tfvars + app secrets + edited share files and push on a yes (never prod from an agent)
just secrets-pull dev # pull that env's app secrets from Key Vault into .env.dev + config/admins.dev.yaml
just secrets-push dev # diff local app secrets against Key Vault and push on a yes (never prod from an agent)
just restart dev      # restart that env's Container App so it reads its secrets again
just check-changelog  # fail if this branch does not change CHANGELOG.md vs origin/main
just changelog-merge  # in a stopped merge/rebase: keep both sides' CHANGELOG [Unreleased] entries when safe
just bump             # cut [Unreleased] into a dated version and bump package.json
just tf-validate      # terraform fmt -check and validate bootstrap + envs/dev
just tf-plan dev      # plan the dev stack (needs Azure login; does not apply)
just tf-apply dev     # apply the dev stack � only when a maintainer says so
just deploy dev       # local GHCR push + Azure pixel-dev (never prod; do not also just dev on that token)
just register dev     # slash commands on Pixel Dev / a test guild (.env.dev or .env)
just register prod    # slash commands on the production guild (.env.prod, PIXEL_ENV=prod)
just ha-devices dev   # pick HA devices and push them to that env's devices.yaml on Azure (also prod)
just openr-doors dev  # list the OpenR buildings and doors that env's account sees, with IDs (asks for the emailed code)
just env dev          # where an env lives on Azure (names only); every laptop tool reads them from scripts/envs.ts
```

If you need a new repeatable task, add a `just` recipe instead of documenting a raw command. A recipe or script that acts on `dev` or `prod` takes the env as an argument and gets everything about it from [`scripts/envs.ts`](scripts/envs.ts): Azure names, the env file and the guards (prod, subscription). TypeScript tools call `loadTarget` (`scripts/target.ts`); recipes `eval "$(pnpm exec tsx scripts/env.ts shell <env>)"`. Don't spell a subscription, resource group, vault or storage account anywhere else (a test checks the justfile).

## Layout

```
src/
  instrument.ts         # Sentry init, loaded with --import before anything else
  index.ts              # entry point: config, Sentry reporter, adapters, health server, shutdown
  app.ts                # buildCore(): access lists, registry, dispatcher (shared with scripts)
  config.ts             # zod-validated env; the ONLY place that reads process.env
  testing/              # test fixtures (fake IDs, contexts); never imported by app code
  core/                 # platform-agnostic: access, command, dispatcher, registry,
                        #   identity, announcer, announcement types, calendar, interpolate,
                        #   errors, ports/
  features/<name>/      # one folder per feature; depends only on core/ and services/
  services/             # access-config, space-status, info-content
  adapters/discord/     # interactive + publishers + calendar source
  adapters/mastodon/    # outbound publisher only (toots); HTTP client stays here
  adapters/openr/       # OpenR doors and the parking gate: HTTP client, Pixel's session (login, refresh, saved)
  adapters/pixel-phone/ # the doorbell: reads pixel-phone's call events from its Storage queue
  observability/        # logger, Sentry helpers, secret scrubbing, health
config/                 # *.example.yaml committed; real admins.yaml / members.yaml gitignored
data/                   # runtime state; gitignored. Safe to delete EXCEPT schedules.yaml, parking-*.yaml and (while a poll is open) attendance.yaml
content/info/           # markdown for /info topics, one file per topic; PUBLIC, reviewed
tests/                  # every *.test.ts, mirroring src/ (tests/core/x.test.ts tests src/core/x.ts); tests/scripts/ for scripts/
scripts/                # envs (the one definition of dev/prod), register-commands, validate-config, changelog check/bump
docs/                   # architecture, identity, infra, Home Assistant setup, ADRs, runbook;
                        #   also the VitePress website: see docs/AGENTS.md before changing it
CHANGELOG.md            # Keep a Changelog 1.1.0; most PRs add an Unreleased entry
infra/                  # Terraform. bootstrap/ is #8; modules/pixel and envs/dev are #9 (do not apply until asked)
```

## Security rules (non-negotiable)

1. **Every command declares `access.minTier`.** There is no default. The registry rejects commands without it.
2. **Authorisation happens only in the dispatcher.** Do not add tier checks inside adapters, and do not skip the dispatcher. A handler may add finer checks, but it must never loosen the dispatcher's decision.
3. **Identify users only by their immutable Discord user ID.** Never authorise based on usernames, display names or nicknames.
4. **`admin` comes only from `config/admins.yaml`** (entries with `ids` like `["discord:<id>"]`, each also present in `members.yaml` with the same ids). Never derive it from anything else.
5. **Fail closed.** Invalid or missing access files, or an empty admin list, mean the bot does not start. Discord IDs must be quoted strings (`^\d{17,20}$`). Never coerce numbers to strings.
6. **Never commit real access files, `.env`, tokens or Discord IDs of real people.** Use example files and obviously fake IDs in tests.
7. **Never log or report secrets.** When logging an action, identify the user with `actorLogFields()`, which gives `user` (`discord:<id>`), `userName` and `userHandle`, so moderators can recognise and ban them. Names are for humans only: act on the ID, never the name. Don't log message content or command arguments unless an ADR says so. The one exception is `/feedback`, where people choose to send a message to the maintainers: it goes only to the `FeedbackSink` (Sentry user feedback), is never logged (only its length), and is redacted first. No `console.log`: everything goes through the one logger, which writes to the console, a rotating file and Sentry Logs. Errors reported while a command runs carry the person's Discord ID automatically (the dispatcher scopes the run); when you report an error that happened because of a particular person outside a command, pass the `actor` to `captureBackground`. Don't write to `process.stdout`, `process.stderr` or a file yourself (the one plain message printed when startup fails, before there is a logger, is the exception), and don't add another logger.
8. **Private data gets private replies** (`Reply.private = true`, which is ephemeral on Discord).
9. **Commands that target a person use a `user` option** and act on the ID the handler receives, never on a name. A subcommand can't be looser than its group (the registry enforces it).
10. **`config/members.yaml` is changed only through the `AccessStore`** (`apply`, or `setTierCapabilities` for a whole level), by admins' commands and by the role sync. Never write that file from anywhere else in Pixel. The one outside writer is a person's hand edit sent with `just push <env>`, which shows the diff, checks it with `admins.yaml` and uploads only if the share hasn't changed since, and sends the same `access.changed` records to Sentry Logs (the person is their Azure account, `azure:<name>`, as there is no Discord ID on a laptop); don't add another. Never add a way to change `admins.yaml` at runtime. The store audits every change, so don't bypass it.
11. **Capabilities are declared in `src/features/capabilities.ts` and enforced only in the dispatcher.** A command that needs one says `access: { minTier, capability }` and both must hold. A feature restriction on a person (including a guest) can only deny access. Apply the same restriction key to its commands and actions. A capability comes only from a grant in `members.yaml`, to the person or to their membership level (`tiers:`; a `friend` grant reaches members too; [ADR 0019](docs/adr/0019-level-capabilities.md)), and a person's `revoked:` list takes one away from them alone, winning over every grant ([ADR 0024](docs/adr/0024-capability-revocation.md)); compute what someone holds with `heldCapabilities`. It never comes from being an admin or from a role, and a guest never passes. Don't check capabilities in handlers or adapters.
12. **Who may use a Home Assistant device is decided only by `core/home-access.ts`.** Only an admin with a personal grant can use `ha-admin`. Switch control requires member access even on a friend-visible device. Reading needs the device's tier floor; acting needs the floor, plus `ha-admin` or the kind's capability, plus an action the devices file allows. Every `/ha` panel, button and autocomplete uses `canViewDevice`, `canActOnDevice`, `visibleDevices` and `actionableDevices`, and never re-implement the check. Refusals say `HOME_DENIED` and nothing about the device; the log has the real reason. Anything that changes a device goes through `DeviceControl` (`features/home/control.ts`): one catalogue call per action, no retries, no queueing, nothing sent when Home Assistant can't be read, one action at a time per device. Never call `home.callService` from anywhere else, and never pass anything a person typed as a service or its data. Doors are member-only (the kind's `minTier`) and can be switched off for everyone with `/admin` → Doors → **Switch door control off…**; check the `KindSwitch` before acting on any kind, as `/ha`'s buttons do.
13. **Discord roles are synced both ways, but only through the members file.** Pixel pushes a person's level to the mapped roles (`DISCORD_ROLE_MEMBER`, `DISCORD_ROLE_FRIEND`) through the `RoleMirror`, and, with `DISCORD_ROLE_SYNC=on`, the `RoleSync` (`core/role-sync.ts`) reads who holds them every minute and changes `members.yaml` through the `AccessStore` ([ADR 0020](docs/adr/0020-two-way-role-sync.md)). That is the only place a role is read. Never let a role decide a tier, capability or admin directly when a command runs, never change an admin from a role, and don't touch roles that aren't mapped.
14. Changes to `core/access*`, `core/home-access*`, `core/home-kinds*`, `core/identity*`, `core/capabilities*`, `core/role-mirror*`, `core/role-sync*`, `adapters/discord/role-mirror*`, `core/ports/door-system*`, `core/ports/gate*`, `adapters/openr/*`, `features/openr/*`, `core/dispatcher*`, `core/registry*`, `core/ui*`, `adapters/discord/controls*`, `adapters/discord/ui-handlers*`, `adapters/discord/attendance-buttons*`, `adapters/discord/doorbell-buttons*`, `adapters/pixel-phone/accept*` or `services/access-config*`, `services/access-store*` or `core/ports/access-store*` need **tests and a human reviewer**. Call this out in the PR description.

## Conventions

- **Dependency direction:** `adapters → core ↝ features → services`. `core` imports nothing from other folders. **discord.js is imported only in `src/adapters/discord/`.** Mastodon HTTP lives only in `src/adapters/mastodon/`, OpenR HTTP only in `src/adapters/openr/`. When the core needs platform data, define a port in `core/ports/` and implement it in the adapter.
- **Adding a feature:**
  1. Create `src/features/<name>/index.ts` that exports a `create<Name>Feature(deps)` factory returning a `Feature`. Dependencies come in through `deps`, never as module-level singletons.
  2. Add it to `buildFeatures` in `src/features/index.ts`, then run `just register dev` (test guild) or `just register prod` so Discord sees it.
  3. Choose the lowest tier that is safe.
  4. Add tests.
- **Components (buttons, selects, modals):** follow [`docs/discord-components.md`](docs/discord-components.md). A control runs a registered action (`Feature.actions`, `core/ui.ts`) through `Dispatcher.act`, with the clicker (by ID) as the actor, so it gets the same rate limit and access checks as a command. Every action declares `access`, like a command. A `custom_id` is public and untrusted: no secrets or personal data in it, parse it exactly and fail closed. Components are built and parsed only in `src/adapters/discord/`; features never mention them.
- **Autocomplete:** an option's `suggest` function is a convenience, never validation. The command must validate the value it receives, because the platform doesn't check it came from the suggestions. Suggestions go through `Dispatcher.suggest`, so they get the same access checks as the command: don't call a suggest function any other way, and never list something the caller couldn't use. Keep them fast (Discord waits 3 s), and don't log what was typed.
- **Home Assistant:** features use the core `Home` and never import `home-assistant-js-websocket`: only `src/adapters/home-assistant/` does. `HOME_ASSISTANT_TOKEN` is a secret (never log it, put it in a message or a test fixture), and it must belong to a non-admin HA user. Calls fail closed: no queueing, no retries of actions, always a time limit. Don't cache reads. Tests use `src/testing/fake-home-assistant.ts`, never a real HA. Devices and actions come only from `config/home-assistant/devices.yaml` (an allow-list, fail closed, errors never echo values). Never offer "any entity", never send a free-form service name or data a person typed, and never call `home.callService` except through `DeviceControl`. What a device can do comes from its kind in `src/core/home-kinds/`: to add a kind, add a file there, list it in `HOME_KINDS`, add tests, and get a human reviewer (rule 14). The devices file cannot invent a service. Pixel never writes `devices.yaml`: people change it with `just ha-devices` (a laptop script that pulls it from Azure, lets a person pick from what Home Assistant has, validates and pushes) or by hand. What Home Assistant has is only something to pick from and never an allow-list: don't give it a tier or actions, or offer it in a command. A device is usable only when a person has put it in `devices.yaml`. Setup and the threat model: [`docs/home-assistant.md`](docs/home-assistant.md).
- **Scheduled posts:** features post to a channel someone picked only through the core `ChannelPosts` (the Discord adapter plugs in the poster), never a platform directly. Check that the person may post there themselves (`ResolvedChannel.caller`), and that pings are opt-in. Long text goes in a `form` field (a modal), never a one-line option.
- **User-set posts:** scheduled messages and polls, and any later user-authored announcement go through the core interpolator (`core/interpolate.ts`) at **post time**. Features call `interpolator.interpolate` right before send (for `/schedule`, pass the scheduled occurrence, not a late send). Date tokens accept a whole-day offset (`{{date+2}}`). Add a token by registering a provider on that interpolator (see `dateTokens`); do not grow an if/else in each feature. Unknown tokens are left as written (`{{name}}`). Don't put tokens in Pixel's own canned replies. After interpolating, `escapeMarkdown` any user-authored text that is embedded in a reply or a portable announcement field � interpolate first so date values are not escaped twice. Never log the template or the interpolated body.
- **Announcements:** features hand an announcement (a typed kind from `core/announcement.ts`) to the `Announcer` and never call a publisher or a platform directly. Publishers decide how each kind looks on their platform. Never hard-code platform accounts, handles or channels: they come from config. Announcement text must be safe to show anywhere, Discord posts must keep mentions disabled, and Mastodon toots must not mention anyone. Which channels get open/closed announcements (and in which style: live, timeline, single) and which get release notes is set at runtime by admins through the core `AnnouncementRoutes` (`/admin` → Announcements, saved in `data/announcement-routes.yaml`); the Discord adapter runs each pairing as its own publisher. Don't hard-code channels, and don't add a style without the same three things: a render in `announce-render.ts`, a publisher, and tests.
- **Mastodon:** outbound only. Features never import it. The HTTP client lives only in `src/adapters/mastodon/`. `MASTODON_ACCESS_TOKEN` is a secret (never log it, put it in a message or a test fixture that looks real). Both `MASTODON_INSTANCE` and the token or neither: missing config leaves the publisher off and Discord still works. Tests map kinds to toot text with plain objects and mock HTTP at the client boundary, never a live instance.
- **OpenR (doors and the parking gate):** features use the core `DoorSystem` port (`core/ports/door-system.ts`) and never import `src/adapters/openr/`, the only place that talks HTTP to OpenR. Pixel logs in as one OpenR account of its own, so OpenR can't tell people apart: Pixel's dispatcher, the `openr` capability and `/park`'s booking are the whole fence ([ADR 0022](docs/adr/0022-openr-doors.md)). Doors come only from `OPENR_DOORS`, never from what OpenR lists, and never from anything a person typed; the gate (`OPENR_GATE_DOOR`) is only opened by `/park` and is never one of those doors. Check the `door` `KindSwitch` before opening anything, as `/openr open` and `openrGate` do. Opening is one call under one deadline: no retries, no queueing, one at a time per door. `OPENR_EMAIL`, `OPENR_PASSWORD`, the emailed code, the login token and the session cookies are secrets: never log them, put them in a message, or use a realistic-looking value in a test. `data/openr-session.json` holds the cookies; don't mirror or copy it. Tests mock `fetch` at the client boundary, never a live OpenR.
- **pixel-phone (the doorbell):** features subscribe to the core `DoorbellEvents` (`core/doorbell.ts`) and accept through the core `DoorbellAccept` port, and never import `src/adapters/pixel-phone/`, the only place that imports `@azure/storage-queue` and `@azure/identity` and calls pixel-phone's HTTP API. Accepting answers a phone call: one attempt under a deadline, never retried, no redirects. `PIXEL_PHONE_API_KEY` is a secret: never log it or use a realistic-looking one in a test. The Answer button follows [ADR 0026](docs/adr/0026-doorbell-button.md). Every call to the queue has a time limit; a message is deleted once handed on, and a malformed one is dropped with a warning, never retried. Never log the phone numbers in an event or a message's contents. Dev reads pixel-phone's dev queue and prod its prod one. Tests use a fake queue, never a live account.
- **Calendar:** features read events from the core `Calendar` (neutral `CalendarEvent`s) and never touch a platform. An adapter plugs in a `CalendarSource` when it's ready. **Text written by other people** (event titles, locations and so on) must go through `escapeMarkdown` before it's put in a reply.
- **Content:** `content/info/*.md` is committed to a **public** repository, so never put secrets (wifi passwords, door codes, tokens) or personal data in it, and don't add member-only topics. Keep topics short and link to the canonical page on pixelbar.nl rather than copying it. Don't invent facts: every claim should come from Pixelbar's own pages or from the board. Adding, removing or renaming a topic needs the commands re-registered (`just register dev` or `just register prod`), and CI loads the real content, so keep it valid.
- **Background work:** a feature that needs it declares `start()`, which returns a stop function. Don't start timers or listeners at import time or in a factory. Anything that runs from a timer must catch its own failures so none escapes as an unhandled rejection.
- **Secrets manifest:** [`infra/secrets.manifest.yaml`](infra/secrets.manifest.yaml) is the one list of Key Vault secrets (names and metadata only, never a value; [ADR 0015](docs/adr/0015-secrets-manifest.md)). A new secret is an entry there plus the setting in `config.ts`, `.env.example`, the architecture table and the runbook (an `infra`-group secret also gets its Terraform variable and write-only entry); `tests/scripts/secrets-manifest.test.ts` names what you missed. **`just secrets-push` / `just push` are the only writers of the `app` group** ([ADR 0017](docs/adr/0017-one-writer-for-app-secrets.md)): Terraform references those secrets but never writes them, so don't add an app secret to `secrets.tf` or give it a Terraform input; `write_secrets` covers the `infra` group only. Don't hard-code a secret's vault name in `locals.tf`. Maintainers sync the `app` group with `just secrets-pull` / `just secrets-push` ([ADR 0016](docs/adr/0016-secrets-sync.md)); the sync never prints a value, so keep it that way. Coding agents never run `just secrets-push prod` or `just push prod`. `terraform.tfvars` is shared through Key Vault (`terraform-tfvars`, the `tooling` group, which Terraform must keep skipping) and holds settings only: secret Terraform inputs go in gitignored `secrets.auto.tfvars`.
- **Config:** a new environment variable must be added to `config.ts`, `.env.example` and the architecture doc's config table.
- **Errors:** throw `UserFacingError` for problems the user should see. Anything else is reported to Sentry, and the user gets a generic reply.
- **Types:** `strict`, no `any` (use `unknown` and narrow it). Prefer `type` over `interface`.
- **Tests:** Vitest. Test features against a fake `CommandContext`. Test the Discord adapter's mapping logic with plain objects, never against a live Discord connection. Mock HTTP (SpaceAPI) at the service boundary, and Mastodon at the client boundary.
- **Coverage:** `vitest.config.ts` sets an 80% overall floor, with strict floors (about 98%) for `core/`, `services/`, the Discord handlers and the observability helpers. Keep platform client code thin: put decisions in plain functions (see `adapters/discord/handlers.ts`) so they can be tested. Never lower a threshold to make a change pass. Add tests instead, or explain why in the PR.
- **Style:** Biome. Don't hand-format.
- **CI/CD:** a change to `.github/workflows/`, which paths run `just check` / Docker / GHCR (the lists in [`.github/path-filters.yml`](.github/path-filters.yml), used by [`dorny/paths-filter`](https://github.com/dorny/paths-filter)), or how prod and the docs site ship must update the pipeline diagrams in [`docs/architecture.md`](docs/architecture.md) and [`docs/runbook.md`](docs/runbook.md) (and [`docs/infra.md`](docs/infra.md) if the hosting picture changes) in the same PR.
- **Runbook:** [`docs/runbook.md`](docs/runbook.md) is how volunteers run Pixel. A change to how Pixel is built, configured, deployed, monitored or recovered (an environment variable, a file it reads or writes, a command to run after a deploy, infrastructure) must update the matching section of the runbook in the same PR. The `🚧 Azure` markers are filled in as the infrastructure lands.
- **Changelog:** [`CHANGELOG.md`](CHANGELOG.md) follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/). Every user-facing or infra change (commands, behaviour, config, deploy, monitoring, operator docs that change how volunteers run Pixel) must add a short entry under `## [Unreleased]` in the matching category (`Added`, `Changed`, `Fixed`, …). Do not invent a version date; `just bump` (and the Release workflow when a maintainer runs it on `main`) writes those when Unreleased is cut. Pure chores (typos, CI-only, no user or operator impact) may apply or request the `skip-changelog` label instead of an entry. Until 1.0, bumps are minor (`Added`) or patch (`Fixed`/`Changed`/other types) only — never major.
- **Dependencies:** keep them minimal. Explain why in the PR when you add one.
- **Configuration:** new features and settings must be configurable from the `/admin` panel wherever possible. Avoid adding new configuration environment variables; environment variables are for secrets and deploy-level infrastructure only (Discord token, Azure URLs, Sentry DSN). Prefer migrating existing configuration environment variables into the admin panel when touching them (see #229 for the pattern). This lets operators change settings at runtime without redeploying.

## Things to avoid

- Privileged Discord intents (`MessageContent`, `GuildPresences`). The one exception is the Server Members Intent (`GuildMembers`), enabled in the Developer Portal only so the role sync can list members over REST; don't request it on the gateway.
- Running more than one instance against the same bot token (every command would be answered twice).
- Committing generated files (`dist/`, coverage).
- Large refactors mixed into feature PRs.
