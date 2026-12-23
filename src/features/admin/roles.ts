import { type PlatformActor, splitRef, TIER_LABELS } from "../../core/access.ts";
import type { ResolvedUser, SubcommandDefinition } from "../../core/command.ts";
import { UserFacingError } from "../../core/errors.ts";
import { escapeMarkdown, inlineCode } from "../../core/format.ts";
import type { AccessStore, AccessView, MemberRecord } from "../../core/ports/access-store.ts";
import type {
	Inspection,
	MirrorResult,
	RoleMirror,
	TierMirrorState,
	TierOff,
	WantedLevel,
} from "../../core/role-mirror.ts";

/**
 * Role mirroring in the admin commands: `/admin` → Discord roles → **Sync everyone**, plus the wording shared
 * with `level set`, `level get` and `status`. Discord moderators name roles, so
 * every role name is shown as a code span and never as formatting.
 */

export type RoleCommandDeps = Pick<RoleMirror, "apply" | "states">;

const PENDING =
	"Role imports are paused for this person. Check the role mapping and sync their Discord roles again.";

type Push = { results: MirrorResult[]; warning?: string };

/** Reconcile a pending decision in one pass. Never combine successes from different attempts. */
export async function pushRoles(
	access: Pick<AccessStore, "view" | "apply">,
	roles: Pick<RoleMirror, "apply">,
	id: string,
	by: PlatformActor,
	changed?: MemberRecord,
): Promise<Push> {
	const record = access.view.records.get(id);
	if (
		changed &&
		(changed.tier !== record?.tier ||
			changed.pendingRoles?.revision !== record.pendingRoles?.revision)
	) {
		return {
			results: [],
			warning: "The level changed again. Refresh before syncing Discord roles.",
		};
	}
	const wanted = record?.tier ?? "guest";
	const reason = mirrorReason(changed ? "Set to" : "Synced to", wanted, by);
	if (!record?.pendingRoles) return { results: [await roles.apply(id, wanted, reason)] };

	const results = await Promise.all(
		record.ids.map((ref) => roles.apply(splitRef(ref).userId, wanted, reason)),
	);
	for (const result of results) {
		if (result.kind === "failed") return { results, warning: `${result.reason}. ${PENDING}` };
		if (result.kind === "unconfigured" || result.off.length) return { results, warning: PENDING };
	}
	try {
		const { ids, tier, pendingRoles } = record;
		await access.apply({ kind: "confirm-roles", id, expected: { ids, tier, pendingRoles } }, by);
	} catch (error) {
		if (!(error instanceof UserFacingError)) throw error;
		return { results, warning: `Couldn't save Discord's confirmation. ${PENDING}` };
	}
	return { results };
}

export function pushLine(push: Push, context: "change" | "sync"): string | undefined {
	if (push.warning) return push.warning;
	if (push.results.length > 1) return "Discord roles confirmed for all linked accounts.";
	const [result] = push.results;
	return result && mirrorLine(result, context);
}

export function pendingWarning(view: AccessView): string {
	const count = [...new Set(view.records.values())].filter((record) => record.pendingRoles).length;
	return count
		? `\nWaiting for Discord to confirm ${count} level ${count === 1 ? "change" : "changes"}. Role imports are paused for those accounts. Check the roles, then run **Sync everyone**.`
		: "";
}

/** What Pixel's own data says someone should hold. Unlisted people are guests. */
export function wantedFor(view: Pick<AccessView, "records">, userId: string): WantedLevel {
	return view.records.get(userId)?.tier ?? "guest";
}

/** The audit-log reason Discord shows next to a role change. */
export function mirrorReason(
	verb: "Set to" | "Synced to",
	wanted: WantedLevel,
	by: { displayName: string; userId: string },
): string {
	return `${verb} ${wanted} by ${by.displayName} (${by.userId}) via Pixel`;
}

function offNote(off: readonly TierOff[]): string {
	return off.length === 0
		? ""
		: ` Not mirrored: ${off.map((tier) => `${tier.tier} (${tier.reason})`).join("; ")}.`;
}

const codes = (names: readonly string[]) => names.map((name) => inlineCode(name)).join(", ");

/**
 * One line about what happened to someone's Discord roles, or undefined when
 * nothing is mapped (so replies stay as they were).
 */
export function mirrorLine(result: MirrorResult, context: "change" | "sync"): string | undefined {
	switch (result.kind) {
		case "unconfigured":
			return undefined;
		case "in-sync":
			return `Discord roles already match.${offNote(result.off)}`;
		case "updated": {
			const parts = [
				...(result.added.length > 0 ? [`added ${codes(result.added)}`] : []),
				...(result.removed.length > 0 ? [`removed ${codes(result.removed)}`] : []),
			];
			return `Discord roles: ${parts.join(", ")}.${offNote(result.off)}`;
		}
		case "failed":
			return context === "change"
				? `Pixel is updated, but the Discord roles weren't changed: ${result.reason}. Run /admin → Discord roles → **Sync everyone** once that's fixed.`
				: `The Discord roles weren't changed: ${result.reason}.`;
	}
}

/** The "Discord roles" field of `/admin` → People → **Look someone up…**, or undefined when nothing is mapped. */
export function inspectionField(
	inspection: Inspection,
	wanted: WantedLevel,
): { name: string; value: string } | undefined {
	const field = (value: string) => ({ name: "Discord roles", value });
	switch (inspection.kind) {
		case "unconfigured":
			return undefined;
		case "not-in-server":
			return field("They aren't in the Discord server.");
		case "failed":
			return field(`Couldn't check: ${inspection.reason}.`);
		case "ok": {
			const held = inspection.holdings
				.map((h) => `${inlineCode(h.role)} ${h.has ? "yes" : "no"}`)
				.join(" · ");
			const matches = inspection.holdings.every((h) => h.has === (h.tier === wanted));
			return field(
				`${held}\n${matches ? "Matches their Pixel level." : "⚠ Doesn't match their Pixel level. Run /admin → Discord roles → **Sync everyone**."}`,
			);
		}
	}
}

/** The "Discord roles" lines of `/admin`. */
export function describeStates(states: readonly TierMirrorState[]): string {
	if (states.every((state) => state.status === "unconfigured")) return "Not configured";
	return states
		.map((state) => {
			if (state.status === "unconfigured") return `${state.tier}: not mirrored`;
			if (state.status === "on") return `${state.tier}: on (${inlineCode(state.role)})`;
			return `${state.tier}: off, ${state.reason}`;
		})
		.join("\n");
}

function describe(user: ResolvedUser): string {
	return `${escapeMarkdown(user.displayName)} (${user.id})`;
}

export function createRoleSubcommands(
	access: Pick<AccessStore, "view" | "apply">,
	roles: RoleCommandDeps,
): SubcommandDefinition[] {
	return [
		{
			name: "sync",
			description: "Set Discord roles to match Pixel's lists, for one person or everyone listed",
			access: { minTier: "admin" },
			private: true,
			placeholder: { text: "Syncing Discord roles…", private: true },
			options: [
				{
					name: "user",
					description: "Just this person. Leave out to sync everyone in Pixel's lists",
					type: "user",
				},
			],
			handler: async ({ users, principal, logger }) => {
				const states = await roles.states();
				if (states.every((state) => state.status === "unconfigured")) {
					return {
						text:
							"Role mirroring isn't configured, so there is nothing to sync." +
							pendingWarning(access.view),
					};
				}
				const view = access.view;
				const syncOne = (userId: string) => pushRoles(access, roles, userId, principal);

				const target = users.user;
				if (target) {
					logger.info({ event: "admin.sync", target: `discord:${target.id}` }, "synced one person");
					const result = await syncOne(target.id);
					return {
						embeds: [
							{
								title: result.warning ? "Discord roles pending" : "Discord roles synced",
								accent:
									result.warning || result.results[0]?.kind === "failed" ? "negative" : "positive",
								fields: [
									{ name: "Person", value: describe(target) },
									{
										name: "Pixel level",
										value: TIER_LABELS[view.discord.get(target.id) ?? "guest"],
										inline: true,
									},
									{ name: "Result", value: pushLine(result, "sync") ?? "Nothing to do." },
								],
							},
						],
					};
				}

				// Everyone in Pixel's lists. People who hold a role but aren't listed can't be
				// found without a privileged Discord intent, so they're left alone.
				const ids = new Set(view.records.keys());
				const people = ids.size;
				let updated = 0;
				let inSync = 0;
				const failures = new Map<string, number>();
				let off: TierOff[] = [];
				for (const id of ids) {
					// Re-read each person just before pushing. An admin may have changed
					// their level while we were syncing someone else.
					const record = access.view.records.get(id);
					if (!record) continue;
					if (record.pendingRoles) {
						for (const ref of record.ids) ids.delete(splitRef(ref).userId);
					}
					const push = await syncOne(id);
					for (const result of push.results) {
						if (result.kind === "failed") {
							failures.set(result.reason, (failures.get(result.reason) ?? 0) + 1);
						} else if (result.kind === "unconfigured" || (push.warning && result.off.length)) {
							const reason = "Discord couldn't confirm all mapped roles";
							failures.set(reason, (failures.get(reason) ?? 0) + 1);
						} else if (result.kind === "updated") updated++;
						else if (result.kind === "in-sync") inSync++;
						if ("off" in result && result.off.length) off = result.off;
					}
				}
				const failed = [...failures.values()].reduce((sum, count) => sum + count, 0);
				const pending = pendingWarning(access.view);
				logger.info({ event: "admin.sync", people, updated, inSync, failed }, "synced everyone");
				return {
					embeds: [
						{
							title: "Discord roles synced",
							accent: failed > 0 || pending ? "warning" : "positive",
							description: `${people} ${people === 1 ? "person" : "people"} in Pixel's lists. People who hold a role but aren't listed aren't touched.${offNote(off)}${pending}`,
							fields: [
								{ name: "Updated", value: String(updated), inline: true },
								{ name: "Already matched", value: String(inSync), inline: true },
								{ name: "Failed", value: String(failed), inline: true },
								...(failed > 0
									? [
											{
												name: "Why",
												value: [...failures]
													.map(([reason, count]) => `${count} × ${reason}`)
													.join("\n"),
											},
										]
									: []),
							],
						},
					],
				};
			},
		},
	];
}
