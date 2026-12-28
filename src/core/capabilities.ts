import { type Tier, tierAtLeast } from "./access.ts";
import { HA_ADMIN } from "./home-access.ts";
import type { Logger } from "./logger.ts";
import type { AccessView, MemberRecord, MemberTier, TierGrants } from "./ports/access-store.ts";
import type { ErrorReporter } from "./ports/error-reporter.ts";

/**
 * Capabilities are named permissions on top of a tier. An admin grants one to
 * an individual person, or to a whole membership level (`friend` or `member`)
 * in the members file's `tiers:` section, and can revoke one from a person
 * even when their level grants it. Nothing else gives one: not the
 * effective tier, a Discord role or being an admin. A command that needs one
 * declares `access: { minTier, capability }`, and the dispatcher requires both.
 *
 * Every capability that exists is declared in code (`features/capabilities.ts`),
 * so admins can only grant real names and a typo can't create a silent grant.
 */

/** Lowercase words joined by '-', e.g. "front-door". */
export const CAPABILITY_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** Discord shows at most 25 choices for an option, and admins pick from them. */
export const MAX_REGISTERED_CAPABILITIES = 25;

/** Used by grant menus and access summaries. The dispatcher still checks each action. */
export function eligible(capability: CapabilityDefinition | undefined, tier: Tier): boolean {
	return !!capability && !capability.dormant && tierAtLeast(tier, capability.minTier ?? "friend");
}

export type CapabilityDefinition = {
	minTier?: Exclude<Tier, "guest">;
	/** Retain stored grants while the feature is offline. */
	dormant?: boolean;
	name: string;
	/** 1–100 characters. Shown to admins when granting. */
	description: string;
};

export class CapabilityError extends Error {
	override name = "CapabilityError";
}

export class CapabilityRegistry {
	readonly #byName = new Map<string, CapabilityDefinition>();

	constructor(definitions: readonly CapabilityDefinition[] = []) {
		if (definitions.length > MAX_REGISTERED_CAPABILITIES) {
			throw new CapabilityError(
				`At most ${MAX_REGISTERED_CAPABILITIES} capabilities are supported`,
			);
		}
		for (const definition of definitions) {
			if (!CAPABILITY_NAME.test(definition.name)) {
				throw new CapabilityError(`Invalid capability name "${definition.name}"`);
			}
			if (definition.description.length < 1 || definition.description.length > 100) {
				throw new CapabilityError(
					`Description must be 1–100 characters for capability "${definition.name}"`,
				);
			}
			if (this.#byName.has(definition.name)) {
				throw new CapabilityError(`Duplicate capability "${definition.name}"`);
			}
			this.#byName.set(definition.name, definition);
		}
	}

	has(name: string): boolean {
		return this.#byName.has(name);
	}

	get(name: string): CapabilityDefinition | undefined {
		return this.#byName.get(name);
	}

	all(): CapabilityDefinition[] {
		return [...this.#byName.values()];
	}
}

/**
 * What a membership level gets from tier grants: its own level's and every
 * lower level's (a friend grant reaches members too). A guest gets none.
 */
export function tierGrantsFor(grants: TierGrants, level: MemberTier): string[] {
	if (level === "guest") return [];
	const reached = level === "member" ? [...grants.friend, ...grants.member] : grants.friend;
	// Even an admin must have an individual grant. Ignore legacy level grants.
	return [...new Set(reached)].filter((name) => name !== HA_ADMIN);
}

/**
 * What a person holds: their own grants plus their level's, minus what was
 * revoked from them. A revocation wins over every grant. Whether a guest's
 * count is the dispatcher's call (they never do).
 */
export function heldCapabilities(
	record: Pick<MemberRecord, "tier" | "capabilities" | "revoked">,
	grants: TierGrants,
): string[] {
	const revoked = new Set(record.revoked);
	return [...new Set([...record.capabilities, ...tierGrantsFor(grants, record.tier)])].filter(
		(name) => !revoked.has(name),
	);
}

/**
 * The lists after giving someone `names`: any revocation of them is lifted, and
 * an own grant is added only for those their level doesn't already give.
 */
export function withGrantedCapabilities(
	record: Pick<MemberRecord, "tier" | "capabilities" | "revoked">,
	names: readonly string[],
	grants: TierGrants,
): { capabilities: string[]; revoked: string[] } {
	const own = record.capabilities;
	const fromLevel = tierGrantsFor(grants, record.tier);
	return {
		capabilities: [
			...own,
			...names.filter((name) => !own.includes(name) && !fromLevel.includes(name)),
		],
		revoked: record.revoked.filter((name) => !names.includes(name)),
	};
}

/**
 * The lists after taking `names` away: their own grant is removed, and when
 * their level still gives a name it is recorded as a revocation.
 */
export function withRevokedCapabilities(
	record: Pick<MemberRecord, "tier" | "capabilities" | "revoked">,
	names: readonly string[],
	grants: TierGrants,
): { capabilities: string[]; revoked: string[] } {
	const fromLevel = new Set(tierGrantsFor(grants, record.tier));
	return {
		capabilities: record.capabilities.filter((name) => !names.includes(name)),
		revoked: [
			...record.revoked,
			...names.filter((name) => fromLevel.has(name) && !record.revoked.includes(name)),
		],
	};
}

/** Every capability list in the members file: each entry's, then each level's. */
export function grantedLists(
	view: Pick<AccessView, "records" | "tierCapabilities">,
): Pick<MemberRecord, "capabilities">[] {
	return [
		...view.records.values(),
		{ capabilities: view.tierCapabilities.friend },
		{ capabilities: view.tierCapabilities.member },
	];
}

/**
 * Capability names people hold in the members file that no longer exist in
 * code, with how many people hold each. Nothing can require them, so they do
 * nothing, but they point at a stale file or a rolled-back release.
 */
export function unknownCapabilities(
	records: Iterable<Pick<MemberRecord, "capabilities">>,
	registry: Pick<CapabilityRegistry, "has">,
): Map<string, number> {
	const unknown = new Map<string, number>();
	for (const { capabilities } of records) {
		for (const name of capabilities) {
			if (!registry.has(name)) unknown.set(name, (unknown.get(name) ?? 0) + 1);
		}
	}
	return unknown;
}

/**
 * Warns about unknown capability names and reports them to the error tracker,
 * without failing: they are ignored. Returns their names. Names only, no IDs.
 */
export function reportUnknownCapabilities(
	records: Iterable<Pick<MemberRecord, "capabilities">>,
	registry: Pick<CapabilityRegistry, "has">,
	{ logger, reporter }: { logger: Logger; reporter: ErrorReporter },
): string[] {
	const unknown = unknownCapabilities(records, registry);
	const names = [...unknown.keys()].sort();
	if (names.length === 0) return names;
	logger.warn(
		{ event: "access.unknown_capabilities", capabilities: names },
		"the members file has capabilities that don't exist; ignoring them",
	);
	reporter.captureBackground(
		new CapabilityError(`Unknown capabilities in the members file: ${names.join(", ")}`),
		"access-config",
	);
	return names;
}
