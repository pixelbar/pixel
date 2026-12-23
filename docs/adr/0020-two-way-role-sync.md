# 0020. Discord roles are synced back into members.yaml

* Status: accepted
* Date: 2026-10-28

## Context

Pixel mirrored levels to Discord roles one way only: an admin set someone's level with `/admin level set`, and Pixel gave them the role. Moderators at Pixelbar also hand out the `member` and `friend` roles directly in Discord, and those people never reached `members.yaml`, so Pixel treated paying members as guests until an admin repeated the change in Pixel. The earlier decision (`identity-and-access.md`, "Later phases") rejected roles as a tier source to keep a compromised Discord or a careless moderator from granting access.

## Decision

- **A role sync reads the mapped roles every minute and writes `members.yaml` to match** (`core/role-sync.ts`). Someone holding the `member` or `friend` role gets that level (the higher one if they hold both), and someone at a mapped level who no longer holds its role, or has left the server, becomes `guest`. New people get an entry with their username as the note.
- **It is off unless `DISCORD_ROLE_SYNC=on`.** It needs the privileged **Server Members Intent** turned on in the Discord Developer Portal, because listing a server's members is gated by it. Pixel lists members over REST and does not request the intent on the gateway, so if it's off Pixel still connects and the sync pauses with a clear reason.
- **Roles are still never read when a command runs.** The dispatcher decides from the members file only; the sync is one more writer of that file, through the `AccessStore`, so every change is validated, written atomically and audited (`access.changed`, by the bot's own ID, reason "Has the member role" or "Discord role removed").
- **Safeguards:**
  - admins are never changed (they come from `admins.yaml`);
  - nothing runs unless every configured tier's role is working (exists, unambiguous, below the bot), so a renamed or deleted role can't make everyone look like they lost it;
  - a level whose role isn't mapped is left alone;
  - a push in progress, a push in the last two minutes or a failed push on any linked account protects the whole record. The store also checks the planned level and IDs against the file just before importing;
  - **an admin's pending change survives restarts** (#262). With two-way sync on, changing a level that adds or removes a mapped role saves `pendingRoles` in the same atomic write as the level. It holds a fresh revision and the affected mapped tiers. Imports, capability edits and unchanged levels never start a hold. Switching sync off preserves existing holds;
  - only a complete outbound push for **every** Discord ID in that entry can clear the hold. Each account must already match or accept all changes, with no configured tier off. Pixel checks the revision, level, IDs and required mappings again before saving confirmation. Missing data, a partial failure or a failed save leaves the hold in place. A matching inbound snapshot alone cannot confirm a push;
  - more than 5 removals in one run are all held back and reported to Sentry once, as that looks like a mistake;
  - a persistent problem, or an outage reading the roles, is reported once, not every minute.
- **Pushing still happens** on **Change level…**, **Sync their Discord roles** and **Sync everyone** in `/admin`. After confirmation and the usual grace period, Discord's role wins again.

This **supersedes** the one-way rule in AGENTS.md rule 13 and "Discord role mirroring" in `identity-and-access.md`.

## Consequences

- Anyone who can hand out the mapped roles in Discord can now give someone Pixel access, including capabilities granted to a whole level (for example `ha-doors` if it were given to members). Keep the roles' "Manage Roles" rights to trusted moderators, and think twice before granting sensitive capabilities to a level.
- Taking a role away (or someone leaving the server) makes them a guest within a minute. Their entry, note and own capabilities stay, inactive.
- Before enabling sync or upgrading from a version that only remembered failures in memory, reconcile existing differences as described in the [runbook](../runbook.md#role-sync-recovery). Old files have no pending changes to restore.
- One extra REST request per 1000 server members every minute.
