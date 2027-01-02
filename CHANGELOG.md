# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Until 1.0.0, releases stay on 0.x: `Added` bumps minor, `Fixed`/`Changed` (and the other Keep a Changelog types) bump patch. The major version is never bumped automatically.

## [Unreleased]

### Added

- **/schedule redesign (#303):** one timing question at a time (once = date and time; weekly/fortnightly = days + time with no separate date; monthly = day-of-month + time), a plain summary line on drafts and saved schedules, one edit screen with Content / Timing / Channel (and Poll options), attendance presets (weeknight and weekend), and last delivery outcome in the list (posted, skipped, failed or paused). Existing `schedules.yaml` entries keep posting at the same times. Makes #301 impossible; draft PR #302's When/days sync is unnecessary. Part of #285 (list status); private missed-post DMs are still open there. `schedule.edited` logs include start, recurrence kind and days.

### Fixed

- **/schedule monthly day-of-month and fortnightly phase (#304):** creating or editing a monthly (or every-2-months) schedule for the 31st in a shorter month no longer rewrites the start day to that month's last day, so later months still aim for the 31st (clamped only when posting). Changing only the time of a fortnightly or weekly schedule — or its days while keeping the same every-N-weeks interval — keeps the existing week phase instead of sliding onto the other weeks.
- **Door control after a missing `home-switches.state`:** Pixel still starts with doors and the gate off (the deliberate fail-closed from #288), but now logs `home.kind_switch_missing` so operators can see why. `/park`'s `parking.gate_failed` log message matches the real reason (for example `off`) instead of always saying "not confirmed" (#299, Sentry PIXEL-2V).

### Changed

- One `prod` approval now covers both deploying Pixel and registering Discord slash commands.

## [0.31.0] - 2026-12-29

### Added

- Admins can restrict one community feature for a person, including a guest, for a day, a week, 30 days or until lifted. Use `/admin` → People → **Restrictions…**.

### Changed

- Friends with `schedule-posts` can schedule messages and polls. Check existing friend grants before release. Switch control needs membership.
- Pixel admins automatically inherit all active capabilities, including door access and `ha-admin`. Personal revocations and restrictions still apply.
- `/whoami` shows commands, active grants and restrictions. **Access & permissions** shows who can use grants. Choose specific capabilities instead of granting everything.
- Everyone can suggest places and vote in `/im-hungry`. Friends and members can add links and use `/food`. Both work without grants. Sentry counts new places, wishlist items and stock reports.

## [0.30.0] - 2026-12-28

### Added

- **`/im-hungry`** (#292, Sentry PIXEL-2T). Members with the `im-hungry` capability get a private panel of places to eat near the hackerspace: add a name with an optional note and http(s) link, vote once per place (toggle off with **Remove my vote…**), and see the list sorted by votes then name. Near-duplicate names offer voting for the existing entry first. The last vote removed drops the place; admins can remove any place or empty the list. Distinct from `/food` (snacks in the space). Saved in `data/im-hungry.yaml` (safe to delete). Grant the capability after deploy and re-register Discord commands (`just register`, a Release, or `just deploy dev`).

- **`/food` members can clear their own items** (#238, Sentry PIXEL-2A, PIXEL-2R). **Clear my items…** (replaces **Remove my request**) opens a multi-select of that member's wishlist requests and out-of-stock reports, asks for confirmation, then clears only what they picked. The same name on both lists appears as two options. Food alerts get a post for each clear. Admins keep **Admin tools… → Out of stock…** for clearing any item or emptying the list. Duplicate out-of-stock reports still keep only the first reporter, so only that person (or an admin) can clear it.

### Changed

- **`/food` Report out of stock** no longer offers wishlist items to pick from. It opens a free-text form only (“What did we run out of?”), so the wishlist stays “I want X” and out of stock stays “we ran out”. The home panel intro matches that phrasing. An old **Report out of stock** button that opened the wishlist picker still opens the form.
- **`/food` home panel** renames **Add new item** to **Add wishlist item**, puts **Report out of stock** beside it in red (danger), and leaves **Clear my items…** grey after those two.
- **Food alerts name who added or removed an item.** New wishlist entries, admin removals, admin out-of-stock clears, and emptying the wishlist or out-of-stock list now post the person's display name (no ping), matching the existing out-of-stock and member-clear wording. Joining an existing wishlist request (+1) still sends no notification. Emptying a list only goes ahead if it still matches the confirmation, so a second click while the alert is posting cannot wipe items added since.
- **`/food` panel header** is titled **🛒 Food** instead of **🛒 Food Wishlist**, so it is distinct from the **Wishlist** list heading below (#253, Sentry PIXEL-2Q).

### Fixed

- **`/im-hungry`** now pages through complete places, summarizes long vote removals, rejects changes that would prevent a reload, and asks admins to reconfirm after list changes. Logs omit submitted place names.

- **Terraform PR checks** now validate without Azure credentials. Stateful checks require protected `main`, separate planning identities and environment approval. Maintainers must [migrate permissions](docs/runbook.md#terraform-plan-migration) before enabling them (#263).

- **Discord role sync** keeps an admin's level change across restarts until Discord confirms it for every linked account. The private admin panel flags pending changes. Before upgrading with two-way sync enabled, reconcile any old failed pushes using the [runbook](docs/runbook.md#role-sync-recovery) (#262).
- **Door control** restores the last saved setting even after a crash. Missing or invalid state starts off. A failed save leaves control off in memory and warns admins. Switching off cancels unsent Home Assistant, OpenR and parking gate requests even across a quick re-enable. Requests already sent may still take effect (#261).

- **`/food` Report out of stock** wording no longer sounds like the out-of-stock list is empty, and it matches the two-list intent: the wishlist is “I want X”, and out of stock is “something we have is about to run out”. Empty and non-empty pick panels, the free-text form, and the home panel intro all say that; list titles stay **Wishlist** and **Out of Stock** (#249, Sentry PIXEL-2M).

### Removed

- **Closing-time reminders** (#247, Sentry PIXEL-2K). `/closing-time`, **Admin → Closing time**, and the automatic reminder after a confirmed space-closed announcement are gone. Open/closed announcements themselves are unchanged. After this deploy, Discord needs the commands re-registered (`just register`, a Release, or `just deploy dev`). `data/closing-time.md` is no longer read and is safe to delete. Leftover `notifications.closingTime` in `data/announcement-routes.yaml` is read and dropped, and disappears the next time that file is saved. Leftover `DISCORD_CLOSING_TIME_CHANNEL_ID` and `PIXEL_CLOSING_TIME_FILE` are ignored. A leftover `closing.time` in `MASTODON_ANNOUNCE_KINDS` is dropped. Operators must remove `discord_closing_time_channel_id` from `terraform.tfvars` and from Key Vault `terraform-tfvars` before the next Terraform apply.

### Security

- **`/schedule`** only lists, counts and previews posts when you can see every destination, including reminder and results channels. If you lose channel access, you can still delete your own schedule without a preview (#265).
- Update vulnerable dependencies in Pixel and the documentation site.

## [0.29.0] - 2026-12-17

### Added

- **`/food`** posts new wishlist entries to the existing **Food alerts** channel set in `/admin` → Announcements. Joining an existing request sends no notification.

### Changed

- **/schedule draft button says Save** (#243, Sentry PIXEL-2E). New and edited drafts both use **Save** (was **Schedule** for new, **Save changes** for edits), and creating one now confirms with **Saved.** like an edit, so the label isn't read as "show the schedule".

### Fixed

- **/schedule edit preview matches the saved view and the real post** (#242, Sentry PIXEL-2D). After editing a message, the draft no longer shows the raw stored template (`{{date}}`, `<@id>`) in the same place as the filled preview: that slot is always filled for the next post, like the schedule panel and what actually goes out. The panel title and Name field are filled the same way, auto-names refresh when the text changes (a Rename still sticks), and auto-names no longer keep raw mention markup.
- **Release notes are posted again when a new version comes online.** The image never contained `CHANGELOG.md`, and Pixel looked the notes up by the git SHA the image was built from instead of the `package.json` version, so every release channel stayed silent. The image now ships `CHANGELOG.md` and the notes are found by version. A version that was never announced is posted on the first start after this deploy.

## [0.28.1] - 2026-11-28

### Fixed

- **Mentions in scheduled posts** (#239, #240). After 0.28.0, a schedules file with any message saved before it was refused as invalid (`post: Unrecognized key: "mentions"`), so no schedule ran and none could be made or changed. The old **Pings** setting is now read and dropped, and disappears from `data/schedules.yaml` the next time a schedule is saved; nothing needs fixing by hand.
- Message drafts in `/schedule` have a **Mention someone…** button that adds a person's mention to the message. Typing `@name` in the form never worked: Discord leaves it as plain text there.
- When the person who made a schedule can no longer use `@everyone` or `@here` in its channel, the people and roles it mentions are still pinged; before, nobody was.
- Pixel's own posts (reminders, results, food and parking notices) never ping, even when a name in them looks like a mention, and no longer need Mention Everyone for it.

## [0.28.0] - 2026-11-26

### Added

- Attendance polls can now close at a **fixed weekday and time** (e.g. Wednesday 23:59), as an alternative to the existing duration options (#234, Sentry PIXEL-28). The **Closing** button on the draft switches between duration mode (1 hour, 1 day, 1 week…) and day & time mode. In day & time mode, pick the weekday from the menu, then press **Closing** to set the time. For recurring schedules, the poll closes at the next occurrence of that day and time after each post. Duration mode still works exactly as before.
- **The doorbell in Discord** (pixel-phone#19, #212). When someone rings the Pixelbar doorbell, Pixel posts "Someone's at the door" with an **Answer** button in the channel admins pick with the new `/admin` → Doorbell (saved in `data/doorbell.yaml`). Answering needs a friend or member membership and the new `doorbell` capability (grant it to a level with `/admin` → Capabilities): Pixel asks pixel-phone to pick up, and says privately whether you're on it, someone was first, or it's too late. The post then says who answered, or that nobody did. New settings `PIXEL_PHONE_URL` and `PIXEL_PHONE_API_KEY` (Key Vault `pixel-phone-api-key`), set together with `PIXEL_PHONE_QUEUE_URL`; Terraform: `pixel_phone_url`. The button follows [ADR 0026](docs/adr/0026-doorbell-button.md).
- Pixel can read the doorbell's calls from pixel-phone (pixel-phone#19, #211). With `PIXEL_PHONE_QUEUE_URL` set (Terraform: `pixel_phone_queue_url`, which also sets `AZURE_CLIENT_ID`), Pixel polls pixel-phone's `phone-events` Storage queue about once a second with its managed identity and hands each call event to the core; posting them in Discord comes next. Malformed messages are dropped with a warning, and a queue outage is logged and reported to Sentry once without affecting the rest of Pixel. Unset means nothing changes. Adds the `@azure/storage-queue` and `@azure/identity` dependencies.
- Times are easier to type wherever Pixel asks for one (`/schedule`, `/admin` → Parking) (#200). New: `in 30 minutes` / `in 2 hours` / `in 3 days`; ordinals such as `14th oct`, `oct 1st` and `the 3rd`; `noon` and `midnight` (the end of that day); `tonight`, `this evening`, `fri evening` (19:00), and `tonight 8` (20:00). A time of day, such as a poll's reminder or the parking reset, also takes `noon` and `midnight`. Words for a stretch of time (`morning`, `next week`) are still refused, not guessed.
- `/park for:` now previews what you type: `2h → until 12:30`, or what to try when it can't read it, plus the offered lengths that contain what you typed. It's the only slash option that takes a time; elsewhere times are typed on forms, which Discord can't autocomplete (#200).
- `/park for:`, **Another length…**, staying longer and **Give it to someone…** in `/admin` → Parking also take an end time: `until 17:00`, `till 5pm` or just `17:00`, as well as `2h30` and `rest of day` (#200).
- When Pixel can't use a time, it now names the field, says why when it can (it has passed, there's no 31 Feb, `morning` is too vague) and shows examples that work, the same way everywhere.
- **`/food`** opens an interactive panel for managing a rolling wishlist of snacks and food members would like the hackerspace to stock. Members with the `food-wishlist` capability can add items, remove their own requests, and report items out of stock. Each wishlist entry shows the item and who requested it. If someone requests an item that's already on the list, they're added to its requesters (matching is case and whitespace insensitive). Admins can remove any item and clear items from the out-of-stock list. Members can only remove their own request; if several people requested an item, removing takes only that member off the requesters, and the item leaves the list once every requester has removed theirs or an admin removes it. Out-of-stock items are shown in a separate section of the panel. New optional setting `DISCORD_FOOD_ALERT_CHANNEL_ID`: admins are notified in that channel when something is reported out of stock (unset means no alert). The wishlist is saved in `data/food-wishlist.yaml`. Run `just register dev` / `just register prod` after deploying.
- When a new Pixel version is released, the changelog for that version is posted in Discord once. Admins choose the channel(s) with `/admin` → Announcements → **Add a release channel…** (saved in `data/announcement-routes.yaml` with the open/closed routes; there is no environment setting). Long changelogs are trimmed and link to the full GitHub Release notes. Progress is kept in `PIXEL_DATA_DIR/release-announced.yaml` (version plus which release channels already got it), so a channel that failed or wasn't open yet can catch up on the next start without re-posting to ones that already succeeded (#222).
- **Notification channels are now configurable from `/admin → Announcements`**. Set where Pixel posts bot status (online/offline), closing time reminders, parking activity and food out-of-stock alerts with `/admin → Announcements → Set notification channel`. The setting is saved in `data/announcement-routes.yaml` and survives deploys. The old environment variables (`DISCORD_ANNOUNCE_BOT_CHANNEL_ID`, `DISCORD_CLOSING_TIME_CHANNEL_ID`, `DISCORD_PARKING_CHANNEL_ID`, `DISCORD_FOOD_ALERT_CHANNEL_ID`) still work as a one-time seed/fallback but log a deprecation warning. This makes all notification destinations admin-configurable at runtime without redeploys (#229, PIXEL-24).
- **`/food` admin tools**: Admins can empty the wishlist or out-of-stock list in one go (with confirmation), and add comments to wishlist items. Comments are admin-only notes (multiple per item, 250 characters each). On the home panel admins only see **Admin tools…**; that opens a short menu (**Wishlist…** / **Out of stock…**) and then the action they need (remove, comments, clear, empty). The home wishlist shows a compact `💬 N` count for admins; full comment text lives in **Comments…**. Use comments for notes like "Only available from supplier X" or "Need to check if still wanted" (#236, Sentry PIXEL-29).

### Changed

- **Scheduled messages can now mention people** (#239, Sentry PIXEL-2B). The "Pings: on/off" toggle is gone: Pixel detects what mention types you've typed (`@everyone`, `@here`, role mentions, user mentions) and validates them against your permissions in the target channel. User and role mentions (`<@userid>`, `<@&roleid>`) are allowed for anyone who can schedule posts (member tier with `schedule-posts` capability). `@everyone` and `@here` still need the Mention Everyone permission. Permissions are re-checked when the post goes out, so if you've lost access by then, those mentions won't ping. This applies to messages, polls and attendance polls.
- **`/food`** no longer asks you to retype an item name to remove it, clear it from out of stock, or (when it's already on the wishlist) report it out of stock: those actions use a drop-down of the relevant items. The home panel also has a **+1 an existing item…** menu so you can join a request without typing. Adding a name that only differs by separators (such as `Club Mate` vs `Club-Mate`) joins the existing entry; a close but not identical name opens a prompt to **+1** / **-1** the similar item or **Add as new**. Item names are limited to 100 characters so every entry fits in those menus.
- Forms that take a time (`/schedule` When, Reminders and Results; `/park` and `/admin` → Parking) show the same kind of examples as their placeholders, for example `19:00 · fri 8pm · 14th oct · tomorrow noon · in 2 hours` (#200).
- **`next fri`** now means Friday of next week (weeks start on Monday), not the coming Friday. `fri` or `this fri` is the coming one (#200).

## [0.27.1] - 2026-11-16

### Changed

- Poll reminders no longer say when the poll closes, just which poll and a link to it (#210).
- No poll reminder is posted in the last 30 minutes before a poll closes, including one that's running late (#213).
- Parking spot names in the bot's output are now shown with quotes, like **"neighbour-1"**, so they're clearly distinct from the surrounding text. Spot names can have spaces, capitals and punctuation, and quotes make them read unambiguously (#219).

- Tests now live in a top-level `tests/` folder that mirrors `src/` and `scripts/`, so a change to a test is easy to tell from a change to the code it covers. No behaviour change.

## [0.27.0] - 2026-11-05

### Added

- `/schedule` can post **attendance polls** for "who's coming?" (#199). Unlike a Discord poll, there's no winner: Pixel posts a message with a button per answer (1 to 5), counts the answers itself and shows each answer's total and who picked it. Anyone in the server can answer once: pressing another answer switches, and pressing yours again takes it back. On the draft, choose which answers count as coming and, with **Results**, a channel for the totals so far at a time on the day it closes (such as 17:00 for a poll open until midnight) and the final totals when it closes, in your own words with `{{count}}`, `{{names}}`, `{{question}}` and `{{link}}`. When the results channel is the poll's own channel, both posts reply to the poll. **Colours** on the draft picks each answer's button colour: grey (the default), blue, green or red. The buttons keep working across restarts. Votes are kept in `data/attendance.yaml`: back it up with `schedules.yaml`, and don't delete it while a poll is open.

## [0.26.0] - 2026-11-04

### Added

- The commands page on the website now covers everything `/admin` can do, section by section: People, Capabilities, Discord roles, Announcements, Closing time, Doors, OpenR and Parking.
- **`/wiki [query:]`** searches [Pixelbar's wiki](https://wiki.pixelbar.nl) and lists the matching pages as links, with **See all results** on the wiki when there are more than fit. Typing suggests page titles. When whole words find nothing, it tries them as the start of words, so `clean` finds Cleaning. `/wiki` on its own, or a search that finds nothing, replies privately with buttons for the wiki's top pages: the ones its Main Page links to, so editing that page changes them. Open to everyone. New optional setting `WIKI_API_URL` (default `https://wiki.pixelbar.nl/w/api.php`). Run `just register dev` / `just register prod` after deploying.

### Changed

- `/admin` lists Parking first in its section menu, and the Parking panel shows spots in alphabetical order (ignoring case). `/park` and the order spots are handed out in are unchanged.
- The `/park` panel lists spots in separate **Free**, **Taken** and **Closed** groups, free ones first, so you can see at a glance where there is room.
- `just pull dev|prod` now mirrors every file on the env's share: `members.yaml`, `devices.yaml` and all of `data/` (schedules, parking spots, opening times and bookings, announcement routes, the closing-time message) into `config/<env>/`, never the OpenR session or the logs. `just push` sends back any of them you edited since the pull, checked the way Pixel reads them, and only if Pixel hasn't changed them since; a mirror you didn't touch is never pushed over Pixel's changes. Files Pixel reads only at startup make it offer a restart straight away. The announcement routes mirror moved to `config/<env>/data/`. Run `just pull` once before your next push.

## [0.25.2] - 2026-11-04

### Changed

- Parking spot names can have punctuation and accented letters, such as `'t Hoekje` or `Smith & Co., no. 3`, and can start with a digit. Only line breaks and the characters Discord reads as formatting (`\ * _ ~ | < > [ ]` and the backtick) are refused. A name with commas still works where you list several spots separated by commas.
- Pixelbar can have up to 100 parking spots, up from 25. `/admin` → Parking shows them 25 a page with **‹ Previous** and **Next ›**, and `/park` lists as many as fit and says how many more there are.

## [0.25.1] - 2026-11-04

### Changed

- Parking spot names can have capitals, such as `A1`. Pixel keeps them as written but matches them ignoring case, so `/admin parking` finds `A1` when you type `a1`, and `a1` can't be added next to `A1`.

## [0.25.0] - 2026-11-04

### Added

- When something typed on a form is wrong (a bad spot name, a time Pixel can't read, an OpenR code that doesn't work), the private reply now has **Fix it**, which opens the form again filled in with what was typed, instead of starting over. Every form opened from a button or menu gets it when its action refuses what was typed, which today is every `/admin` form, including Parking (where a form's mistake now comes back this way instead of on the panel). Discord can't check a form before it's sent, so this is the nearest thing. `/schedule` already keeps what was typed in its draft, and `/park` shows its problems on its panel.

### Changed

- Parking spot names can contain spaces (`by the bins`), as well as lowercase letters, digits and `-`. Where `/admin` → Parking takes several spots, separate them with commas; spaces still work when no name has one.

## [0.24.0] - 2026-11-03

### Added

- `/admin` → People → **Revoke capabilities…** now also lists and revokes a capability someone gets from their membership level: it's taken away from that person alone, and everyone else at the level keeps it. It's saved as a `revoked:` list on their entry in `members.yaml`, which wins over every grant and stays when their level changes. **Grant capabilities…** gives it back. The person's panel shows revocations, `/admin` → Capabilities counts them, and the person is DMed. See [ADR 0024](docs/adr/0024-capability-revocation.md).

### Changed

- CI/CD uses [`dorny/paths-filter`](https://github.com/dorny/paths-filter) with [`.github/path-filters.yml`](.github/path-filters.yml) to decide which expensive jobs run. Markdown-only changes skip `just check`, the Docker smoke build and GHCR. A change to `src/`, the lockfile, workflows, Dockerfile, `justfile`, `config/` or `content/info/` still runs the matching job (fail closed); if the filter job itself fails, those jobs still run, and CD still uploads Sentry maps after a successful publish. Azure plans still skip unless Terraform files under `infra/` changed. The content-hash skip (`scripts/ci-inputs.sh` and the Actions cache markers) is gone.

- **`/admin` is one command with a panel** instead of about twenty subcommands and groups. `/admin` shows Pixel's status, with **Reload the access lists** and a **Go to…** menu of sections:
  - **People**: look someone up with a person picker, then **Change level…** (with a reason), **Grant capabilities…** / **Revoke capabilities…** (pick several, then a reason), **Grant every capability…**, **Sync their Discord roles** and **Capabilities in detail**.
  - **Capabilities**: who holds what, and what the friend and member levels get.
  - **Discord roles** (**Sync everyone**), **Announcements** (**Add a channel…**, **Stop announcing in…**), **Closing time** (**Change the message…**), **Doors** (switching door control off asks first), **OpenR** (**Log in**, **Enter the code…**, **Log out…**, which asks first) and **Parking** (the parking panel, now with **← Admin**).

  Every change runs exactly what the old subcommand ran, with the same checks, audit and logs. The docs write admin tasks as a path, such as `/admin` → Doors → **Switch door control off…**. Run `just register dev` / `just register prod` after deploying, so Discord drops the old subcommands. If a Pixel admin who isn't a server Administrator can't see `/admin` afterwards, run `just command-access dev` / `prod`.

- **`/ha` is one command with a panel** instead of `/ha list`, `/ha status`, `/ha set` and `/ha open`. `/ha` lists the devices you may see, grouped by kind with their state, with a menu to pick one; `/ha device:` goes straight to one. A device shows its live state and a button for each thing you may do to it (**On**, **Off**, **Toggle**, **Lock**, **Unlock**), with the one it's already at greyed out. Pressing one says what really happened above the device's fresh state. The rules haven't changed: the same capabilities, doors for members only and only lock and unlock, every press checked again, one action at a time, and no buttons while admins have switched doors off. The website's commands page shows the new panel. Run `just register dev` / `just register prod` after deploying, so Discord drops the old subcommands.

### Changed

- The website's commands page shows `/schedule` and `/park` as they now look: pictures of their panels, with the buttons and menus (the list, the form, a draft and a schedule; not parked, parked, and someone's in my spot), instead of the old subcommands. `/admin parking` is a one-line card like the other admin commands, and `/park` is in the command picker on the home page.

- **`/admin parking` is one panel** instead of nine subcommands. It shows every spot, whether it's open, who's in it and the settings. **Manage a spot…** opens one spot: **Open…** / **Close for today** (borrowed) or **Close…** / **Open again** (permanent), **Edit…**, **Remove…**, **Free the spot…** and **Give it to someone…** (with a person picker). **Open spots…** and **Close spots…** do several at once, asking for times only when they apply; **Add a spot** and **Settings** are forms filled in with what's saved. Instead of `evict:True`, a change that would end someone's booking says whose and asks first. Run `just register dev` / `just register prod` after deploying.

- **`/park` is one command with buttons** instead of `/park for:` and four `/parking` subcommands. `/park` opens a private panel that shows who's in which spot. When you're not parked, pick how long (**Park for 1h**, **Park until 23:59**, … from the durations in the settings, greyed out when they won't fit) or **Another length…**. When you are, **Open the gate**, **Leave**, **Stay 1h longer** / **Stay until 17:00** (only what fits before the spot closes), and **Someone's in my spot**, which shows whether it will move you or end your booking before it does. Problems are explained on the panel. `/park for:` still books straight away. The reminder DM now points to `/park`. Run `just register dev` / `just register prod` after deploying, so Discord drops `/parking`.

### Added

- **Poll reminders:** on a poll's draft in `/schedule`, **Reminders** sets a channel and a time of day. While the poll is open, Pixel posts a reminder there every day at that time, with the question, when it closes and a link to the poll. It never pings. Reminders stop when the poll closes, so a weekly Monday poll open for a week reminds every day that week. You need to be able to post in the reminder channel yourself. Edit the poll to change them, or clear the time to turn them off. Schedules gain optional `reminder`, `lastPoll` and `lastReminderAt` fields in `data/schedules.yaml`; existing files load unchanged.

### Changed

- **`/schedule` is one command with buttons, menus and forms** instead of eight subcommands with options. It opens a private list of every scheduled post; pick one to see exactly what it will post next and, if you made it, **Edit**, **Pause**/**Resume** or **Delete** it (Pixel asks first). **New message** and **New poll** open a form for the channel, when, the repeat and the text, then show a draft with the time Pixel understood and the post filled in; weekly days, a poll's duration and several answers, and pings are chosen on the draft, only when they apply. Nothing is saved until you press **Schedule**, and anything wrong is explained on the draft. Editing can now move a schedule to another channel. Only the person who made a schedule can pause, resume or delete it (before, anyone with `schedule-posts` could). Buttons last 15 minutes and a restart drops them, along with any unsaved draft. Run `just register dev` / `just register prod` after deploying, so Discord drops the old subcommands.
- The website's light mode has a new logo: the original glowing logo printed on paper, with vivid orbits and a white-hot star, in the nav bar and the landing page's animation. It replaces the flat pixel-art version.

## [0.23.0] - 2026-11-02

### Added

- Times can be typed as `now` (the next whole minute) or `now+<duration>`, such as `now+30m`, `now + 2h30` or `now+1 day`: in `/schedule`'s `when` and in `/admin parking open|close`'s `from` and `until`. In `until`, `now` is the real now, not the opening's start.
- `/admin parking` (admins only) manages Pixelbar's parking spots, the first part of assigning spots at the gate with `/park` (#150). `add-spot`, `edit-spot` and `remove-spot` keep the list of spots: **permanent** ones (our own, open every day until the reset) and **borrowed** ones (open only when an admin opens them). `open` opens borrowed spots for a while (`from` defaults to now, `until` to the reset, and a second `open` that day replaces the first) or lifts a permanent spot's closure; `close` ends a borrowed spot's opening for today or closes a permanent spot until a time. Nothing runs past the daily reset (23:59 by default). `settings` sets the reminder, grace period, reset and the durations `/park` will offer, and `status` shows it all. Spots and settings are saved in `data/parking-spots.yaml`, opening times in `data/parking-windows.yaml`; neither is safe to delete ([ADR 0021](docs/adr/0021-parking-files.md)). Run `just register dev` / `just register prod` after deploying.
- `/park for:` gets a member with the new `parking` capability a spot at the gate for as long as they need (`30m`, `2h30`, `rest of day`), but only if one is free for that whole time: Pixelbar's own spot first, then the borrowed spot that fits most tightly. Pixel saves the booking, then opens the gate, then says where to park. Pixel can't open the gate yet (#154), so for now the reply says to open it the usual way. If nothing is free for that long, the gate stays shut and Pixel names the longest stay that would fit. `/parking list` shows who's parked where, since when, until about when, and how long each spot stays open; `/parking leave` frees your spot. Every booking ends at the daily reset (23:59). Admins see bookings in `/admin parking status`, end one with `/admin parking free`, and need `evict:True` for an `open`, `close`, `edit-spot` or `remove-spot` that cuts into one. Bookings are kept in `data/parking-bookings.yaml` until they end (no history); it's not safe to delete. Grant the capability with `/admin capabilities grant`, and run `just register dev` / `just register prod` after deploying.
- Parking reminders and `/parking extend` (#153). 15 minutes before someone's parking time is up, Pixel DMs them: when it ends, `/parking extend for:` with the most extra time their spot allows (or that it can't be extended, because the spot closes or parking ends at 23:59), and when Pixel will end it. 5 minutes after their end, if they haven't left or extended, Pixel ends the booking and DMs them that it has; the daily reset and an admin's `free` or `evict` DM them too. `/parking extend` adds time up to the spot's close or the reset, and sends a new reminder before the new end. The reminder and grace times are `/admin parking settings`. A reminder is never sent twice, even across a restart, and a DM that can't be sent (`parking.dm_failed` in the logs) never stops a booking ending. Run `just register dev` / `just register prod` after deploying.
- `/parking taken` for when someone else is in your spot. If another spot is free for the rest of your time, Pixel shows it and `confirm:True` moves you there; if nothing else is free, Pixel ends your booking, asks you to leave and reports it to the board. Either way the spot is closed until the end of the day, so nobody else is sent there, until an admin opens it again with `/admin parking open` (`status` shows it as reported taken).
- A parking channel for admins (`DISCORD_PARKING_CHANNEL_ID`, `discord_parking_channel_id` in Terraform; off when unset). Pixel posts every parking change there: bookings, leaving, extending, endings, taken-spot reports, admins freeing or evicting someone, and every `/admin parking` change. Use a private channel: posts name who parked. Every change is also counted in Sentry as the metric `pixel.parking` (by event and spot, never by person), so you can see how often parking is used. Run `just register dev` / `just register prod` after deploying.
- `/admin parking assign user: spot: [for:] [evict:]` gives someone the spot they're parked in, for when someone parked in the wrong spot and the person booked there reported it. Their other booking (if any) ends and the spot's "reported taken" closure is lifted. Pixel never moves whoever was booked into the spot (they get a new one with `/parking taken`): while someone still holds it, the command refuses unless `evict:True` ends their booking. `for` defaults to until the spot closes. Everyone affected gets a DM, and the parking channel and the `pixel.parking` metric record it. Run `just register dev` / `just register prod` after deploying.
- **OpenR doors and the parking gate** (#154). Pixel can open the building's doors and the gate through OpenR, logged in as one OpenR account of its own: OpenR only sees that account, and Pixel decides who may open what ([ADR 0022](docs/adr/0022-openr-doors.md)). `/openr open door:` opens one of the doors in `OPENR_DOORS` for a member with the new `openr` capability, and `/park` now opens the gate (`OPENR_GATE_DOOR`), which is never one of those doors. Admins log Pixel in with `/admin openr login` and pass on the code OpenR emails with `/admin openr code`; Pixel then refreshes the session by itself, keeps it across restarts in `data/openr-session.json`, and tells Sentry when OpenR ends it so an admin can log in again. `/admin openr status` and `/admin status` show the session, and `/admin openr status` reads each door's live status (online, errors) and warns two weeks before the session's six months are up. `/admin openr logout` ends it. Each opening is one call with a 10-second limit: no retries and no queueing. `/admin doors off` now stops OpenR's doors and the gate along with Home Assistant's. Configure it with `OPENR_BUILDING_ID`, `OPENR_DOORS`, `OPENR_GATE_DOOR` (`openr_building_id`, `openr_doors`, `openr_gate_door` in Terraform) and the Key Vault secrets `openr-email` and `openr-password`; without them Pixel works as before. Run `just register dev` / `just register prod` after deploying.
- `just openr-doors dev|prod` lists the OpenR buildings and doors that env's OpenR account can see, with their IDs, marks the ones it can open, and suggests `OPENR_BUILDING_ID` and `OPENR_DOORS`. It logs in with the account in that env's file, asks for the code OpenR emails, and logs out again; it's read-only.

### Changed

- `/admin capabilities`' `capability` option suggests names as you type (with their descriptions) instead of a fixed picker. Discord counts every picker entry towards `/admin`'s 4000-character limit, once per subcommand, so each new capability made `/admin` bigger and parking would have pushed it over. Names are still checked: an unknown one is refused with "That capability doesn't exist." Run `just register dev` / `just register prod` after deploying.

### Fixed

- `just register`, `just command-access` and `just deploy` for `dev` or `prod` now read that environment's access lists and devices file where `just pull` puts them (`config/admins.<env>.yaml`, `config/<env>/members.yaml`, `config/home-assistant/<env>/`), instead of the local bot's `config/admins.yaml`. When one is missing they say to run `just pull <env>`. `just validate-config dev|prod` checks those files, and `just deploy dev` runs it before building, so a missing file no longer fails the deploy after the app has rolled.

## [0.22.0] - 2026-10-28

### Added

- **Discord role sync:** with `DISCORD_ROLE_SYNC=on`, Pixel reads the `member` and `friend` roles every minute and updates `members.yaml` to match. Someone given a role gets that level (new entries get their username as the note), and someone whose role is removed, or who leaves the server, becomes a guest. Admins are never changed. Every change goes through the access store and is audited as the bot. It pauses (reported once) if a configured role is broken or Discord won't list members, and holds back more than 5 removals at once. Turn on the **Server Members Intent** for the bot in the Developer Portal and run `/admin sync` before switching it on. See [ADR 0020](docs/adr/0020-two-way-role-sync.md).

## [0.21.0] - 2026-10-28

### Added

- Admins can give a capability to everyone at a membership level: `/admin capabilities grant-level level:member capability:ha-lights` (and `revoke-level`). A `friend` grant reaches members too. It's saved in a new optional `tiers:` section of `members.yaml`, audited like other access changes, and DMs nobody. A person holds their own grants plus their level's, so promoting or demoting someone changes them at once; being an admin still gives none. `/admin capabilities list` shows which levels a capability reaches and marks what a person gets from their level. See [ADR 0019](docs/adr/0019-level-capabilities.md).

### Changed

- `just push dev|prod` also sends a hand-edited `config/<env>/members.yaml` back to the env's file share. It shows the diff against the share, checks the file with `admins.yaml` the way Pixel does at startup, asks, and uploads only if Pixel hasn't changed the share's copy since it was read. Run `/admin reload` afterwards.
- `just push` and `just secrets-push` audit hand edits to `members.yaml` and `admins.yaml`: they list each access change before asking, then send it to that env's Sentry Logs as an `access.changed` record like Pixel's own, with your Azure account as the `user` (`azure:<you>`) and `source: just-push`. Notes alone aren't recorded. Without a `SENTRY_DSN` for the env it says so and pushes anyway. `devices.yaml` and `announcement-routes.yaml` stay read-only mirrors.
- `/admin level set` writes the person's Discord username (or display name) as the `note` on their `members.yaml` entry when it has none, so it's easier to see who is who in the file. A note someone already wrote is kept. The note is for people reading the file; Pixel still acts only on the ID.

## [0.20.0] - 2026-10-28

### Changed

- `/spacestate` is switched off for now because it isn't working. It isn't registered, so run `just register dev` / `just register prod` after deploying to remove it from Discord. Its code and config stay in place to turn back on.

### Added

- A **Deploy dev** workflow puts a branch or pull request on the Pixel Dev bot without a laptop: GitHub → Actions → Deploy dev → Run workflow with a PR number, branch or SHA, or `just deploy-remote dev 123`. It runs `just check` on that commit, publishes `:<sha>` and `:dev` to GHCR, rolls `pixel-dev`, registers dev slash commands and creates a Sentry release in environment `dev`. It only runs when someone starts it, refuses PRs from forks, and never touches prod. For it to register commands, a maintainer sets `github_register_principal_id` in `infra/envs/dev` to `pixel-github-dev`'s principal ID and applies (it can read the dev `discord-token` and nothing else). See [ADR 0018](docs/adr/0018-deploy-dev-workflow.md).
- Terraform can set the closing-time channel on Azure (`discord_closing_time_channel_id` in `infra/envs/dev` and `prod`). Before, it could only be set by hand on the Container App, and the next apply removed it.
- `/schedule edit` takes `duration` to change how long a scheduled poll stays open, so it's no longer stuck at what it was created with. Polls posted after the edit use it; one already posted isn't changed. It's refused on a message schedule. Needs `just register dev` / `just register prod`.

### Fixed

- An announcement channel Pixel couldn't use (the bot status and closing-time channels, and channels set with `/admin announcements`) now starts posting once it's fixed, without a restart or setting it again. Pixel tries it again shortly after Discord says a channel or role changed, and every 5 minutes, and logs `discord.announce_enabled` / `announcements.route_on` when it's back. Before, it stayed off until Pixel restarted. A retry that fails the same way isn't reported again.
- The reason a channel can't be used is clearer: "there's no channel with that ID" and "the bot can't see the channel" are now told apart, instead of "the channel doesn't exist or the bot can't see it". Pixel also checks its own roles with Discord instead of trusting a cached copy. The runbook has a new troubleshooting entry for this.

## [0.19.1] - 2026-10-24

### Changed

- The website's landing page opens with the logo's entrance from the launch video: in dark, the original logo's pixels fly in, sharpen into the original and light up with a burst of sparks, then a light runs round its orbits; in light, the printed pixel-art mark flies in the same way. It plays once when it comes into view, and stays still with reduced motion.

## [0.19.0] - 2026-10-23

### Added

- `/fishbot` brings a little QuakeNet nostalgia to Discord: classic call-and-response phrases with autocomplete, feeding and petting the fish, cookie theft, and a harmless trout slap using Discord's user picker. Available to everyone with the usual command rate limits and no pings. It only responds to slash commands; no chat-reading permissions or IRC-specific behaviour.

## [0.18.0] - 2026-10-19

### Added

- CHANGELOG conflicts resolve themselves when that is safe. When `main`'s `CHANGELOG.md` changes (and after each Release), a new workflow merges `main` into every open PR from this repo that edits it. If `CHANGELOG.md` is the only conflict, it keeps both sides' `[Unreleased]` entries, pushes the merge and comments on the PR. It never adds a section twice, puts entries into the new `[Unreleased]` after a release, and comments with the reason instead when both sides changed the same entry or the file isn't plain Keep a Changelog. Locally, `just changelog-merge` does the same in a stopped merge or rebase, and `just changelog-merge-driver` makes git do it by itself. For CI to run on those merges, a maintainer sets up a GitHub App (runbook: "Changelog conflicts").

### Changed

- CI jobs run only when the files they depend on have not already passed. Each workflow's first job hashes the job's inputs (a list in `.github/path-filters.yml`, plus the workflow running it) and looks for a marker that an earlier run with exactly those files succeeded. So pushing only a CHANGELOG entry, re-pushing the same code, or opening a docs-only PR no longer runs `just check`, the Docker build, the docs site build or Terraform validate again. Skipped jobs no longer start a runner. Test-only changes no longer build or publish an image. CD publishes when the image inputs differ from the last publish, so a CD run cancelled by a newer merge no longer leaves code without a GHCR image. Terraform plan jobs that aren't needed never start, so they never wait on an Environment. The changelog gate no longer runs `pnpm install`. `just ci-inputs <list>` shows what a list matches; the runbook's "CI and CD" says how to force a rerun.
- `just secrets-push` / `just push` are now the only writers of the app secrets in Key Vault (Discord token, `admins.yaml`, Home Assistant, Mastodon, space state, Sentry). Terraform's `write_secrets` writes only `tailscale-auth-key` and `ghcr-pull-token`, and the app-secret Terraform inputs (`discord_token`, `admins_yaml_file`, `sentry_dsn`, `spacestate_user` and the rest) are gone, so turning on a feature no longer makes an apply demand or collide with secrets the sync tool set. Push an app secret before the apply that turns its feature on. The next `just tf-plan dev|prod` drops the app secrets Terraform had written from state ("will no longer be managed by Terraform, but will not be destroyed"); nothing leaves Key Vault. Delete the app-secret lines from any `secrets.auto.tfvars`. See [ADR 0017](docs/adr/0017-one-writer-for-app-secrets.md).

### Fixed

- `/spacestate`: the Sentry context for a failed call now says why the network failed (`errorCause`, such as `ENOTFOUND`, `ECONNREFUSED` or `UNEXPECTED_REDIRECT`), and shows the address without its query. Sentry was replacing the old redacted address with `[Filtered]`.
- Home Assistant: a call cut off by a dropped connection now says it can't reach Home Assistant, instead of being logged as an unexpected failure and sent to Sentry as "Object captured as exception".
- Home Assistant: if Pixel can't reach Home Assistant at startup, it now says so within about 15 seconds (`home.connect_failed` in the logs, once to Sentry) and keeps trying in the background, waiting longer each time up to a minute. Before, it retried every second forever without a word, and the login and devices checks never ran. When it does connect, it logs `home.ready` and runs those checks.
- `/admin level set` and capability changes no longer write `members.yaml` when the file was hand-edited into a state that fails the startup cross-checks (an id in two entries, or an admin with no entry). Before, the file was saved but the in-memory view and the `access.changed` audit record were not, and the admin got a generic error. Now the change is refused with "The members file is invalid", and nothing is written.
- `/schedule`: a schedule deleted, paused or edited while another one due at the same time was posting no longer goes out as it was. Pixel reads each schedule again right before posting it.
- `/schedule`: a message or poll that `{{tokens}}` would push past Discord's length limits (2000 characters for a message, 300 for a question, 55 for an answer) is now refused when it's created or edited, instead of failing at every occurrence. One that still comes out too long when it's posted is cut to fit and logged as `schedule.clipped`.
- `/schedule edit`: changing `when`, `repeat` or `days` now counts from the edit. Before, a weekly post that last went out on Monday and was moved to Thursday at 19:20 could post straight away for that Thursday 19:00, while the reply said next week.
- `/schedule edit` refuses to turn a repeat into a one-off whose start has passed (add a new `when`), and `/schedule resume` refuses a one-off whose time passed while it was paused (it says to delete it). Both used to keep a schedule that could never post.
- `/schedule` `when` option: its description names the configured `PIXEL_TIMEZONE` instead of always saying Europe/Amsterdam. Re-register the commands (`just register`) for a zone other than Europe/Amsterdam to see it.
- Discord: when Discord refused a slow command's acknowledgement (its deferral), the failure is no longer also logged and sent to Sentry as an unhandled rejection with no user or command; it is handled once, by the adapter. A command whose "Checking…" placeholder couldn't be posted (`/status`, `/ha` and others) is no longer reported as a failed command: the handler still doesn't run, and the adapter logs it like any other refused acknowledgement.
- Discord: only "already acknowledged" (40060) is logged as `discord.duplicate_handler` (a second Pixel on the token). "Unknown interaction" (10062) means Pixel didn't acknowledge within Discord's 3 seconds, so it is now logged as `discord.slow_ack` with the command and who ran it, and reported to Sentry as a `SlowAcknowledgementError` naming the command.
- Sentry: traces no longer carry Discord interaction tokens. Every reply to a command goes to a Discord URL with the interaction token in its path, and the request's span (`url.full`, `url.path`) and `http` breadcrumb kept it, so anyone with access to the Sentry project could post as the bot for 15 minutes after each command. Spans now go through the same scrubbing as errors, breadcrumbs and logs, and the token in `/interactions/<id>/<token>` and `/webhooks/<id>/<token>` paths is shown as `[redacted]`. The scrubbing also no longer skips an object that appears twice in what is sent, and keeps an error's message and stack (scrubbed) instead of dropping them.
- The Release workflow runs `just check` on the `main` commit it is about to release, and only tags, publishes and deploys to prod if it passes. CI on `main` can be cancelled or red and never runs on the bump commit, so before this nothing tested what reached prod.
- Sentry errors from the Docker image now show the TypeScript source. The image ran Node with `--enable-source-maps`, which rewrote stack frames to `src/*.ts` before Sentry saw them, so the source maps uploaded for `/app/dist` never matched and issues had no source context. Node now runs without it and Sentry applies the uploaded maps. Stack traces in the container logs and log files now show the compiled `dist/*.js` lines.
- `/admin doors on|off`: the `home.kind_switched` log now names the admin like every other action (Discord ID, name and handle) and carries the command, so moderators can recognise who switched door control. Before, it had only the Discord ID. It is still logged once per switch.
- Bot status: a run that had no online post of its own (stopped within the first few seconds, or its online post failed) no longer edits the newest online post to "offline" when it shuts down. During a deploy that post is the new version's, so the channel said Pixel was offline while it was running. It now says offline in a new post and leaves other runs' posts alone, and a run that is shutting down no longer posts "online" afterwards.
- Mastodon: a response from the instance is now read only up to the 64 KiB limit. A larger body (declared or streamed without a length) is cancelled instead of buffered in full or left open.
- Commands with a form (`/schedule`, closing time): opening the form now takes a token from the per-person command rate limit (refused and logged as `command.rate_limited` like any command), and errors reported while the form is being prepared are tied to the person's Discord ID in Sentry, as they are while a command runs. Submitting the form still takes its own token.
- `/schedule`: `when` no longer guesses. Four digits after a date are read the same with or without a month name: a time (`14 nov 1900` is 19:00, `14 nov 2030` is 20:30, as `14-11 2030` already was), and a year only beside another time (`14 nov 2030 19:00`) or when no clock reads them (`14 nov 2099`). Months must be English names or their short forms (`sep`, `sept`, `september`), so words like `junk`, `decent` or `mars` are refused instead of read as June, December or March.
- CD on `main` no longer loses an image: runs queue instead of cancelling each other, and each one publishes when the image inputs differ from the last run that published, not just from the previous push. Before, a docs-only merge right after a code merge cancelled that merge's publish and then skipped its own, so the code merge never got a GHCR image or a Sentry release.
- The Discord DM sent when a capability is granted or revoked now really has mentions turned off. It was sent with `allowedMentions`, a field the Discord API ignores, instead of `allowed_mentions`.
- The Sentry heartbeat no longer runs when `PIXEL_ENV=local`. A laptop running `just dev` with a DSN used to check in to a shared `pixel-local` cron monitor, which opened an issue about ten minutes after anyone stopped it. Startup now logs `heartbeat.off` with the reason. `pixel-dev` and `pixel-prod` are unchanged.

### Changed

- Laptop tooling now shares one definition of each environment ([#116](https://github.com/pixelbar/pixel/issues/116)). `scripts/envs.ts` holds every Azure name (subscription, resource group, Container App, Key Vault, file share), the env file and the guards, and `just pull`/`push`, `secrets-pull`/`push`, `ha-devices`, `register`, `command-access`, `restart`, `deploy` and `tf-apply` all take them from there. New `just env dev|prod` shows where an environment lives. `just --list` is grouped (develop, environments, config, terraform, release, docs). `just deploy dev` replaces `just deploy-dev`, which still works for now; `just deploy prod` refuses because prod ships from the Release workflow. Discord tools load their env file in TypeScript rather than through a bash helper, still dropping anything `just` loaded from `.env`.

## [0.17.0] - 2026-10-15

### Added

- `/spacestate`: Sentry now shows the request and response of each call to the space state API. A failed call carries them as a `spacestate_api` context on the error, and every call (successful ones too) puts them on the command's trace: the address, the state sent, the HTTP status, the content type and length, a short capped copy of the body, the outcome and how long it took. The user and token are shown as `[redacted]` and request headers are never sent. Nothing changes without a Sentry DSN.

## [0.16.0] - 2026-10-15

### Added

- `/spacestate`: optional `SPACESTATE_ADDITIONAL_HEADERS` (a JSON object of header names to values, sent with the state call), for headers the API needs on that call. It is a secret so the values stay out of the public repository: Key Vault `spacestate-additional-headers` on Azure, switched on by the new `spacestate_additional_headers_enabled` Terraform variable. Unset, nothing changes.

- `just pull dev|prod` and `just push dev|prod`: everything needed to work on an environment from any laptop. Each stack's `terraform.tfvars` is now shared as the Key Vault secret `terraform-tfvars` (a new `tooling` group in the secrets manifest that Terraform and the Container App never see). `just pull` also mirrors the share's `members.yaml`, `devices.yaml` and `announcement-routes.yaml` read-only. `just push` sends back the tfvars and app secrets, and refuses a tfvars that holds a secret, sets an undeclared variable or is for the other environment: secret Terraform inputs go in gitignored `secrets.auto.tfvars`. See the runbook's "Pull and push an environment". The first maintainer with a working tfvars runs `just push <env>` once to share it.

### Fixed

- `just push` no longer prints a `terraform.tfvars` that holds secrets: it checks the file before showing its diff, and the diff (in `just pull` too) hides the value of every sensitive Terraform variable, commented-out ones included. Before, a tfvars with a token in it was shown in full and only then refused (nothing was pushed). If you saw that output, clear your terminal's scrollback and consider rotating what it showed.

## [0.15.0] - 2026-10-15

### Added

- `just secrets-pull dev|prod` and `just secrets-push dev|prod`: sync an environment's app secrets (the `app` group in `infra/secrets.manifest.yaml`) between its Key Vault and `.env.<env>` / `config/admins.<env>.yaml`. A push reads the live vault, shows what would change by name and length (never a value; `admins.yaml` as a diff, checked against that env's `members.yaml`), pushes on a yes only if the vault hasn't changed meanwhile, reads it back, and offers to restart. `just restart dev|prod` restarts the Container App so it reads its secrets again. Needs Key Vault Secrets Officer. See the runbook's "Sync secrets with Key Vault" and [ADR 0016](docs/adr/0016-secrets-sync.md).
- `/spacestate set state:open|close`: members with the new `spacestate` capability can set the space open or closed from Discord. Pixel POSTs to the space's state API (`SPACESTATE_API_URL`, with the user and token from `SPACESTATE_USER` and `SPACESTATE_TOKEN`, which are Key Vault secrets `spacestate-user` and `spacestate-token` on Azure) and tells the person nothing changed if the API doesn't answer `SUCCESS`. The three settings go together or not at all; without them the command says it isn't set up. Grant the capability with `/admin capabilities grant`, and run `just register dev` / `just register prod` after deploying to add the command. Terraform gets a `spacestate_api_url` variable and the two write-only secrets.
- Website: each command on the commands page has a Copy button for its name. Public and private replies, and the capabilities a command needs, now look different from each other, and a tooltip explains each one when you hover over, tap or tab to it. Home Assistant and Scheduled posts sit under Members.
- Website: every command, admin ones included, is now a card of its own in the commands page's outline, with a link you can share (such as `/commands#ha-set`). Links opened straight to a heading no longer land under the top bar.
- Privacy notice ([`docs/privacy.md`](docs/privacy.md)) linked from `/help`, with log and Sentry retention and the access/deletion process in the runbook ([#7](https://github.com/pixelbar/pixel/issues/7)).
- Website: the privacy notice is on the docs site, linked from the guide, the sidebar and the maintainers overview.

### Changed

- Secrets: `infra/secrets.manifest.yaml` is now the one list of the secrets Pixel keeps in Azure Key Vault (names, environment variables, what turns each on; never values). Terraform derives its Key Vault secrets and the Container App's secret environment variables from it, with the same result as before, and a test fails if `config.ts`, `.env.example`, the Terraform variables or the docs disagree with it. `just validate-secrets` checks the file and lists the secrets. This is groundwork for a Key Vault sync tool ([ADR 0015](docs/adr/0015-secrets-manifest.md)). Nothing to apply or redeploy.
- Website: the `/feedback` card now says that your message and username may be made public, so you shouldn't include anything private.
- `/feedback` now says, in its description and its reply, that your message and username may be made public, and the reply links the privacy notice. `/help` links the privacy notice on the website (`https://pixelbar.nl/pixel/privacy`) instead of GitHub. Run `just register dev` / `just register prod` after deploying so Discord shows the new `/feedback` description.

## [0.14.0] - 2026-10-14

### Fixed

- During a deploy, the old version going offline no longer overwrites the new version's "Pixel is online" post. Each run now only updates its own post.
### Added

- The Release workflow registers prod slash commands after it rolls `pixel-prod` (a second Environment `prod` approval), so `just register prod` is no longer a manual step after a release. It takes the app, guild and token reference from the running `pixel-prod`. **One-time setup:** a maintainer sets `github_register_principal_id` in `infra/envs/prod` (from `az identity show -g pixel-bootstrap -n pixel-github-prod --query principalId -o tsv`) and applies prod, which lets `pixel-github-prod` read the `discord-token` secret and nothing else ([ADR 0014](docs/adr/0014-release-registers-commands.md)). Until then the job fails with that instruction and `just register prod` still works.

## [0.13.0] - 2026-10-14

### Added

- A third open/closed announcement style, **single**: the channel only ever holds the current status. Each open or close posts the new status (closed shows when, and how long it was open) and then deletes the previous post. A stale status post is corrected at startup.
- `/admin announcements set|remove|list`: admins choose which channels get open/closed announcements and in which style (live, timeline or single), while Pixel runs. Any number of channels, one style each, e.g. a timeline in #announcements and a live post in #general. Saved in `data/announcement-routes.yaml` on the persist volume. Run `just register dev` / `just register prod` after deploying to add the command.

### Removed

- `DISCORD_ANNOUNCE_LIVE_CHANNEL_ID` and `DISCORD_ANNOUNCE_TIMELINE_CHANNEL_ID` (and their Terraform variables): open/closed announcements are only set with `/admin announcements` now. **After deploying, set them again**: `/admin announcements set style:live channel:<the live channel>` and `style:timeline` for the timeline channel, or announcements stop. Leftover values in an env file are ignored, and `data/announcements.state` is no longer used (safe to delete); a live channel finds its open post again from its recent messages.

### Fixed

- The Terraform workflow's prod plan no longer fails with 403 on PRs that change Terraform files: it plans with `-refresh=false`, because GitHub is deliberately not allowed to read prod's Key Vault secrets (ADR 0012). Run `just tf-plan prod` locally for the real plan before applying.

## [0.12.0] - 2026-10-14

### Added

- `/admin capabilities grant-all user:` gives someone every capability in one audited change, admins included. Individual capabilities can still be revoked.
- Architecture Decision Records [0001](docs/adr/0001-ports-and-adapters.md)–[0005](docs/adr/0005-sentry-and-pino.md) (accepted): TypeScript ports-and-adapters, YAML access lists, no database, Azure Container Apps, and Sentry plus pino. 0006 and 0007 stay unused.
- `just ha-devices dev|prod`: add or remove Home Assistant devices from a searchable list where what's listed starts ticked (`/` to search, `s` to show what's ticked, esc to go back), and push to that env's `devices.yaml` on Azure. It pulls the remote file (the truth) into a local mirror under `config/home-assistant/<env>/`, stops if the mirror has edits the remote doesn't, validates, shows the diff and pushes only on a yes and only if the remote hasn't changed meanwhile. Doors start with no actions, and dev offers none. Then `/admin reload`.

### Changed

- `just register and `just command-access` take `dev` or `prod` so they cannot mix Pixel Dev and production Discord tokens. Use `just register prod` with `.env.prod` (`PIXEL_ENV=prod`); `just deploy-dev` calls `just register dev`.
- CI/CD runs each expensive job only when its inputs change ([`dorny/paths-filter`](https://github.com/dorny/paths-filter) + [`.github/path-filters.yml`](.github/path-filters.yml)): `just check` for app/scripts/config paths, Docker/GHCR when the image would change (including test-only `src/` edits), and the docs workflow for `docs/` (Biome + site build). Docs, changelog and infra-only changes no longer run app CI or publish an image.
- Merges to `main` no longer roll `pixel-prod` or publish the docs site. A maintainer runs the **Release** workflow on `main` to cut the version from Unreleased, tag `vX.Y.Z`, create a GitHub Release, publish that image, roll `pixel-prod` after Environment `prod` approval, and publish the VitePress site to GitHub Pages.

### Removed

- `inventory.yaml` and everything behind it: Pixel no longer writes a list of what Home Assistant has, so the hourly sync, the `PIXEL_HOME_SYNC_MINUTES` setting, and the "N known, synced X ago" line in `/admin status` and the inventory line in `/admin reload` are gone. `just ha-devices` reads Home Assistant live when you add devices. Remove `PIXEL_HOME_SYNC_MINUTES` from your env if you set it (it is ignored), and delete any leftover `home-assistant/inventory.yaml` from the dev and prod file shares (harmless either way).

### Fixed

- Terraform plan jobs skip Azure login unless `infra/` Terraform files change, so README or `justfile` edits do not refresh Key Vault secrets. GitHub’s identity is not Secrets User (ADR 0012); that refresh is a 403.

## [0.11.0] - 2026-10-13

### Added

- Pixel's status in the Discord member list now shows whether Pixelbar is open ("Watching Pixelbar is Open", green; "Watching Pixelbar is Closed", yellow). It follows the same confirmed changes as the announcements (PIXEL-N).

### Fixed

- Pixel's member-list presence is set again after Discord starts a new gateway session, so it is not blank until the next open or close.

## [0.10.3] - 2026-10-13

### Fixed

- `/ha list` now pluralises its groups when there is more than one device ("Lights · 2", "Switches · 2", not "Light · 2" or "Switchs") (PIXEL-4).

## [0.10.2] - 2026-10-13

### Changed

- `/feedback` now shows people the message as it was sent, in its private reply (PIXEL-M).

## [0.10.1] - 2026-10-12

### Changed

- `/info` with no topic now lists the topics in a private reply, so the menu no longer clutters the channel. Answers to a topic stay public (PIXEL-K).

## [0.10.0] - 2026-10-12

### Added

- Production Azure environment (`infra/envs/prod`, #12): own Key Vault, Files share and Container App (`pixel-prod`). Merges to `main` still publish GHCR; after GitHub Environment `prod` approval they roll `pixel-prod` to that same image digest (no rebuild). `just deploy-dev` is unchanged. Coding agents cannot `just tf-apply prod` unless `PIXEL_APPLY_PROD=1`.

### Fixed

- `terraform.yml` plan-prod fails closed unless GitHub Environment `prod` has `ARM_CLIENT_ID` and `ARM_TENANT_ID` (OIDC variables, same table as bootstrap). Those were missing, so the first #12 PR check never reached `terraform plan`.

## [0.9.0] - 2026-10-12

### Added

- A website in `docs/`, built with VitePress and themed with the Pixel design system: a landing page, a guide, every command with its tier and reply, and the maintainer docs and ADRs under `/maintainers/`. `just docs-install`, `just docs-dev` and `just docs-build` run it. It has its own `package.json` and lockfile, so the bot's dependencies and image don't change. A [Docs site](.github/workflows/docs.yml) workflow builds it on pull requests that touch `docs/` and publishes it to GitHub Pages from `main`.

## [0.8.0] - 2026-10-11

### Added

- Home Assistant operator docs: setup on a test instance, threat model, [ADR 0011](docs/adr/0011-home-assistant.md), and a runbook step for a door action that looks wrong.

## [0.7.1] - 2026-10-11

### Fixed

- Terraform apply no longer replaces the **dev** Container App image that `just deploy-dev` pinned (`lifecycle.ignore_changes` on `azurerm_container_app.this` only). Prod (#12) still lets apply set `container_image`.

## [0.7.0] - 2026-10-11

### Added

- Mastodon publisher: when `MASTODON_INSTANCE` and `MASTODON_ACCESS_TOKEN` are set, space open/closed announcements are tooted on the configured account (visibility defaults to `unlisted`). Other kinds stay off unless `MASTODON_ANNOUNCE_KINDS` lists them. Unset means off; a Mastodon outage is reported and does not affect Discord.

## [0.6.0] - 2026-10-11

### Added

- Date tokens in user-set posts accept a whole-day offset (`{{date+2}}`, `{{day+2}}`) from the scheduled occurrence, so a Monday post can talk about Wednesday.

## [0.5.0] - 2026-10-11

### Added

- `/schedule edit` lets the Discord user who scheduled a post or poll change it before it goes out (content, and optionally `when` / repeat / name). Autocomplete and the list show only their still-upcoming items. Already-posted or other people's schedules get a generic refusal.
- `/schedule preview` and the private reply after `/schedule message`, `/schedule poll` and `/schedule edit` fill `{{date}}` and the rest of the date family as of the next occurrence (the same clock as the post), including a poll's question and answers. The stored body is unchanged.

## [0.4.0] - 2026-10-11

### Added

- User-set posts (`/schedule` messages and polls, the closing-time file) fill `{{date}}`, `{{day}}`, `{{month}}`, `{{year}}` and `{{dateWithTime}}` when they are posted, in `PIXEL_TIMEZONE` (Europe/Amsterdam). Unknown tokens are left as written.

## [0.3.0] - 2026-10-10

### Added

- `/closing-time` posts a configurable closing reminder (members). The same message is posted automatically after a confirmed space-closed announcement. Off when no channel is set. Admins set the text with `/admin closing-time set` (a modal that prefills the saved message); it is written to `data/closing-time.md` on the persist share.

### Fixed

- Discord “already acknowledged” / “unknown interaction” replies are treated as a second instance on the same token, not as a crash.

## [0.2.0] - 2026-10-10

### Added

- Keep a Changelog, automatic `package.json` version bumps from Unreleased notes, and a CI gate that requires a changelog entry unless the pull request is labeled `skip-changelog`.
- Discord DM when a capability is granted or revoked.

### Changed

- Doors only lock and unlock. `/ha open` always unlocks; Pixel never unlatches (`lock.open`).

## [0.1.0] - 2026-10-09

Phase 1 as shipped on `main` through 2026-10-09. Item dates are merge or commit dates from git.

### Added

- Phase 1 core, access lists and Discord adapter: `/help`, `/ping`, `/whoami`, `/admin` (2026-10-03, #1).
- `/status` from SpaceAPI and open/closed announcements (2026-10-03, #20, #21).
- `/events` from the guild's scheduled events (2026-10-03, #22).
- `/info` answers from reviewed markdown topics (2026-10-03, #23).
- Admin member and capability commands, plus Discord role mirroring (2026-10-03 to 2026-10-04, #30, #32, #33, #34, #35).
- Autocomplete for command options (2026-10-04, #44).
- `/feedback` to the maintainers via Sentry (2026-10-04, #46).
- Home Assistant: device allow-list, `/ha list` / `status` / `set` / `open`, capabilities, and an admin door switch (2026-10-04 to 2026-10-08, #45, #49, #50, #51, #52, #53, #54, #57, #64).
- `/schedule` for channel messages and polls (2026-10-07, #62).
- Online/offline posts for Pixel itself, and a Sentry cron check-in (2026-10-07, #58, #59).

### Changed

- Structured logs to the console, a rotating file and Sentry Logs (2026-10-04, #55).
- Operations runbook for volunteers (2026-10-05, #56).
- Azure Terraform bootstrap, Container Apps `dev` stack, and GHCR CD that keeps `main` off prod (2026-10-08, #65, #66, #67, #68).
- Sentry traces, profiles, sessions and runtime metrics (2026-10-08, #69).
- Infra overview with Azure and GitHub diagrams (2026-10-09, #75).

[Unreleased]: https://github.com/pixelbar/pixel/compare/v0.31.0...HEAD
[0.31.0]: https://github.com/pixelbar/pixel/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/pixelbar/pixel/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/pixelbar/pixel/compare/v0.28.1...v0.29.0
[0.28.1]: https://github.com/pixelbar/pixel/compare/v0.28.0...v0.28.1
[0.28.0]: https://github.com/pixelbar/pixel/compare/v0.27.1...v0.28.0
[0.27.1]: https://github.com/pixelbar/pixel/compare/v0.27.0...v0.27.1
[0.27.0]: https://github.com/pixelbar/pixel/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/pixelbar/pixel/compare/v0.25.2...v0.26.0
[0.25.2]: https://github.com/pixelbar/pixel/compare/v0.25.1...v0.25.2
[0.25.1]: https://github.com/pixelbar/pixel/compare/v0.25.0...v0.25.1
[0.25.0]: https://github.com/pixelbar/pixel/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/pixelbar/pixel/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/pixelbar/pixel/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/pixelbar/pixel/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/pixelbar/pixel/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/pixelbar/pixel/compare/v0.19.1...v0.20.0
[0.19.1]: https://github.com/pixelbar/pixel/compare/v0.19.0...v0.19.1
[0.19.0]: https://github.com/pixelbar/pixel/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/pixelbar/pixel/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/pixelbar/pixel/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/pixelbar/pixel/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/pixelbar/pixel/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/pixelbar/pixel/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/pixelbar/pixel/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/pixelbar/pixel/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/pixelbar/pixel/compare/v0.10.3...v0.11.0
[0.10.3]: https://github.com/pixelbar/pixel/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/pixelbar/pixel/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/pixelbar/pixel/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/pixelbar/pixel/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/pixelbar/pixel/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/pixelbar/pixel/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/pixelbar/pixel/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/pixelbar/pixel/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/pixelbar/pixel/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/pixelbar/pixel/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/pixelbar/pixel/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/pixelbar/pixel/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/pixelbar/pixel/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/pixelbar/pixel/releases/tag/v0.1.0
