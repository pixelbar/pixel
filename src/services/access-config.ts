import { readFileSync } from "node:fs";
import { parse, YAMLParseError } from "yaml";
import { z } from "zod";
import { type PlatformActor, splitRef, type Tier } from "../core/access.ts";
import { accountGrants, CAPABILITY_NAME, heldCapabilities } from "../core/capabilities.ts";
import type {
	AccessView,
	MemberRecord,
	MemberTier,
	TierGrants,
} from "../core/ports/access-store.ts";
import type { CapabilitySource } from "../core/ports/capability-source.ts";
import type { TierSource } from "../core/ports/tier-source.ts";
import { RESTRICTABLE } from "../core/restrictions.ts";

/**
 * Loads the phase 1 access lists (config/admins.yaml, config/members.yaml).
 * Fails closed: any problem throws, and Pixel refuses to start.
 *
 * Error messages name the file, entry index and field, but never echo values —
 * the files contain personal data.
 */

export const DISCORD_ID = /^\d{17,20}$/;

// People are identified by platform-prefixed IDs ("discord:<id>") in both files, so other
// platforms can be told apart later. One person can have several, so each entry holds a list
// of them, and an admin entry matches its members entry by the IDs they share. Only Discord
// exists for now. Inside Pixel, lookups use the bare Discord user ID.
const PLATFORM_ID = /^discord:\d{17,20}$/;

const platformId = z
	.string({ error: 'must be a quoted string, e.g. "discord:123456789012345678"' })
	.regex(PLATFORM_ID, {
		error:
			'must be a platform and user ID, e.g. "discord:123456789012345678" (Discord IDs are 17–20 digits)',
	});

const ids = z
	.array(platformId)
	.min(1, { error: "at least one id is required" })
	.max(10, { error: "at most 10 ids" })
	.refine((list) => new Set(list).size === list.length, { error: "must not repeat an id" });

// Admins are just IDs. Each admin must also have an entry in the members file holding all of
// those IDs, which holds everything else about them (membership level, capabilities, note).
const adminsSchema = z.strictObject({
	admins: z.array(z.strictObject({ ids })).min(1, { error: "at least one admin is required" }),
});

export const MAX_CAPABILITIES = 50;

const capabilities = z
	.array(z.string().regex(CAPABILITY_NAME, { error: "must be lowercase words joined by '-'" }))
	.max(MAX_CAPABILITIES, { error: `at most ${MAX_CAPABILITIES} capabilities` })
	.refine((names) => new Set(names).size === names.length, { error: "must not repeat a name" });

// Capabilities for everyone at a level. `guest` and `admin` can't be given any: a guest never
// passes a capability check, and admin status never implies one.
const tierGrant = z.strictObject({ capabilities: capabilities.optional() });

const restrictions = z
	.array(z.strictObject({ feature: z.enum(RESTRICTABLE), until: z.iso.datetime().optional() }))
	.refine(
		(list) => new Set(list.map((r) => r.feature)).size === list.length,
		"must not repeat a feature",
	);
const membersSchema = z.strictObject({
	tiers: z.strictObject({ friend: tierGrant.optional(), member: tierGrant.optional() }).optional(),
	members: z.array(
		z.strictObject({
			ids,
			// `guest` keeps the entry (and its capabilities) for someone who was demoted.
			tier: z.enum(["member", "friend", "guest"]),
			pendingRoles: z
				.strictObject({
					revision: z.uuidv4(),
					tiers: z
						.array(z.enum(["member", "friend"]))
						.min(1)
						.max(2)
						.refine((list) => new Set(list).size === list.length, "must not repeat a tier"),
				})
				.optional(),
			note: z.string().optional(),
			capabilities: capabilities.optional(),
			// Taken away even if their level grants it (ADR 0024).
			revoked: capabilities.optional(),
			restrictions: restrictions.optional(),
		}),
	),
});

type MemberEntry = z.infer<typeof membersSchema>["members"][number];

/** The parsed members file: each person, and what each level gets. */
export type MembersFile = { members: MemberEntry[]; tiers: TierGrants };

export type AccessConfig = AccessView;

export class AccessConfigError extends Error {
	override name = "AccessConfigError";
}

export type AccessConfigPaths = { adminsFile: string; membersFile: string };

export function loadAccessConfig(paths: AccessConfigPaths): AccessConfig {
	return loadAccessFiles(paths).view;
}

/** Like `loadAccessConfig`, but also returns the parsed admins so a store can rebuild its view. */
export function loadAccessFiles(
	paths: AccessConfigPaths,
	adminCapabilities: readonly string[] = [],
) {
	const admins = parseAdmins(readFile(paths.adminsFile), paths.adminsFile);
	const members = parseMembers(readFile(paths.membersFile), paths.membersFile);
	return { admins, view: buildAccessConfig(admins, members, paths, adminCapabilities) };
}

/** Each admin as the list of their IDs. */
export function parseAdmins(source: string, file: string): string[][] {
	return parseSource(file, source, adminsSchema).admins.map((admin) => admin.ids);
}

/** Parses and validates the text of the members file. Throws `AccessConfigError`. */
export function parseMembers(source: string, file: string): MembersFile {
	const { members, tiers } = parseSource(file, source, membersSchema);
	return {
		members,
		tiers: {
			friend: tiers?.friend?.capabilities ?? [],
			member: tiers?.member?.capabilities ?? [],
		},
	};
}

// These grants are redundant. Preserve old individual denials until an admin lifts them.
const retired = new Map<string, "food" | "im-hungry">([
	["food-wishlist", "food"],
	["im-hungry", "im-hungry"],
]);
export function currentGrants(names: readonly string[] = []) {
	return names.filter((name) => !retired.has(name));
}

export function toRecord(entry: MemberEntry): MemberRecord {
	const restrictions = [...(entry.restrictions ?? [])];
	for (const [name, feature] of retired) {
		if (entry.revoked?.includes(name) && !restrictions.some((r) => r.feature === feature))
			restrictions.push({ feature });
	}

	return {
		ids: entry.ids,
		tier: entry.tier,
		...(entry.pendingRoles ? { pendingRoles: entry.pendingRoles } : {}),
		...(entry.note !== undefined ? { note: entry.note } : {}),
		capabilities: currentGrants(entry.capabilities),
		revoked: entry.revoked ?? [],
		...(restrictions.length
			? {
					restrictions: restrictions.map(({ feature, until }) => ({
						feature,
						...(until ? { until } : {}),
					})),
				}
			: {}),
	};
}

/** Hand edits may change notes and grants, but must keep every pending decision intact. */
export function checkPendingRoles(
	before: Iterable<Pick<MemberRecord, "ids" | "tier" | "pendingRoles">>,
	after: Iterable<Pick<MemberRecord, "ids" | "tier" | "pendingRoles">>,
): void {
	const pending = [...before].filter((record) => record.pendingRoles);
	if (!pending.length) return;
	const byId = new Map(
		[...after].flatMap((record) => record.ids.map((id) => [id, record] as const)),
	);
	for (const record of pending) {
		const next = byId.get(record.ids[0] as string);
		if (
			!next ||
			next.tier !== record.tier ||
			!sameEntries(record.ids, next.ids) ||
			next.pendingRoles?.revision !== record.pendingRoles?.revision ||
			!sameEntries(next.pendingRoles?.tiers ?? [], record.pendingRoles?.tiers ?? [])
		) {
			throw new AccessConfigError(
				"Keep pendingRoles, the level and all IDs intact until Pixel confirms the Discord roles. Use /admin to change the level or sync roles.",
			);
		}
	}
}

export function sameEntries(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((id) => b.includes(id));
}

export function buildAccessConfig(
	admins: readonly (readonly string[])[],
	{ members, tiers }: MembersFile,
	paths: AccessConfigPaths,
	adminCapabilities: readonly string[] = [],
): AccessConfig {
	assertUniqueAcross(
		admins.map((admin) => admin),
		paths.adminsFile,
		"admins",
	);
	assertUniqueAcross(
		members.map((m) => m.ids),
		paths.membersFile,
		"members",
	);

	// Each person (members entry) is reachable under each of their Discord IDs.
	const records = new Map<string, MemberRecord>();
	const ownerOf = new Map<string, number>();
	members.forEach((member, index) => {
		const record = toRecord(member);
		for (const ref of member.ids) {
			const userId = splitRef(ref).userId;
			records.set(userId, record);
			ownerOf.set(userId, index);
		}
	});

	// An admin entry must point at one members entry that holds all of its IDs.
	const adminIds = new Set<string>();
	const adminPeople = new Set<number>();
	admins.forEach((refs, index) => {
		const owners = new Set(refs.map((ref) => ownerOf.get(splitRef(ref).userId)));
		if (owners.has(undefined)) {
			throw new AccessConfigError(
				`${paths.adminsFile}: admins[${index}] has an id with no entry in ${paths.membersFile}. Add them there first, with a tier of member, friend or guest`,
			);
		}
		if (owners.size > 1) {
			throw new AccessConfigError(
				`${paths.adminsFile}: admins[${index}] lists ids that belong to different entries in ${paths.membersFile}`,
			);
		}
		for (const ref of refs) adminIds.add(splitRef(ref).userId);
		adminPeople.add([...owners][0] as number);
	});

	const discord = new Map<string, Exclude<Tier, "guest">>();
	const counts = { admins: adminPeople.size, members: 0, friends: 0 };

	members.forEach((member, index) => {
		const tier: MemberTier = member.tier;
		// A guest entry is someone who was demoted: no tier, so they're left out.
		if (tier !== "guest") {
			for (const ref of member.ids) {
				const userId = splitRef(ref).userId;
				if (!adminIds.has(userId)) discord.set(userId, tier);
			}
		}
		// Admins keep their members entry (capabilities, note), but count once, as admins.
		if (adminPeople.has(index) || tier === "guest") return;
		if (tier === "member") counts.members++;
		else counts.friends++;
	});
	for (const userId of adminIds) discord.set(userId, "admin");

	return {
		discord,
		records,
		adminCapabilities,
		tierCapabilities: { friend: currentGrants(tiers.friend), member: currentGrants(tiers.member) },
		counts,
		warnings: [],
	};
}

/** Each ID may appear once across all entries of a file. Messages name positions, never IDs. */
function assertUniqueAcross(
	entries: readonly (readonly string[])[],
	file: string,
	key: string,
): void {
	const first = new Map<string, string>();
	entries.forEach((refs, entry) => {
		refs.forEach((ref, position) => {
			const where = `${key}[${entry}].ids[${position}]`;
			const seen = first.get(ref);
			if (seen !== undefined) {
				throw new AccessConfigError(`${file}: ${where} duplicates ${seen}`);
			}
			first.set(ref, where);
		});
	});
}

export function readFile(file: string): string {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
		throw new AccessConfigError(`${file}: cannot read file (${code})`);
	}
}

function parseSource<T>(file: string, source: string, schema: z.ZodType<T>): T {
	let data: unknown;
	try {
		data = parse(source);
	} catch (error) {
		// YAML errors include a snippet of the offending line; report position only.
		const pos = error instanceof YAMLParseError ? error.linePos?.[0] : undefined;
		const where = pos ? ` at line ${pos.line}, column ${pos.col}` : "";
		throw new AccessConfigError(`${file}: invalid YAML${where}`);
	}

	const result = schema.safeParse(data);
	if (!result.success) {
		const problems = result.error.issues.map(
			(issue) => `  - ${formatPath(issue.path)}: ${issue.message}`,
		);
		throw new AccessConfigError(`${file}: invalid access list\n${problems.join("\n")}`);
	}
	return result.data;
}

function formatPath(path: readonly PropertyKey[]): string {
	if (path.length === 0) return "(root)";
	return path
		.map((part, i) =>
			typeof part === "number" ? `[${part}]` : `${i === 0 ? "" : "."}${String(part)}`,
		)
		.join("");
}

/**
 * Phase 1 tier source: tiers straight from the access store. It reads the
 * store's current view on every call, so changes apply immediately.
 */
export class ConfigTierSource implements TierSource {
	readonly name = "access-config";
	readonly #store: { readonly view: AccessView };

	constructor(store: { readonly view: AccessView }) {
		this.#store = store;
	}

	restrictionsFor(actor: PlatformActor) {
		return this.#store.view.records.get(actor.userId)?.restrictions ?? [];
	}
	async tierFor(actor: PlatformActor): Promise<Tier | null> {
		if (actor.platform !== "discord") return null;
		return this.#store.view.discord.get(actor.userId) ?? null;
	}
}

/**
 * Capabilities straight from the access store: the person's own, plus what their
 * membership level or admin ID gets, minus what was revoked from them. The dispatcher
 * decides whether they count.
 */
export class StoreCapabilitySource implements CapabilitySource {
	readonly name = "access-config";
	readonly #store: { readonly view: AccessView };

	constructor(store: { readonly view: AccessView }) {
		this.#store = store;
	}

	revokedFor(actor: PlatformActor) {
		return this.#store.view.records.get(actor.userId)?.revoked ?? [];
	}

	async capabilitiesFor(actor: PlatformActor): Promise<readonly string[]> {
		if (actor.platform !== "discord") return [];
		const view = this.#store.view;
		const record = view.records.get(actor.userId);
		if (!record) return [];
		return heldCapabilities(record, accountGrants(view, actor.userId));
	}
}
