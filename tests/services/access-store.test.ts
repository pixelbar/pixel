import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformActor } from "../../src/core/access.ts";
import type { Logger } from "../../src/core/logger.ts";
import type { ErrorReporter } from "../../src/core/ports/error-reporter.ts";
import { AccessConfigError } from "../../src/services/access-config.ts";
import {
	AccessStoreError,
	FileAccessStore,
	type FileOps,
	nodeFileOps,
} from "../../src/services/access-store.ts";
import { actor, IDS } from "../../src/testing/fixtures.ts";

const NEW_ID = "100000000000000050";

const ADMINS = `admins:\n  - ids: ["discord:${IDS.admin}"]\n`;
/** Every admin has a members entry too. */
const ADMIN_ENTRY = `  - ids: ["discord:${IDS.admin}"]\n    tier: friend\n    note: Ada\n`;
const MEMBERS = `# Paying members. Edited by Pixel and by hand.
members:
  # Ada's friend
  - ids: ["discord:${IDS.member}"]
    tier: member
    note: paid yearly # keep this
    capabilities:
      - front-door

  - ids: ["discord:${IDS.friend}"]
    tier: friend
${ADMIN_ENTRY}`;

const by: PlatformActor = actor({
	userId: IDS.admin,
	displayName: "Ada Lovelace",
	handle: "ada_l",
});

let dir: string;
let membersFile: string;
let logs: { level: string; obj: Record<string, unknown> }[];
let reporter: {
	capture: ReturnType<typeof vi.fn<ErrorReporter["capture"]>>;
	captureBackground: ReturnType<typeof vi.fn<ErrorReporter["captureBackground"]>>;
	breadcrumb: ReturnType<typeof vi.fn<ErrorReporter["breadcrumb"]>>;
};

function logger(): Logger {
	const make = (bindings: Record<string, unknown>): Logger => ({
		debug: (obj) => logs.push({ level: "debug", obj: { ...bindings, ...obj } }),
		info: (obj) => logs.push({ level: "info", obj: { ...bindings, ...obj } }),
		warn: (obj) => logs.push({ level: "warn", obj: { ...bindings, ...obj } }),
		error: (obj) => logs.push({ level: "error", obj: { ...bindings, ...obj } }),
		child: (more) => make({ ...bindings, ...more }),
	});
	return make({});
}

function open(ops?: FileOps) {
	return FileAccessStore.open({
		paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
		logger: logger(),
		reporter,
		...(ops ? { ops } : {}),
	});
}

it("persists guest restrictions across reload, promotion and capability edits", async () => {
	const store = open();
	const change = {
		kind: "set-restriction",
		id: NEW_ID,
		feature: "feedback",
		duration: "forever",
	} as const;
	await expect(store.apply({ ...change, duration: "lift" }, by)).rejects.toThrow("no restriction");
	await store.apply(change, by);
	expect(entries("access.changed").at(-1)?.obj).toMatchObject({
		kind: "set-restriction",
		before: null,
		after: { tier: "guest", restrictions: [{ feature: "feedback" }] },
	});
	await store.apply({ ...change, feature: "attendance", duration: 1 }, by);
	await store.apply({ kind: "set-tier", id: NEW_ID, tier: "member" }, by);
	await store.apply({ kind: "set-capabilities", id: NEW_ID, grant: ["workshop"] }, by);
	const reopened = open();
	expect(reopened.view.records.get(NEW_ID)?.restrictions).toHaveLength(2);
	await reopened.apply({ ...change, duration: "lift" }, by);
	expect(open().view.records.get(NEW_ID)?.restrictions).toMatchObject([{ feature: "attendance" }]);
});
it.each([
	"[{feature: admin}]",
	"[{feature: food, until: tomorrow}]",
	"[{feature: feedback}, {feature: feedback}]",
])("refuses an invalid restriction %s", (restrictions) => {
	writeFileSync(membersFile, `${MEMBERS}    restrictions: ${restrictions}\n`);
	expect(() => open()).toThrow(AccessConfigError);
});
it("converts old food revocations without losing unrelated denials", async () => {
	writeFileSync(
		membersFile,
		MEMBERS.replace(
			"- front-door",
			"- food-wishlist\n    revoked: [im-hungry, food-wishlist, workshop]",
		),
	);
	const store = open();
	expect(store.view.records.get(IDS.member)?.capabilities).toEqual([]);
	expect(store.view.records.get(IDS.member)?.restrictions).toHaveLength(2);
	await store.apply(
		{ kind: "set-restriction", id: IDS.member, feature: "im-hungry", duration: "lift" },
		by,
	);
	expect(open().view.records.get(IDS.member)).toMatchObject({
		revoked: ["workshop"],
		restrictions: [{ feature: "food" }],
	});
});
const read = () => readFileSync(membersFile, "utf8");
const entries = (type: string) => logs.filter((l) => l.obj.event === type);

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pixel-store-"));
	membersFile = join(dir, "members.yaml");
	writeFileSync(join(dir, "admins.yaml"), ADMINS);
	writeFileSync(membersFile, MEMBERS);
	logs = [];
	reporter = {
		capture: vi.fn<ErrorReporter["capture"]>(),
		captureBackground: vi.fn<ErrorReporter["captureBackground"]>(),
		breadcrumb: vi.fn<ErrorReporter["breadcrumb"]>(),
	};
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("role reconciliation", () => {
	const synced = () =>
		FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			roleSync: true,
			mappedTiers: ["member"],
		});
	it("survives a stop before Discord is called and checks the file again on import", async () => {
		const stale = synced();
		const { after } = await synced().apply({ kind: "set-tier", id: IDS.member, tier: "guest" }, by);
		expect(after.pendingRoles?.tiers).toEqual(["member"]);
		expect(synced().view.records.get(IDS.member)).toEqual(after);
		await expect(
			stale.apply(
				{
					kind: "set-tier",
					id: IDS.member,
					tier: "member",
					fromRoles: { tier: "guest", ids: after.ids },
				},
				by,
			),
		).rejects.toThrow(/Skipping/);
		await expect(
			open().apply({ kind: "confirm-roles", id: IDS.member, expected: after }, by),
		).rejects.toThrow(/mapping/);
		expect(synced().view.records.get(IDS.member)).toEqual(after);
	});

	it("preserves unrelated hand edits and refuses a hand edit removing a hold", async () => {
		const store = synced();
		const { after } = await store.apply({ kind: "set-tier", id: NEW_ID, tier: "member" }, by);
		const pending = read();
		writeFileSync(membersFile, MEMBERS);
		await expect(store.reload(by)).rejects.toThrow(/pendingRoles/);
		writeFileSync(membersFile, pending.replace("paid yearly", "updated note"));
		await store.apply({ kind: "set-capabilities", id: NEW_ID, grant: ["openr"] }, by);
		expect(store.view.records.get(NEW_ID)?.pendingRoles).toEqual(after.pendingRoles);
		await store.apply({ kind: "confirm-roles", id: NEW_ID, expected: after }, by);
		expect(read()).toContain("updated note # keep this");
		expect(read()).toContain("openr");
		expect(read()).not.toContain("pendingRoles");
	});
});

describe("opening", () => {
	it("loads both files", () => {
		const store = open();
		expect(store.view.discord.get(IDS.member)).toBe("member");
		expect(store.view.discord.get(IDS.admin)).toBe("admin");
		expect(store.view.records.get(IDS.member)).toEqual({
			ids: [`discord:${IDS.member}`],
			tier: "member",
			note: "paid yearly",
			capabilities: ["front-door"],
			revoked: [],
		});
	});

	it("fails closed when the members file is missing, rather than treating everyone as a guest", () => {
		rmSync(membersFile);
		expect(() => open()).toThrow(AccessConfigError);
	});

	it("accepts a members list that holds only the admin", () => {
		writeFileSync(membersFile, `members:\n${ADMIN_ENTRY}`);
		expect(open().view.counts).toEqual({ admins: 1, members: 0, friends: 0 });
	});

	it("fails closed when an admin has no members entry", () => {
		writeFileSync(membersFile, "members: []\n");
		expect(() => open()).toThrow(/admins\[0\] has an id with no entry/);
	});
});

describe("changing a tier", () => {
	it("adds a new person as a quoted ID, leaving comments and other entries alone", async () => {
		const store = open();
		const result = await store.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by);

		expect(result.before).toBeNull();
		expect(result.after).toEqual({
			ids: [`discord:${NEW_ID}`],
			tier: "friend",
			capabilities: [],
			revoked: [],
		});
		const text = read();
		expect(text.startsWith(MEMBERS)).toBe(true);
		expect(text).toContain(`- ids: ["discord:${NEW_ID}"]\n    tier: friend`);
		expect(store.view.discord.get(NEW_ID)).toBe("friend");
		expect(store.view.counts).toEqual({ admins: 1, members: 1, friends: 2 });
	});

	it("adds a person after the admin entry, as a quoted ID", async () => {
		writeFileSync(membersFile, `members:\n${ADMIN_ENTRY}`);
		const store = open();
		await store.apply({ kind: "set-tier", id: NEW_ID, tier: "member", defaultNote: "new" }, by);
		expect(read()).toBe(
			`members:\n${ADMIN_ENTRY}  - ids: ["discord:${NEW_ID}"]\n    tier: member\n    note: new\n`,
		);
		expect(open().view.discord.get(NEW_ID)).toBe("member");
	});

	it("changes only the tier of an existing entry, keeping its note, comments and capabilities", async () => {
		const store = open();
		const result = await store.apply({ kind: "set-tier", id: IDS.member, tier: "friend" }, by);
		expect(result.before?.tier).toBe("member");
		expect(result.after).toMatchObject({ tier: "friend", note: "paid yearly" });
		expect(read()).toBe(MEMBERS.replace("tier: member", "tier: friend"));
		expect(store.view.records.get(IDS.member)?.capabilities).toEqual(["front-door"]);
	});

	it("never replaces a note with the default one", async () => {
		const store = open();
		const result = await store.apply(
			{ kind: "set-tier", id: IDS.member, tier: "friend", defaultNote: "someone_h" },
			by,
		);
		expect(result.after.note).toBe("paid yearly");
		expect(read()).not.toContain("someone_h");
	});

	it("writes the default note to an entry that has none, even at the same tier", async () => {
		writeFileSync(
			membersFile,
			`members:\n${ADMIN_ENTRY}  - ids: ["discord:${NEW_ID}"]\n    tier: member\n`,
		);
		const store = open();
		await store.apply(
			{ kind: "set-tier", id: NEW_ID, tier: "member", defaultNote: "someone_h" },
			by,
		);
		expect(read()).toContain(`tier: member\n    note: someone_h\n`);
	});

	it("keeps a note written by hand since the store last read the file", async () => {
		writeFileSync(
			membersFile,
			`members:\n${ADMIN_ENTRY}  - ids: ["discord:${NEW_ID}"]\n    tier: friend\n`,
		);
		const store = open();
		expect(store.view.records.get(NEW_ID)?.note).toBeUndefined();
		writeFileSync(
			membersFile,
			`members:\n${ADMIN_ENTRY}  - ids: ["discord:${NEW_ID}"]\n    tier: friend\n    note: written by hand\n`,
		);
		await store.apply(
			{ kind: "set-tier", id: NEW_ID, tier: "member", defaultNote: "someone_h" },
			by,
		);
		expect(read()).toContain("note: written by hand");
		expect(read()).not.toContain("someone_h");
		expect(store.view.records.get(NEW_ID)?.note).toBe("written by hand");
	});

	it("marks someone as a guest without deleting their entry or capabilities", async () => {
		const store = open();
		await store.apply({ kind: "set-tier", id: IDS.member, tier: "guest" }, by);
		expect(store.view.discord.has(IDS.member)).toBe(false);
		expect(store.view.records.get(IDS.member)).toMatchObject({
			tier: "guest",
			capabilities: ["front-door"],
		});
		expect(store.view.counts).toEqual({ admins: 1, members: 0, friends: 1 });
		expect(open().view.discord.has(IDS.member)).toBe(false);
	});

	it("does nothing, and doesn't write, when nothing would change", async () => {
		const store = open();
		const result = await store.apply({ kind: "set-tier", id: IDS.member, tier: "member" }, by);
		expect(result.before).toEqual(result.after);
		expect(existsSync(`${membersFile}.bak`)).toBe(false);
		expect(entries("access.changed")).toHaveLength(0);
	});

	it("lets an admin's members entry hold capabilities, though not change their level", async () => {
		const store = open();
		const result = await store.apply(
			{ kind: "set-capabilities", id: IDS.admin, capabilities: ["front-door"] },
			by,
		);
		expect(result.after).toMatchObject({
			tier: "friend",
			note: "Ada",
			capabilities: ["front-door"],
		});
		expect(store.view.discord.get(IDS.admin)).toBe("admin");
		expect(open().view.records.get(IDS.admin)?.capabilities).toEqual(["front-door"]);
	});

	it("refuses to touch an admin: admins come only from admins.yaml", async () => {
		const store = open();
		await expect(
			store.apply({ kind: "set-tier", id: IDS.admin, tier: "friend" }, by),
		).rejects.toThrow(/admins\.yaml/);
		expect(read()).toBe(MEMBERS);
	});

	it.each(["abc", "", "123", "1000000000000000010000"])("refuses the invalid ID %j", async (id) => {
		await expect(open().apply({ kind: "set-tier", id, tier: "member" }, by)).rejects.toThrow(
			/valid user ID/,
		);
	});
});

describe("changing capabilities", () => {
	it("replaces the list, keeping everything else", async () => {
		const store = open();
		const result = await store.apply(
			{ kind: "set-capabilities", id: IDS.friend, capabilities: ["front-door", "workshop"] },
			by,
		);
		expect(result.after.capabilities).toEqual(["front-door", "workshop"]);
		expect(read()).toContain(
			`tier: friend\n    capabilities:\n      - front-door\n      - workshop\n`,
		);
		expect(store.view.records.get(IDS.friend)?.capabilities).toEqual(["front-door", "workshop"]);
	});

	it("removes the key when the list is emptied", async () => {
		const store = open();
		await store.apply({ kind: "set-capabilities", id: IDS.member, capabilities: [] }, by);
		expect(read()).not.toContain("capabilities");
		expect(read()).toContain("note: paid yearly # keep this");
	});

	it("does nothing, and doesn't write, when the capabilities already match", async () => {
		const store = open();
		const result = await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["front-door"] },
			by,
		);
		expect(result.before).toEqual(result.after);
		expect(existsSync(`${membersFile}.bak`)).toBe(false);
		expect(entries("access.changed")).toHaveLength(0);
	});

	it("does not notify when granting a capability they already have", async () => {
		const notify = vi.fn();
		const store = FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			notify: { notify },
		});
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["front-door"] },
			by,
		);
		expect(notify).not.toHaveBeenCalled();
	});

	it("does not notify when revoking a capability they do not hold", async () => {
		const notify = vi.fn();
		const store = FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			notify: { notify },
		});
		await store.apply({ kind: "set-capabilities", id: IDS.friend, capabilities: [] }, by);
		expect(notify).not.toHaveBeenCalled();
	});

	it("notifies on a real grant or revoke, not on a no-op or a tier change", async () => {
		const calls: {
			userId: string;
			before: readonly string[];
			after: readonly string[];
		}[] = [];
		const store = FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			notify: {
				notify: async (userId, before, after) => {
					calls.push({ userId, before, after });
				},
			},
		});

		await store.apply(
			{ kind: "set-capabilities", id: IDS.friend, capabilities: ["front-door"] },
			by,
		);
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["front-door"] },
			by,
		);
		await store.apply({ kind: "set-tier", id: IDS.member, tier: "friend" }, by);
		await store.apply({ kind: "set-capabilities", id: IDS.friend, capabilities: [] }, by);

		expect(calls).toEqual([
			{ userId: IDS.friend, before: [], after: ["front-door"] },
			{ userId: IDS.friend, before: ["front-door"], after: [] },
		]);
	});

	it("still applies the change when notify throws", async () => {
		const store = FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			notify: {
				notify: async () => {
					throw new Error("they have DMs from server members closed");
				},
			},
		});
		const result = await store.apply(
			{ kind: "set-capabilities", id: IDS.friend, capabilities: ["front-door"] },
			by,
		);
		expect(result.after.capabilities).toEqual(["front-door"]);
		expect(open().view.records.get(IDS.friend)?.capabilities).toEqual(["front-door"]);
		expect(entries("capability.dm_failed")[0]?.obj).toMatchObject({
			user: `discord:${IDS.admin}`,
			target: `discord:${IDS.friend}`,
		});
	});

	it("needs an existing entry: a person must have a tier first", async () => {
		await expect(
			open().apply({ kind: "set-capabilities", id: NEW_ID, capabilities: ["front-door"] }, by),
		).rejects.toThrow(/Set their tier first/);
	});

	it.each([
		[["Bad Name"], /lowercase words/],
		[["x".repeat(40)], /lowercase words/],
		[["a", "a"], /valid list/],
		[Array.from({ length: 51 }, (_, i) => `c${i}`), /valid list/],
	])("refuses invalid capabilities %j", async (capabilities, message) => {
		await expect(
			open().apply({ kind: "set-capabilities", id: IDS.member, capabilities }, by),
		).rejects.toThrow(message);
		expect(read()).toBe(MEMBERS);
	});
});

describe("revoking what a level gives", () => {
	const LEVEL = `tiers:\n  member:\n    capabilities: [workshop]\n${MEMBERS}`;

	it("writes and clears the revoked list, keeping the capabilities", async () => {
		const store = open();
		await store.apply(
			{
				kind: "set-capabilities",
				id: IDS.member,
				capabilities: ["front-door"],
				revoked: ["workshop"],
			},
			by,
		);
		expect(read()).toContain(
			"    capabilities:\n      - front-door\n    revoked:\n      - workshop\n",
		);
		expect(store.view.records.get(IDS.member)?.revoked).toEqual(["workshop"]);
		expect(entries("access.changed")[0]?.obj).toMatchObject({
			before: { capabilities: ["front-door"], revoked: [] },
			after: { capabilities: ["front-door"], revoked: ["workshop"] },
		});
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["front-door"], revoked: [] },
			by,
		);
		expect(read()).toBe(MEMBERS);
	});

	it("keeps the revoked list when a change leaves it out", async () => {
		const store = open();
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: [], revoked: ["workshop"] },
			by,
		);
		await store.apply({ kind: "set-capabilities", id: IDS.member, capabilities: ["a"] }, by);
		await store.apply({ kind: "set-tier", id: IDS.member, tier: "friend" }, by);
		expect(store.view.records.get(IDS.member)?.revoked).toEqual(["workshop"]);
	});

	it("does nothing when both lists already match", async () => {
		const store = open();
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["front-door"], revoked: [] },
			by,
		);
		expect(entries("access.changed")).toHaveLength(0);
		expect(existsSync(`${membersFile}.bak`)).toBe(false);
	});

	it("notifies with what they actually hold, counting their level", async () => {
		writeFileSync(membersFile, LEVEL);
		const notify = vi.fn();
		const store = FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			notify: { notify },
		});
		await store.apply(
			{
				kind: "set-capabilities",
				id: IDS.member,
				capabilities: ["front-door"],
				revoked: ["workshop"],
			},
			by,
		);
		expect(notify).toHaveBeenLastCalledWith(
			IDS.member,
			["front-door", "workshop"],
			["front-door"],
			by,
		);
		// A grant the level already gives changes nothing they hold, so it sends nothing.
		notify.mockClear();
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: [], revoked: [] },
			by,
		);
		await store.apply({ kind: "set-capabilities", id: IDS.member, capabilities: ["workshop"] }, by);
		expect(notify).toHaveBeenCalledTimes(2);
		expect(notify.mock.calls[1]?.[1]).toEqual(["workshop"]);
		expect(notify.mock.calls[1]?.[2]).toEqual(["workshop"]);
	});

	it.each([
		[["Bad Name"], /lowercase words/],
		[["a", "a"], /valid list/],
	])("refuses an invalid revoked list %j", async (revoked, message) => {
		await expect(
			open().apply({ kind: "set-capabilities", id: IDS.member, capabilities: [], revoked }, by),
		).rejects.toThrow(message);
		expect(read()).toBe(MEMBERS);
	});

	it("applies grant and revoke to the file just read, keeping a hand-edited revocation", async () => {
		writeFileSync(membersFile, LEVEL);
		const store = open();
		writeFileSync(
			membersFile,
			LEVEL.replace(
				"      - front-door\n",
				"      - front-door\n    revoked:\n      - ha-lights\n",
			),
		);
		await store.apply({ kind: "set-capabilities", id: IDS.member, grant: ["back-door"] }, by);
		expect(store.view.records.get(IDS.member)).toMatchObject({
			capabilities: ["front-door", "back-door"],
			revoked: ["ha-lights"],
		});
		await store.apply({ kind: "set-capabilities", id: IDS.member, revoke: ["workshop"] }, by);
		expect(store.view.records.get(IDS.member)?.revoked).toEqual(["ha-lights", "workshop"]);
		expect(open().view.records.get(IDS.member)?.revoked).toEqual(["ha-lights", "workshop"]);
	});

	it("lifts a revocation with grant against the file, without adding an own grant the level gives", async () => {
		writeFileSync(
			membersFile,
			LEVEL.replace("      - front-door\n", "      - front-door\n    revoked:\n      - workshop\n"),
		);
		const store = open();
		await store.apply({ kind: "set-capabilities", id: IDS.member, grant: ["workshop"] }, by);
		expect(store.view.records.get(IDS.member)).toMatchObject({
			capabilities: ["front-door"],
			revoked: [],
		});
	});

	it("refuses mixing a full replace with grant or revoke", async () => {
		await expect(
			open().apply(
				{ kind: "set-capabilities", id: IDS.member, capabilities: ["a"], grant: ["b"] },
				by,
			),
		).rejects.toThrow(/valid list/);
		expect(read()).toBe(MEMBERS);
	});
});

describe("safe writes", () => {
	it("keeps the previous version as .bak on every write", async () => {
		const store = open();
		await store.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by);
		expect(readFileSync(`${membersFile}.bak`, "utf8")).toBe(MEMBERS);
		const afterFirst = read();
		await store.apply({ kind: "set-tier", id: NEW_ID, tier: "member" }, by);
		expect(readFileSync(`${membersFile}.bak`, "utf8")).toBe(afterFirst);
	});

	it("leaves no temp files behind", async () => {
		await open().apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by);
		expect(readdirSync(dir).sort()).toEqual(["admins.yaml", "members.yaml", "members.yaml.bak"]);
	});

	it("keeps the file's permissions", async () => {
		chmodSync(membersFile, 0o600);
		await open().apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by);
		expect(statSync(membersFile).mode & 0o777).toBe(0o600);
	});

	it("keeps a hand edit made while the bot runs", async () => {
		const store = open();
		const edited = `${MEMBERS}\n  - ids: ["discord:${IDS.guest}"]\n    tier: friend\n    note: added by hand\n`;
		writeFileSync(membersFile, edited);
		await store.apply({ kind: "set-tier", id: NEW_ID, tier: "member" }, by);
		expect(read()).toContain("added by hand");
		expect(store.view.discord.get(IDS.guest)).toBe("friend");
		expect(store.view.discord.get(NEW_ID)).toBe("member");
	});

	it("can't lose an update when changes are made at the same time", async () => {
		const store = open();
		const ids = Array.from(
			{ length: 10 },
			(_, i) => `1000000000000001${String(i).padStart(2, "0")}`,
		);
		await Promise.all(ids.map((id) => store.apply({ kind: "set-tier", id, tier: "friend" }, by)));
		for (const id of ids) expect(store.view.discord.get(id)).toBe("friend");
		expect(open().view.counts.friends).toBe(11);
	});

	it("refuses a file that was broken by hand, and changes nothing", async () => {
		const store = open();
		const broken = `members:\n  - ids: ["discord:${IDS.member}"]\n    tier: nonsense\n`;
		writeFileSync(membersFile, broken);
		const before = store.view;
		await expect(store.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by)).rejects.toThrow(
			/\/admin → Reload the access lists/,
		);
		expect(read()).toBe(broken);
		expect(store.view).toBe(before);
		expect(existsSync(`${membersFile}.bak`)).toBe(false);
	});

	it.each([
		[
			"an id in two entries",
			`members:\n  - ids: ["discord:${IDS.member}"]\n    tier: member\n  - ids: ["discord:${IDS.member}"]\n    tier: friend\n${ADMIN_ENTRY}`,
		],
		["an admin with no entry", `members:\n  - ids: ["discord:${IDS.member}"]\n    tier: member\n`],
	])("refuses a file that fails the cross-checks (%s), and changes nothing", async (_, broken) => {
		const store = open();
		writeFileSync(membersFile, broken);
		const before = store.view;
		for (const change of [
			{ kind: "set-tier", id: NEW_ID, tier: "friend" },
			{ kind: "set-tier", id: IDS.member, tier: "friend" },
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["back-door"] },
		] as const) {
			const error = await store.apply(change, by).catch((e: unknown) => e as Error);
			expect(error).toBeInstanceOf(AccessStoreError);
			expect((error as Error).message).toMatch(/invalid.*\/admin → Reload the access lists/s);
			expect((error as Error).message).not.toContain(IDS.member);
		}
		expect(read()).toBe(broken);
		expect(store.view).toBe(before);
		expect(existsSync(`${membersFile}.bak`)).toBe(false);
		expect(entries("access.changed")).toHaveLength(0);
		expect(entries("access.file_invalid").length).toBeGreaterThan(0);
	});

	it("reports an unreadable file clearly, without its path", async () => {
		const store = open();
		rmSync(membersFile);
		const error = await store
			.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by)
			.catch((e: unknown) => e as Error);
		expect(error).toBeInstanceOf(AccessStoreError);
		expect((error as Error).message).not.toContain(dir);
	});

	describe("when saving fails", () => {
		const boom = new Error(`disk full for ${IDS.member}`);

		it.each([
			[
				"writing the temp file",
				{
					writeTemp: () => {
						throw boom;
					},
				},
			],
			[
				"backing up",
				{
					copy: () => {
						throw boom;
					},
				},
			],
			[
				"renaming",
				{
					rename: () => {
						throw boom;
					},
				},
			],
		])("leaves the file and the view unchanged when %s fails", async (_label, failing) => {
			const store = open({ ...nodeFileOps, ...failing });
			const before = store.view;
			const error = await store
				.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by)
				.catch((e: unknown) => e as Error);

			expect(error).toBeInstanceOf(AccessStoreError);
			expect((error as Error).message).toBe("Couldn't save the change, so nothing was changed.");
			expect((error as Error).message).not.toContain(IDS.member);
			expect(read()).toBe(MEMBERS);
			expect(store.view).toBe(before);
			expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
			expect(reporter.captureBackground).toHaveBeenCalledWith(boom, "access-store");
			expect(entries("access.changed")).toHaveLength(0);
			expect(reporter.breadcrumb).not.toHaveBeenCalled();
		});

		it("still reports the failure when the temp file can't be removed either", async () => {
			const store = open({
				...nodeFileOps,
				rename: () => {
					throw boom;
				},
				remove: () => {
					throw new Error("gone");
				},
			});
			await expect(
				store.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by),
			).rejects.toThrow(/nothing was changed/);
		});

		it("refuses to overwrite a hand edit made just before the rename", async () => {
			const handEdit = `${MEMBERS}# edited meanwhile\n`;
			const store = open({
				...nodeFileOps,
				writeTemp(path, data, mode) {
					nodeFileOps.writeTemp(path, data, mode);
					writeFileSync(membersFile, handEdit);
				},
			});
			await expect(
				store.apply({ kind: "set-tier", id: NEW_ID, tier: "friend" }, by),
			).rejects.toThrow(/changed while I was saving/);
			expect(read()).toBe(handEdit);
			expect(store.view.discord.has(NEW_ID)).toBe(false);
			expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
			expect(reporter.captureBackground).not.toHaveBeenCalled();
		});
	});
});

describe("audit", () => {
	it("logs who did it, to whom, and before and after, but never the note", async () => {
		writeFileSync(membersFile, MEMBERS.replace("    note: paid yearly # keep this\n", ""));
		const store = open();
		await store.apply(
			{ kind: "set-tier", id: IDS.member, tier: "friend", defaultNote: "secret note" },
			by,
		);
		expect(read()).toContain("note: secret note");

		const [entry] = entries("access.changed");
		expect(entry?.level).toBe("info");
		expect(entry?.obj).toMatchObject({
			kind: "set-tier",
			user: `discord:${IDS.admin}`,
			userName: "Ada Lovelace",
			userHandle: "ada_l",
			target: `discord:${IDS.member}`,
			before: { tier: "member", capabilities: ["front-door"] },
			after: { tier: "friend", capabilities: ["front-door"] },
		});
		expect(JSON.stringify(logs)).not.toContain("secret note");
		expect(JSON.stringify(logs)).not.toContain("paid yearly");
	});

	it("logs a new person's before as null", async () => {
		await open().apply({ kind: "set-tier", id: NEW_ID, tier: "member" }, by);
		expect(entries("access.changed")[0]?.obj).toMatchObject({ before: null });
	});

	it("leaves a Sentry breadcrumb with IDs and tiers", async () => {
		await open().apply({ kind: "set-capabilities", id: IDS.member, capabilities: ["a", "b"] }, by);
		expect(reporter.breadcrumb).toHaveBeenCalledWith("access", "set-capabilities", {
			actor: `discord:${IDS.admin}`,
			target: `discord:${IDS.member}`,
			before: "member",
			after: "member",
			capabilities: "a,b",
			revoked: "",
		});
	});

	it("logs the reason when one is given, and refuses one that is too long", async () => {
		const store = open();
		await store.apply({ kind: "set-tier", id: NEW_ID, tier: "member", reason: "paid cash" }, by);
		expect(entries("access.changed")[0]?.obj).toMatchObject({ reason: "paid cash" });
		await expect(
			store.apply(
				{ kind: "set-tier", id: IDS.friend, tier: "member", reason: "x".repeat(201) },
				by,
			),
		).rejects.toThrow(/at most 200 characters/);
		expect(store.view.discord.get(IDS.friend)).toBe("friend");
	});

	it("doesn't audit a change that was refused", async () => {
		await open()
			.apply({ kind: "set-tier", id: IDS.admin, tier: "friend" }, by)
			.catch(() => {});
		expect(entries("access.changed")).toHaveLength(0);
	});
});

describe("reload", () => {
	it("picks up hand edits, including new admins, and reports the counts", async () => {
		const store = open();
		writeFileSync(join(dir, "admins.yaml"), `${ADMINS}  - ids: ["discord:${IDS.guest}"]\n`);
		writeFileSync(
			membersFile,
			`members:\n${ADMIN_ENTRY}  - ids: ["discord:${IDS.guest}"]\n    tier: friend\n`,
		);

		const result = await store.reload(by);

		expect(result.before).toEqual({ admins: 1, members: 1, friends: 1 });
		expect(result.after).toEqual({ admins: 2, members: 0, friends: 0 });
		expect(store.view.discord.get(IDS.guest)).toBe("admin");
		expect(store.view.discord.has(IDS.member)).toBe(false);
		expect(entries("access.reloaded")[0]?.obj).toMatchObject({
			user: `discord:${IDS.admin}`,
			after: { admins: 2 },
		});
		expect(reporter.breadcrumb).toHaveBeenCalledWith("access", "reloaded", {
			actor: `discord:${IDS.admin}`,
		});
	});

	it("keeps the current data when the files are now invalid, and says why", async () => {
		const store = open();
		const before = store.view;
		writeFileSync(
			membersFile,
			`members:\n  - ids: ["discord:${IDS.member}"]\n    tier: nonsense\n`,
		);

		const error = await store.reload(by).catch((e: unknown) => e as Error);

		expect(error).toBeInstanceOf(AccessStoreError);
		expect((error as Error).message).toMatch(/keeping the current data/);
		expect((error as Error).message).toMatch(/members\[0\]\.tier/);
		expect((error as Error).message).not.toContain(IDS.member);
		expect(store.view).toBe(before);
		expect(entries("access.reload_failed")).toHaveLength(1);
	});

	it("keeps the current data when a file is missing", async () => {
		const store = open();
		rmSync(membersFile);
		await expect(store.reload(by)).rejects.toThrow(/keeping the current data/);
		expect(store.view.discord.get(IDS.member)).toBe("member");
	});

	it("lets the next change use an admin added by reload", async () => {
		const store = open();
		writeFileSync(join(dir, "admins.yaml"), `${ADMINS}  - ids: ["discord:${IDS.guest}"]\n`);
		writeFileSync(membersFile, `${MEMBERS}  - ids: ["discord:${IDS.guest}"]\n    tier: friend\n`);
		await store.reload(by);
		await expect(
			store.apply({ kind: "set-tier", id: IDS.guest, tier: "friend" }, by),
		).rejects.toThrow(/admins\.yaml/);
	});
});

describe("a person with several ids", () => {
	const SECOND = "100000000000000070";
	const OTHER = "100000000000000071";
	const shared = `members:
${ADMIN_ENTRY}  - ids: ["discord:${IDS.member}", "discord:${SECOND}"]
    tier: member
    note: two accounts
  - ids: ["discord:${OTHER}"]
    tier: friend
`;

	beforeEach(() => writeFileSync(membersFile, shared));

	it("changes the one shared entry whichever of their ids is used, and adds nothing", async () => {
		const store = open();
		const result = await store.apply({ kind: "set-tier", id: SECOND, tier: "friend" }, by);
		expect(result.before?.ids).toEqual([`discord:${IDS.member}`, `discord:${SECOND}`]);
		expect(read()).toBe(shared.replace("tier: member", "tier: friend"));
		expect(store.view.discord.get(IDS.member)).toBe("friend");
		expect(store.view.discord.get(SECOND)).toBe("friend");
		expect(store.view.records.get(IDS.member)).toBe(store.view.records.get(SECOND));
	});

	it("shares capabilities between their ids", async () => {
		const store = open();
		await store.apply(
			{ kind: "set-capabilities", id: IDS.member, capabilities: ["front-door"] },
			by,
		);
		expect(store.view.records.get(SECOND)?.capabilities).toEqual(["front-door"]);
		expect(open().view.records.get(SECOND)?.capabilities).toEqual(["front-door"]);
	});

	it("doesn't treat a second id as a new person", async () => {
		const store = open();
		const result = await store.apply({ kind: "set-tier", id: SECOND, tier: "member" }, by);
		expect(result.before).toEqual(result.after);
		expect(existsSync(`${membersFile}.bak`)).toBe(false);
	});

	it("refuses to change the level through another id of an admin", async () => {
		writeFileSync(
			join(dir, "admins.yaml"),
			`admins:\n  - ids: ["discord:${IDS.member}"]\n  - ids: ["discord:${IDS.admin}"]\n`,
		);
		const store = open();
		expect(store.view.discord.get(IDS.member)).toBe("admin");
		await expect(store.apply({ kind: "set-tier", id: SECOND, tier: "guest" }, by)).rejects.toThrow(
			/admins\.yaml/,
		);
		expect(read()).toBe(shared);
	});

	it("still lets an admin's other id hold capabilities", async () => {
		writeFileSync(
			join(dir, "admins.yaml"),
			`admins:\n  - ids: ["discord:${IDS.member}"]\n  - ids: ["discord:${IDS.admin}"]\n`,
		);
		const store = open();
		await store.apply({ kind: "set-capabilities", id: SECOND, capabilities: ["front-door"] }, by);
		expect(store.view.records.get(IDS.member)?.capabilities).toEqual(["front-door"]);
	});
});

describe("changing a level's capabilities", () => {
	it("adds a tiers section, leaving the members and their comments alone", async () => {
		const store = open();
		const result = await store.setTierCapabilities(
			{ tier: "member", capabilities: ["ha-lights"] },
			by,
		);
		expect(result).toEqual({ before: [], after: ["ha-lights"] });
		expect(read()).toContain("tiers:\n  member:\n    capabilities:\n      - ha-lights\n");
		expect(read()).toContain("note: paid yearly # keep this");
		expect(store.view.tierCapabilities).toEqual({ friend: [], member: ["ha-lights"] });
		expect(store.view.records.get(IDS.member)?.capabilities).toEqual(["front-door"]);
		expect(existsSync(`${membersFile}.bak`)).toBe(true);
	});

	it("replaces one level's list and keeps the other's", async () => {
		writeFileSync(
			membersFile,
			`tiers:\n  # everyone\n  friend:\n    capabilities: [workshop]\n  member:\n    capabilities: [ha-lights]\n${MEMBERS}`,
		);
		const store = open();
		await store.setTierCapabilities(
			{ tier: "member", capabilities: ["ha-lights", "ha-switches"] },
			by,
		);
		expect(store.view.tierCapabilities).toEqual({
			friend: ["workshop"],
			member: ["ha-lights", "ha-switches"],
		});
		expect(read()).toContain("# everyone");
	});

	it("removes what is left empty", async () => {
		writeFileSync(
			membersFile,
			`tiers:\n  friend:\n    capabilities: [workshop]\n  member:\n    capabilities: [ha-lights]\n${MEMBERS}`,
		);
		const store = open();
		await store.setTierCapabilities({ tier: "member", capabilities: [] }, by);
		expect(read()).toBe(`tiers:\n  friend:\n    capabilities: [workshop]\n${MEMBERS}`);
		await store.setTierCapabilities({ tier: "friend", capabilities: [] }, by);
		expect(read()).not.toContain("tiers");
		expect(read()).toContain("# Paying members.");
		expect(store.view.tierCapabilities).toEqual({ friend: [], member: [] });
	});

	it("does nothing, and doesn't write, when the list already matches", async () => {
		const store = open();
		const before = store.view;
		const result = await store.setTierCapabilities({ tier: "friend", capabilities: [] }, by);
		expect(result).toEqual({ before: [], after: [] });
		expect(read()).toBe(MEMBERS);
		expect(store.view).toBe(before);
		expect(entries("access.changed")).toHaveLength(0);
	});

	it("refuses the guest and admin levels, bad names and a long reason, and changes nothing", async () => {
		const store = open();
		for (const change of [
			{ tier: "guest" as never, capabilities: ["a"] },
			{ tier: "admin" as never, capabilities: ["a"] },
			{ tier: "member", capabilities: ["Bad Name"] },
			{ tier: "member", capabilities: ["a", "a"] },
			{ tier: "member", capabilities: ["a"], reason: "x".repeat(201) },
		] as const) {
			await expect(store.setTierCapabilities(change, by)).rejects.toThrow(AccessStoreError);
		}
		expect(read()).toBe(MEMBERS);
		expect(entries("access.changed")).toHaveLength(0);
	});

	it("refuses a file that was broken by hand", async () => {
		const store = open();
		const broken = `members:\n  - ids: ["discord:${IDS.member}"]\n    tier: nonsense\n`;
		writeFileSync(membersFile, broken);
		await expect(
			store.setTierCapabilities({ tier: "member", capabilities: ["a"] }, by),
		).rejects.toThrow(/\/admin → Reload the access lists/);
		expect(read()).toBe(broken);
	});

	it("audits who changed which level, before and after, and DMs nobody", async () => {
		const notify = vi.fn();
		const store = FileAccessStore.open({
			paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
			logger: logger(),
			reporter,
			notify: { notify },
		});
		await store.setTierCapabilities(
			{ tier: "friend", capabilities: ["workshop"], reason: "open day" },
			by,
		);
		expect(entries("access.changed")).toEqual([
			{
				level: "info",
				obj: {
					event: "access.changed",
					user: `discord:${IDS.admin}`,
					userName: "Ada Lovelace",
					userHandle: "ada_l",
					kind: "set-tier-capabilities",
					target: "tier:friend",
					before: { capabilities: [] },
					after: { capabilities: ["workshop"] },
					reason: "open day",
				},
			},
		]);
		expect(reporter.breadcrumb).toHaveBeenCalledWith("access", "set-tier-capabilities", {
			actor: `discord:${IDS.admin}`,
			target: "tier:friend",
			capabilities: "workshop",
		});
		expect(notify).not.toHaveBeenCalled();
	});
});
