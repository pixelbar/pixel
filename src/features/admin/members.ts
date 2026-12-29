import { TIER_LABELS, type Tier } from "../../core/access.ts";
import {
	accountGrants,
	type CapabilityRegistry,
	eligible,
	heldCapabilities,
} from "../../core/capabilities.ts";
import type { ResolvedUser, SubcommandDefinition, SubgroupDefinition } from "../../core/command.ts";
import { UserFacingError } from "../../core/errors.ts";
import { escapeMarkdown, inlineCode } from "../../core/format.ts";
import {
	type AccessStore,
	MAX_REASON_LENGTH,
	type MemberTier,
} from "../../core/ports/access-store.ts";
import type { RoleMirror } from "../../core/role-mirror.ts";
import { inspectionField, pushLine, pushRoles, wantedFor } from "./roles.ts";

/**
 * `/admin` → People → **Change level…** and `/admin` → People → **Look someone up…**: who is a member or friend. Both act
 * on the person's immutable ID. Names, handles and notes are shown for people
 * to read only, and everything written by someone else is escaped or shown as a
 * code span so it can't render as formatting, links or mentions.
 */

export type MemberCommandDeps = Pick<AccessStore, "view" | "apply">;

const LEVELS: readonly MemberTier[] = ["member", "friend", "guest"];

export function createLevelSubgroup(
	access: MemberCommandDeps,
	capabilities: Pick<CapabilityRegistry, "get">,
	roles: Pick<RoleMirror, "apply" | "inspect">,
): SubgroupDefinition {
	const subcommands: SubcommandDefinition[] = [
		{
			name: "set",
			description: "Make someone a member or friend, or set them back to guest",
			access: { minTier: "admin" },
			private: true,
			options: [
				{ name: "user", description: "The person", type: "user", required: true },
				{
					name: "level",
					description: "Their new level (guest keeps their record and community access)",
					type: "string",
					required: true,
					choices: LEVELS,
				},
				{
					name: "reason",
					description: `Why, for the audit log (max ${MAX_REASON_LENGTH} characters)`,
					type: "string",
				},
			],
			handler: async ({ args, users, principal }) => {
				const target = pickedUser(users, "user");
				const level = args.level as MemberTier; // validated against the choices
				const reason = typeof args.reason === "string" ? args.reason.trim() : "";
				if ([...reason].length > MAX_REASON_LENGTH) {
					throw new UserFacingError(`A reason can be at most ${MAX_REASON_LENGTH} characters.`);
				}

				const view = access.view;
				if (view.discord.get(target.id) === "admin") {
					throw new UserFacingError(
						`${describe(target)} is a Pixel admin. Admins are managed in admins.yaml only.`,
					);
				}
				const current = view.records.get(target.id)?.tier ?? "guest";
				// The username goes in the note so people reading the file can tell who is who. It's
				// only for humans: Pixel acts on the ID. The store writes it only when the entry has
				// no note in the file as it reads it, so a note someone wrote is kept.
				const defaultNote = target.handle ?? target.displayName;

				// Pixel's data is updated first. Discord's roles then follow, even when nothing
				// changed in Pixel, so a person who's out of step gets put right.
				const changed = current !== level;
				const result = changed
					? await access.apply(
							{
								kind: "set-tier",
								id: target.id,
								tier: level,
								...(defaultNote ? { defaultNote } : {}),
								...(reason ? { reason } : {}),
							},
							principal,
						)
					: undefined;
				const mirror = await pushRoles(access, roles, target.id, principal, result?.after);
				const roleLine = pushLine(mirror, "change");

				if (!result) {
					const already = `${describe(target)} is already set to ${TIER_LABELS[level]}.`;
					return {
						text: roleLine
							? `${already} Nothing changed in Pixel.\n${roleLine}`
							: `${already} Nothing changed.`,
					};
				}
				const { before, after } = result;
				const stillHasCapabilities = level === "guest" && after.capabilities.length > 0;
				return {
					embeds: [
						{
							title: "Access level changed",
							accent: mirror.warning ? "warning" : "positive",
							fields: [
								{ name: "Person", value: describe(target) },
								{ name: "Before", value: TIER_LABELS[before?.tier ?? "guest"], inline: true },
								{ name: "Now", value: TIER_LABELS[after.tier], inline: true },
								...(stillHasCapabilities
									? [
											{
												name: "Capabilities",
												value: "Kept, but inactive while they're a guest.",
											},
										]
									: []),
								...(roleLine ? [{ name: "Discord roles", value: roleLine }] : []),
							],
						},
					],
				};
			},
		},
		{
			name: "get",
			description: "See someone's Pixel access level, where it comes from, and their capabilities",
			access: { minTier: "admin" },
			private: true,
			options: [
				{ name: "user", description: "The person", type: "user", required: true, allowBots: true },
			],
			handler: async ({ users, logger }) => {
				const target = pickedUser(users, "user");
				// Lookups show a note and capabilities, so they're recorded like changes are.
				logger.info(
					{ event: "admin.level_get", target: `discord:${target.id}` },
					"looked up a person",
				);

				const title = escapeMarkdown(target.displayName);
				const identity = [
					{ name: "Discord ID", value: target.id, inline: true },
					...(target.handle
						? [{ name: "Handle", value: inlineCode(target.handle), inline: true }]
						: []),
				];
				if (target.isBot) {
					return {
						embeds: [
							{
								title,
								fields: [
									...identity,
									{ name: "Access level", value: "A bot. Bots have no level." },
								],
							},
						],
					};
				}

				const view = access.view;
				const record = view.records.get(target.id);
				const tier: Tier = view.discord.get(target.id) ?? "guest";
				const held = record ? heldCapabilities(record, accountGrants(view, target.id)) : [];
				const rolesField = inspectionField(
					await roles.inspect(target.id),
					wantedFor(view, target.id),
				);
				return {
					embeds: [
						{
							title,
							fields: [
								...identity,
								{ name: "Access level", value: TIER_LABELS[tier] },
								{ name: "Comes from", value: source(tier, record !== undefined) },
								// Admins are members too: their members entry still holds their level and capabilities.
								...(tier === "admin" && record
									? [{ name: "Also listed as", value: TIER_LABELS[record.tier] }]
									: []),
								{
									name: "Capabilities",
									value:
										held.length === 0
											? "None"
											: `${held
													.map((name) => {
														const def = capabilities.get(name);
														if (!def) return `${name} (not registered, ignored)`;
														return tier === "guest" || eligible(def, tier)
															? name
															: `${name} (inactive)`;
													})
													.join(", ")}${tier === "guest" ? " (inactive while a guest)" : ""}`,
								},
								...(record && record.revoked.length > 0
									? [{ name: "Revoked", value: record.revoked.join(", ") }]
									: []),
								...(record?.note ? [{ name: "Note", value: inlineCode(record.note, 300) }] : []),

								...(rolesField ? [rolesField] : []),
								...(record?.pendingRoles
									? [
											{
												name: "Role imports paused",
												value:
													"Use **Sync their Discord roles** to confirm the level for all linked accounts.",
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
	return {
		name: "level",
		description: "Membership levels: member, friend or guest",
		access: { minTier: "admin" },
		subcommands,
	};
}

function source(tier: Tier, listed: boolean): string {
	if (tier === "admin") return "config/admins.yaml";
	if (tier === "guest") return listed ? "config/members.yaml (set to guest)" : "Not listed";
	return "config/members.yaml";
}

/** "Name (id)", with the name escaped. The ID is what identifies them. */
function describe(user: ResolvedUser): string {
	return `${escapeMarkdown(user.displayName)} (${user.id})`;
}

function pickedUser(users: Readonly<Record<string, ResolvedUser>>, name: string): ResolvedUser {
	const user = users[name];
	// The dispatcher only calls a handler once a required user option is resolved.
	if (!user) throw new Error(`missing resolved user "${name}"`);
	return user;
}
