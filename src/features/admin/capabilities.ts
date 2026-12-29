import { highestTier, splitRef, TIER_LABELS, type Tier } from "../../core/access.ts";
import {
	accountGrants,
	type CapabilityRegistry,
	eligible,
	heldCapabilities,
	tierGrantsFor,
} from "../../core/capabilities.ts";
import type { ResolvedUser, SubcommandDefinition, SubgroupDefinition } from "../../core/command.ts";
import { UserFacingError } from "../../core/errors.ts";
import { escapeMarkdown } from "../../core/format.ts";
import {
	type AccessStore,
	type GrantTier,
	MAX_REASON_LENGTH,
} from "../../core/ports/access-store.ts";
import { activeRestrictions } from "../../core/restrictions.ts";

/**
 * `/admin` → People → **Grant capabilities…**: who
 * holds which named permission. Grants live in the members file, change only
 * through the access store (so they are audited), and are by immutable user ID
 * or by membership level. Revoking from a person also works on what their level
 * gives them: it is recorded as a revocation on their entry, which wins over
 * every grant (ADR 0024). A capability does nothing for a guest, and never
 * replaces the tier a command requires.
 */

const LEVELS: readonly GrantTier[] = ["member", "friend"];

/** Who a level grant reaches, for admins reading it. */
const REACHES: Record<GrantTier, string> = {
	friend: "every friend and member",
	member: "every member",
};

export type CapabilityCommandDeps = {
	access: Pick<AccessStore, "view" | "apply" | "setTierCapabilities">;
	capabilities: Pick<CapabilityRegistry, "all" | "has" | "get">;
};

export function createCapabilitySubgroup(deps: CapabilityCommandDeps): SubgroupDefinition {
	const { access, capabilities } = deps;

	const capabilityOption = {
		name: "capability",
		description: "Which capability",
		type: "string",
		required: true,
		// Checked against the registry by the handlers.
	} as const;
	const levelOption = {
		name: "level",
		description: "Which membership level (a friend grant reaches members too)",
		type: "string",
		required: true,
		choices: [...LEVELS],
	} as const;
	const reasonOption = {
		name: "reason",
		description: `Why, for the audit log (max ${MAX_REASON_LENGTH} characters)`,
		type: "string",
	} as const;

	const subcommands: SubcommandDefinition[] = [
		{
			name: "grant",
			description: "Give someone a capability",
			access: { minTier: "admin" },
			private: true,
			options: [
				{ name: "user", description: "The person", type: "user", required: true },
				capabilityOption,
				reasonOption,
			],
			handler: async ({ args, users, principal }) => {
				const name = registered(String(args.capability));
				const target = pickedUser(users);
				const reason = checkedReason(args.reason);
				const view = access.view;
				const tier: Tier = view.discord.get(target.id) ?? "guest";
				if (tier === "guest") {
					throw new UserFacingError(
						`${describe(target)} is a guest, so a capability would do nothing. Make them a member or friend first.`,
					);
				}
				if (!eligible(capabilities.get(name), tier))
					throw new UserFacingError("That capability isn’t available at this access level.");
				const record = view.records.get(target.id);
				if (record && heldCapabilities(record, accountGrants(view, target.id)).includes(name)) {
					return { text: `${describe(target)} already has ${name}. Nothing changed.` };
				}
				await access.apply(
					{
						kind: "set-capabilities",
						id: target.id,
						grant: [name],
						...(reason ? { reason } : {}),
					},
					principal,
				);
				return {
					embeds: [
						{
							title: "Capability granted",
							accent: "positive",
							fields: [
								{ name: "Person", value: describe(target) },
								{ name: "Capability", value: label(name) },
							],
						},
					],
				};
			},
		},
		{
			name: "revoke",
			description: "Take a capability away from someone",
			access: { minTier: "admin" },
			private: true,
			options: [
				{ name: "user", description: "The person", type: "user", required: true },
				capabilityOption,
				reasonOption,
			],
			handler: async ({ args, users, principal }) => {
				const name = registered(String(args.capability));
				const target = pickedUser(users);
				const reason = checkedReason(args.reason);
				const view = access.view;
				const record = view.records.get(target.id);
				if (!record || !heldCapabilities(record, accountGrants(view, target.id)).includes(name)) {
					return { text: `${describe(target)} doesn't have ${name}. Nothing changed.` };
				}
				const result = await access.apply(
					{
						kind: "set-capabilities",
						id: target.id,
						revoke: [name],
						...(reason ? { reason } : {}),
					},
					principal,
				);
				const fromLevel = result.after.revoked.includes(name);
				return {
					embeds: [
						{
							title: "Capability revoked",
							accent: "warning",
							fields: [
								{ name: "Person", value: describe(target) },
								{ name: "Capability", value: label(name) },
								...(fromLevel
									? [
											{
												name: "Note",
												value:
													view.discord.get(target.id) === "admin"
														? "This overrides admin inheritance. Grant it again to lift the revocation."
														: `Their ${result.after.tier} level gives it, so it's revoked for them alone and stays revoked if their level changes. Everyone else at the level keeps it. Granting it to them gives it back.`,
											},
										]
									: []),
							],
						},
					],
				};
			},
		},
		{
			name: "grant-level",
			description: "Give a capability to everyone at a membership level",
			access: { minTier: "admin" },
			private: true,
			options: [levelOption, capabilityOption, reasonOption],
			handler: async ({ args, principal }) => {
				const level = pickedLevel(args.level);
				const name = registered(String(args.capability));
				const reason = checkedReason(args.reason);
				if (!eligible(capabilities.get(name), level))
					throw new UserFacingError("That capability isn’t available at this access level.");
				const held = access.view.tierCapabilities[level];
				if (held.includes(name)) {
					return { text: `The ${level} level already has ${name}. Nothing changed.` };
				}
				await access.setTierCapabilities(
					{ tier: level, capabilities: [...held, name], ...(reason ? { reason } : {}) },
					principal,
				);
				return {
					embeds: [
						{
							title: "Capability granted to a level",
							accent: "positive",
							fields: [
								{ name: "Level", value: level, inline: true },
								{ name: "Reaches", value: REACHES[level], inline: true },
								{ name: "Capability", value: label(name) },
								{
									name: "Note",
									value: "Anyone it was revoked from on their own still doesn't have it.",
								},
							],
						},
					],
				};
			},
		},
		{
			name: "revoke-level",
			description: "Take a capability away from a membership level",
			access: { minTier: "admin" },
			private: true,
			options: [levelOption, capabilityOption, reasonOption],
			handler: async ({ args, principal }) => {
				const level = pickedLevel(args.level);
				const name = registered(String(args.capability));
				const reason = checkedReason(args.reason);
				const held = access.view.tierCapabilities[level];
				if (!held.includes(name)) {
					return { text: `The ${level} level doesn't have ${name}. Nothing changed.` };
				}
				await access.setTierCapabilities(
					{
						tier: level,
						capabilities: held.filter((other) => other !== name),
						...(reason ? { reason } : {}),
					},
					principal,
				);
				return {
					embeds: [
						{
							title: "Capability revoked from a level",
							accent: "warning",
							fields: [
								{ name: "Level", value: level, inline: true },
								{ name: "Capability", value: label(name) },
								{
									name: "Note",
									value: "People who were also granted it on their own keep it.",
								},
							],
						},
					],
				};
			},
		},
		{
			name: "list",
			description: "See which capabilities exist, or what one person has",
			access: { minTier: "admin" },
			private: true,
			options: [{ name: "user", description: "Show just this person", type: "user" }],
			handler: async ({ users, logger }) => {
				if (capabilities.all().length === 0) {
					return { text: "No capabilities are registered yet." };
				}
				const target = users.user;
				if (!target) {
					const view = access.view;
					// Count people once, even when several accounts share the same record.
					const people = [...new Set(view.records.values())].map((record) => {
						const ids = record.ids.map((ref) => splitRef(ref).userId);
						const tier = highestTier(ids.map((id) => view.discord.get(id) ?? "guest"));
						const adminId = ids.find((id) => view.discord.get(id) === "admin");
						const grants = adminId ? accountGrants(view, adminId) : view.tierCapabilities;
						return { tier, held: heldCapabilities(record, grants), record };
					});
					const lines = capabilities
						.all()
						.filter((c) => !c.dormant)
						.map((c) => {
							const holders = people.filter(
								(p) => eligible(c, p.tier) && p.held.includes(c.name),
							).length;
							const revoked = people.filter((p) => p.record.revoked.includes(c.name)).length;
							const level = LEVELS.filter(
								(l) => eligible(c, l) && view.tierCapabilities[l].includes(c.name),
							)
								.map((l) => REACHES[l])
								.at(-1);
							return `**${c.name}** · ${holders} active${level ? `, granted to ${level}` : ""}${revoked ? `, revoked from ${revoked}` : ""}\n${c.description}`;
						});
					const active = people.flatMap((p) => activeRestrictions(p.record.restrictions));
					return {
						embeds: [
							{
								title: "Access & permissions",
								description: lines.join("\n"),
								fields: [
									{
										name: "Everyone",
										value: "Places, attendance votes, Fishbot, feedback and public information",
									},
									{
										name: "Friends and members",
										value: "Food wishlist, place links and device readings where allowed",
									},
									{
										name: "Restrictions",
										value: `${active.length} active · ${active.filter((r) => r.until).length} temporary. Manage in People.`,
									},
								],
							},
						],
					};
				}

				logger.info(
					{ event: "admin.capabilities_lookup", target: `discord:${target.id}` },
					"looked up someone's capabilities",
				);
				const view = access.view;
				const tier: Tier = view.discord.get(target.id) ?? "guest";
				const record = view.records.get(target.id);
				const revoked = record?.revoked ?? [];
				const held = (record?.capabilities ?? []).filter((name) => !revoked.includes(name));
				const level = record?.tier ?? "guest";
				const grants = accountGrants(view, target.id);
				const fromLevel = tierGrantsFor(grants, level).filter(
					(name) => !held.includes(name) && !revoked.includes(name),
				);
				const lines = [...held, ...fromLevel].map((name) => {
					const source = fromLevel.includes(name)
						? view.tierCapabilities.friend.includes(name)
							? "friend"
							: "member"
						: undefined;
					const def = capabilities.get(name);
					if (!def)
						return `${name} (${source ? `from the ${source} level, ` : ""}not registered, ignored)`;
					const why = def.dormant
						? "feature offline"
						: tier !== "guest" && !eligible(def, tier)
							? `needs ${def.minTier}`
							: undefined;
					return [
						label(name),
						grants.automatic?.includes(name)
							? "(inherited as admin)"
							: source
								? `(from the ${source} level)`
								: "",
						why ? `(inactive, ${why})` : "",
					]
						.filter(Boolean)
						.join(" ");
				});

				return {
					embeds: [
						{
							title: escapeMarkdown(target.displayName),
							fields: [
								{ name: "Access level", value: TIER_LABELS[tier], inline: true },
								{
									name: "Capabilities",
									value:
										lines.length === 0
											? "None"
											: lines.join("\n") + (tier === "guest" ? "\n(inactive while a guest)" : ""),
								},
								...(revoked.length > 0 ? [{ name: "Revoked", value: revoked.join("\n") }] : []),
							],
						},
					],
				};
			},
		},
	];

	return {
		name: "capabilities",
		description: "Named permissions for people or membership levels",
		access: { minTier: "admin" },
		subcommands,
	};

	/** A capability that exists, or a message saying why not. */
	function registered(name: string): string {
		if (capabilities.all().length === 0) {
			throw new UserFacingError("No capabilities are registered yet.");
		}
		if (!capabilities.has(name)) throw new UserFacingError("That capability doesn't exist.");
		return name;
	}

	function label(name: string): string {
		const description = capabilities.get(name)?.description;
		return description ? `${name}: ${description}` : name;
	}
}

/** The level an admin picked. The platform doesn't check it came from the choices. */
function pickedLevel(value: unknown): GrantTier {
	const level = LEVELS.find((l) => l === value);
	if (!level) throw new UserFacingError("Pick the member or friend level.");
	return level;
}

function checkedReason(value: unknown): string {
	const reason = typeof value === "string" ? value.trim() : "";
	if ([...reason].length > MAX_REASON_LENGTH) {
		throw new UserFacingError(`A reason can be at most ${MAX_REASON_LENGTH} characters.`);
	}
	return reason;
}

function describe(user: ResolvedUser): string {
	return `${escapeMarkdown(user.displayName)} (${user.id})`;
}

function pickedUser(users: Readonly<Record<string, ResolvedUser>>): ResolvedUser {
	const user = users.user;
	// The dispatcher only calls a handler once a required user option is resolved.
	if (!user) throw new Error('missing resolved user "user"');
	return user;
}
