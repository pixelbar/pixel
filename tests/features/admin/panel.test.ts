import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnouncementRoutes } from "../../../src/core/announcement-routes.ts";
import { CapabilityRegistry } from "../../../src/core/capabilities.ts";
import type { ChannelPosts } from "../../../src/core/channel-posts.ts";
import type { ResolvedChannel, ResolvedUser } from "../../../src/core/command.ts";
import { type ActionOutcome, Dispatcher, MESSAGES } from "../../../src/core/dispatcher.ts";
import { Home } from "../../../src/core/home.ts";
import { IdentityService } from "../../../src/core/identity.ts";
import { silentLogger } from "../../../src/core/logger.ts";
import type { DoorSystem } from "../../../src/core/ports/door-system.ts";
import { nullErrorReporter } from "../../../src/core/ports/error-reporter.ts";
import { RateLimiter } from "../../../src/core/rate-limit.ts";
import { CommandRegistry } from "../../../src/core/registry.ts";
import type { Reply } from "../../../src/core/reply.ts";
import { RoleMirror } from "../../../src/core/role-mirror.ts";
import { type Control, type Form, UI_LIMITS } from "../../../src/core/ui.ts";
import { createAdminFeature } from "../../../src/features/admin/index.ts";
import { ADMIN_ACTIONS } from "../../../src/features/admin/panel.ts";
import { ConfigTierSource } from "../../../src/services/access-config.ts";
import { FileAccessStore } from "../../../src/services/access-store.ts";
import { DoorbellSettings } from "../../../src/services/doorbell-settings.ts";
import { HomeDeviceStore } from "../../../src/services/home-devices.ts";
import { KindSwitch } from "../../../src/services/kind-switch.ts";
import { actor, IDS } from "../../../src/testing/fixtures.ts";
import { inMemoryParking } from "../../../src/testing/parking.ts";

const NOW = new Date("2030-01-01T10:00:00Z");
const ADMINS = `admins:\n  - ids: ["discord:${IDS.admin}"]\n`;
const MEMBERS = `members:
  - ids: ["discord:${IDS.member}"]
    tier: member
    capabilities:
      - front-door
  - ids: ["discord:${IDS.friend}"]
    tier: friend
  - ids: ["discord:${IDS.admin}"]
    tier: member
`;
const CAPABILITIES = new CapabilityRegistry([
	{ name: "front-door", description: "Open the front door" },
	{ name: "workshop", description: "Use the workshop" },
]);
const CHANNEL = "100000000000000050";
const GRACE: ResolvedUser = { id: IDS.member, displayName: "Grace", handle: "grace", isBot: false };

let dir: string;
let membersFile: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pixel-admin-panel-"));
	membersFile = join(dir, "members.yaml");
	writeFileSync(join(dir, "admins.yaml"), ADMINS);
	writeFileSync(membersFile, MEMBERS);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fakeOpenr() {
	return {
		status: vi.fn<DoorSystem["status"]>(() => ({ state: "logged-out" })),
		startLogin: vi.fn<DoorSystem["startLogin"]>(async () => ({
			step: "code-sent",
			codeUntil: new Date(NOW.getTime() + 600_000),
		})),
		completeLogin: vi.fn<DoorSystem["completeLogin"]>(async () => ({
			step: "logged-in",
			sessionUntil: new Date(NOW.getTime() + 86_400_000),
		})),
		logout: vi.fn<DoorSystem["logout"]>(async () => {}),
		open: vi.fn<DoorSystem["open"]>(async () => ({ opened: true })),
		doorStatus: vi.fn<DoorSystem["doorStatus"]>(async () => ({
			kind: "ok",
			online: true,
			errors: [],
		})),
	};
}

function setup(
	options: {
		openr?: ReturnType<typeof fakeOpenr>;
		doorbell?: { check?: ChannelPosts["check"] };
	} = {},
) {
	const store = FileAccessStore.open({
		paths: { adminsFile: join(dir, "admins.yaml"), membersFile },
		logger: silentLogger,
		reporter: nullErrorReporter,
	});
	const switches = new KindSwitch({
		file: join(dir, "home-switches.state"),
		logger: silentLogger,
		switchable: ["door"],
	});
	const routes = new AnnouncementRoutes();
	const doorbellSettings = new DoorbellSettings({ logger: silentLogger });
	const doorbellCheck = vi.fn(
		options.doorbell?.check ?? (async () => ({ ok: true as const, name: "doorbell" })),
	);
	const registry = new CommandRegistry({ capabilities: CAPABILITIES });
	registry.register(
		createAdminFeature({
			env: "local",
			directMessages: { send: vi.fn() },
			version: "1",
			startedAt: NOW,
			access: store,
			capabilities: CAPABILITIES,
			roles: new RoleMirror({ logger: silentLogger, reporter: nullErrorReporter }),
			home: new Home({ logger: silentLogger, reporter: nullErrorReporter }),
			homeDevices: HomeDeviceStore.empty(),
			announcementRoutes: routes,
			switches,
			reporter: nullErrorReporter,
			parking: inMemoryParking(),
			openr: { system: options.openr, doors: [], gateDoor: undefined },
			doorbell: {
				settings: doorbellSettings,
				posts: { check: doorbellCheck },
				configured: options.doorbell !== undefined,
			},
			now: () => NOW,
		}),
	);
	const dispatcher = new Dispatcher({
		registry,
		identity: new IdentityService([new ConfigTierSource(store)]),
		rateLimiter: new RateLimiter({ capacity: 1000, refillPerSecond: 0, now: () => 0 }),
		logger: silentLogger,
		reporter: nullErrorReporter,
	});
	const open = async (userId: string = IDS.admin) => {
		const { reply } = await dispatcher.dispatch({
			actor: actor({ userId }),
			command: "admin",
			args: {},
		});
		fits(reply);
		return reply;
	};
	const act = async (
		action: string,
		args: Record<string, string | boolean> = {},
		extra: {
			users?: Record<string, ResolvedUser>;
			channels?: Record<string, ResolvedChannel>;
			userId?: string;
		} = {},
	) => {
		const outcome = await dispatcher.act({
			actor: actor({ userId: extra.userId ?? IDS.admin }),
			action,
			args,
			...(extra.users ? { users: extra.users } : {}),
			...(extra.channels ? { channels: extra.channels } : {}),
		});
		if (outcome.kind === "update") fits(outcome.reply);
		return outcome;
	};
	const click = (reply: Reply, label: string, values: string[] = []) => {
		const control = controlsOf(reply).find((c) =>
			c.kind === "select" ? c.placeholder === label : c.label === label,
		);
		if (!control || control.kind === "link") throw new Error(`no control "${label}"`);
		const args = { ...control.call.args } as Record<string, string | boolean>;
		if (control.kind === "select") args[control.arg] = values.join(", ");
		return act(control.call.action, args);
	};
	const submit = (
		form: Form,
		fields: Record<string, string>,
		extra: Parameters<typeof act>[2] = {},
	) =>
		act(form.submit.action, { ...(form.submit.args as Record<string, string>), ...fields }, extra);
	/** Looks someone up, as the People form does. */
	const person = (user: ResolvedUser) =>
		act(ADMIN_ACTIONS.person, { user: user.id }, { users: { user } });
	return {
		store,
		switches,
		routes,
		doorbellSettings,
		doorbellCheck,
		registry,
		open,
		act,
		click,
		submit,
		person,
	};
}

function fits(reply: Reply) {
	const rows = reply.controls ?? [];
	expect(rows.length).toBeLessThanOrEqual(UI_LIMITS.rows);
	for (const row of rows) {
		expect(row.length).toBeLessThanOrEqual(UI_LIMITS.buttonsPerRow);
		if (row.some((c) => c.kind === "select")) expect(row).toHaveLength(1);
	}
}
const controlsOf = (reply: Reply): Control[] => (reply.controls ?? []).flat();
const labels = (reply: Reply) =>
	controlsOf(reply).map((c) => (c.kind === "select" ? `[${c.placeholder}]` : c.label));
const choicesOf = (reply: Reply, placeholder: string) => {
	const select = controlsOf(reply).find(
		(c) => c.kind === "select" && c.placeholder === placeholder,
	);
	return select?.kind === "select" ? select.options.map((o) => o.value) : [];
};
const replyOf = (outcome: ActionOutcome): Reply => {
	if (outcome.kind !== "update")
		throw new Error(`expected an update, got ${JSON.stringify(outcome)}`);
	return outcome.reply;
};
const formOf = (outcome: ActionOutcome): Form => {
	if (outcome.kind !== "form") throw new Error(`expected a form, got ${JSON.stringify(outcome)}`);
	return outcome.form;
};
const said = (reply: Reply) =>
	[
		reply.text,
		...(reply.embeds ?? []).flatMap((e) => [
			e.title,
			e.description,
			...(e.fields ?? []).map((f) => `${f.name}: ${f.value}`),
		]),
	]
		.filter(Boolean)
		.join("\n");
const section = (t: ReturnType<typeof setup>, name: string) =>
	t.act(ADMIN_ACTIONS.section, { section: name }).then(replyOf);

describe("/admin", () => {
	it("is one admin-only command that opens Pixel's status, with a menu of sections", async () => {
		const t = setup();
		expect((await t.open(IDS.member)).text).toBe(MESSAGES.deniedTier);
		const home = await t.open();
		expect(home.embeds?.[0]?.title).toBe("Pixel status");
		expect(labels(home)).toEqual(["[Go to…]", "Reload the access lists", "Refresh"]);
		const menu = controlsOf(home)[0];
		expect(menu?.kind === "select" && menu.options.map((o) => o.value)).toEqual([
			"parking",
			"people",
			"capabilities",
			"roles",
			"announcements",
			"doors",
		]);
		const withOpenr = await setup({ openr: fakeOpenr() }).open();
		const full = controlsOf(withOpenr)[0];
		expect(full?.kind === "select" && full.options.map((o) => o.value)).toContain("openr");
		const withDoorbell = controlsOf(await setup({ doorbell: {} }).open())[0];
		expect(withDoorbell?.kind === "select" && withDoorbell.options.map((o) => o.value)).toContain(
			"doorbell",
		);
	});

	it("has only admin-only actions, every one of them reachable by name", async () => {
		const t = setup();
		for (const name of Object.values(ADMIN_ACTIONS)) {
			expect(t.registry.action(name)?.definition.access).toEqual({ minTier: "admin" });
		}
		expect(await t.act(ADMIN_ACTIONS.home, {}, { userId: IDS.member })).toEqual({
			kind: "refused",
			reply: { text: MESSAGES.deniedTier, private: true },
		});
	});

	it("reloads the access lists, saying before and after above the status", async () => {
		const t = setup();
		const reply = replyOf(await t.click(await t.open(), "Reload the access lists"));
		expect(reply.text).toContain("Reloaded the access lists.");
		expect(reply.embeds?.[0]?.title).toBe("Pixel status");
	});

	it("opens the parking panel from the menu, with a way back", async () => {
		const t = setup();
		const parking = replyOf(await t.click(await t.open(), "Go to…", ["parking"]));
		expect(parking.embeds?.[0]?.title).toBe("🅿️ Parking spots");
		expect(labels(parking)).toContain("← Admin");
	});
});

describe("people", () => {
	it("restricts a guest by ID and lifts the restriction without changing membership", async () => {
		const t = setup();
		const person = replyOf(await t.person({ ...GRACE, id: IDS.guest }));
		const form = formOf(await t.click(person, "Restrictions…"));
		expect(form.fields.map((f) => f.name)).toEqual(["feature", "duration", "reason"]);
		const saved = replyOf(
			await t.submit(form, { feature: "feedback", duration: "7", reason: "spam" }),
		);
		expect(JSON.stringify(saved)).toContain("Feedback until <t:");
		expect(t.store.view.discord.has(IDS.guest)).toBe(false);
		const lifted = replyOf(await t.submit(form, { feature: "feedback", duration: "lift" }));
		expect(lifted.text).toContain("lifted");
		expect(t.store.view.records.get(IDS.guest)?.restrictions).toBeUndefined();
		expect((await t.submit(form, { feature: "admin", duration: "forever" })).kind).toBe("refused");
	});

	it("looks someone up on a form with a person picker", async () => {
		const t = setup();
		const people = await section(t, "people");
		expect(labels(people)).toEqual(["Look someone up…", "← Admin"]);
		const form = formOf(await t.click(people, "Look someone up…"));
		expect(form.fields).toEqual([expect.objectContaining({ kind: "user", name: "user" })]);
		const panel = replyOf(await t.submit(form, { user: GRACE.id }, { users: { user: GRACE } }));
		expect(panel.embeds?.[0]?.title).toBe("Grace");
		expect(labels(panel)).toEqual([
			"Change level…",
			"Grant every capability…",
			"Sync their Discord roles",
			"Capabilities in detail",
			"Restrictions…",
			"[Grant capabilities…]",
			"[Revoke capabilities…]",
			"← People",
			"Refresh",
		]);
	});

	it("offers an admin no level change, and a bot nothing at all", async () => {
		const t = setup();
		const admin = replyOf(await t.person({ id: IDS.admin, displayName: "Ada", isBot: false }));
		expect(labels(admin)).not.toContain("Change level…");
		const bot = replyOf(
			await t.person({ id: "100000000000000099", displayName: "Bot", isBot: true }),
		);
		expect(labels(bot)).toEqual(["← People"]);
	});

	it("offers a guest no way to grant capabilities, since they'd do nothing", async () => {
		const t = setup();
		const guest = replyOf(
			await t.person({ id: "100000000000000098", displayName: "Gus", isBot: false }),
		);
		expect(labels(guest)).toEqual([
			"Change level…",
			"Sync their Discord roles",
			"Capabilities in detail",
			"Restrictions…",
			"← People",
			"Refresh",
		]);
	});

	it("changes a level on a form filled in with the current one, with a reason", async () => {
		const t = setup();
		const panel = replyOf(await t.person(GRACE));
		const form = formOf(await t.click(panel, "Change level…"));
		const level = form.fields[0];
		expect(level?.kind === "radio" && level.options.find((o) => o.selected)?.value).toBe("member");
		const done = replyOf(await t.submit(form, { level: "friend", reason: "moved away" }));
		expect(done.embeds?.[0]?.title).toBe("Access level changed");
		expect(done.embeds?.[1]?.title).toBe("Grace");
		expect(t.store.view.discord.get(IDS.member)).toBe("friend");
		expect(readFileSync(membersFile, "utf8")).toContain("tier: friend");
	});

	it("grants and revokes the capabilities picked, after asking for a reason", async () => {
		const t = setup();
		const panel = replyOf(await t.person(GRACE));
		const grant = formOf(await t.click(panel, "Grant capabilities…", ["workshop"]));
		expect(grant.title).toBe("Grant workshop");
		expect(grant.fields).toEqual([expect.objectContaining({ name: "reason", required: false })]);
		const granted = replyOf(await t.submit(grant, { reason: "tool induction" }));
		expect(granted.embeds?.[0]?.title).toBe("Capability granted");
		expect(t.store.view.records.get(IDS.member)?.capabilities).toEqual(["front-door", "workshop"]);
		const revoke = formOf(
			await t.click(granted, "Revoke capabilities…", ["front-door", "workshop"]),
		);
		const revoked = replyOf(await t.submit(revoke, {}));
		expect(revoked.embeds?.filter((e) => e.title === "Capability revoked")).toHaveLength(2);
		expect(t.store.view.records.get(IDS.member)?.capabilities).toEqual([]);
	});

	it("revokes what their level gives from them alone, and grants it back", async () => {
		const t = setup();
		await t.store.setTierCapabilities(
			{ tier: "member", capabilities: ["workshop"] },
			actor({ userId: IDS.admin }),
		);
		const panel = replyOf(await t.person(GRACE));
		expect(choicesOf(panel, "Revoke capabilities…")).toEqual(["front-door", "workshop"]);
		expect(labels(panel)).not.toContain("[Grant capabilities…]");
		const revoke = formOf(await t.click(panel, "Revoke capabilities…", ["workshop"]));
		const revoked = replyOf(await t.submit(revoke, { reason: "misused the laser" }));
		expect(said(revoked)).toContain("revoked for them alone");
		expect(said(revoked)).toContain("Revoked: workshop");
		expect(t.store.view.records.get(IDS.member)?.revoked).toEqual(["workshop"]);
		expect(t.store.view.tierCapabilities.member).toEqual(["workshop"]);
		expect(choicesOf(revoked, "Revoke capabilities…")).toEqual(["front-door"]);
		expect(choicesOf(revoked, "Grant capabilities…")).toEqual(["workshop"]);
		const grant = formOf(await t.click(revoked, "Grant capabilities…", ["workshop"]));
		await t.submit(grant, {});
		const record = t.store.view.records.get(IDS.member);
		expect(record?.revoked).toEqual([]);
		expect(record?.capabilities).toEqual(["front-door"]);
	});

	it("grants everything, syncs roles and shows where each capability comes from", async () => {
		const t = setup();
		const panel = replyOf(await t.person(GRACE));
		const everything = formOf(await t.click(panel, "Grant every capability…"));
		await t.submit(everything, {});
		expect(t.store.view.records.get(IDS.member)?.capabilities).toEqual(["front-door", "workshop"]);
		expect(said(replyOf(await t.click(panel, "Sync their Discord roles")))).toContain(
			"Role mirroring isn't configured",
		);
		const detail = replyOf(await t.click(panel, "Capabilities in detail"));
		expect(detail.embeds?.[0]?.fields?.find((f) => f.name === "Capabilities")?.value).toContain(
			"front-door",
		);
		expect(replyOf(await t.click(panel, "Refresh")).embeds?.[0]?.title).toBe("Grace");
	});

	it("shows a refusal privately and leaves the panel alone", async () => {
		const t = setup();
		const outcome = await t.act(ADMIN_ACTIONS.grant, {
			"user-id": "100000000000000077",
			"user-name": "Nobody",
			capability: "workshop",
		});
		expect(outcome).toMatchObject({
			kind: "refused",
			reply: { text: expect.stringContaining("is a guest") },
		});
	});
});

describe("capabilities and levels", () => {
	it("lists every capability, and grants and revokes one for a whole level", async () => {
		const t = setup();
		const caps = await section(t, "capabilities");
		expect(said(caps)).toContain("front-door");
		expect(labels(caps)).toEqual(["What friends get", "What members get", "← Admin"]);
		const friends = replyOf(await t.click(caps, "What friends get"));
		expect(said(friends)).toContain("No capabilities are granted to the friend level.");
		const form = formOf(await t.click(friends, "Grant to every friend and member…", ["workshop"]));
		const granted = replyOf(await t.submit(form, { reason: "open day" }));
		expect(granted.embeds?.[0]?.title).toBe("Capability granted to a level");
		expect(t.store.view.tierCapabilities.friend).toEqual(["workshop"]);
		const members = replyOf(await t.act(ADMIN_ACTIONS.levelCapabilities, { level: "member" }));
		expect(said(members)).toContain("Members also get what friends get: **workshop**.");
		const revoke = formOf(
			await t.click(granted, "Revoke from every friend and member…", ["workshop"]),
		);
		await t.submit(revoke, {});
		expect(t.store.view.tierCapabilities.friend).toEqual([]);
	});
});

describe("roles", () => {
	it("syncs everyone, saying when nothing is mapped", async () => {
		const t = setup();
		const roles = await section(t, "roles");
		expect(labels(roles)).toEqual(["Sync everyone", "← Admin"]);
		expect(said(replyOf(await t.click(roles, "Sync everyone")))).toContain(
			"Role mirroring isn't configured",
		);
	});
});

describe("announcements", () => {
	const general: ResolvedChannel = {
		id: CHANNEL,
		name: "general",
		caller: { canPost: true, canMentionEveryone: false, canCreatePolls: false },
	};

	it("adds a channel on a form, and stops announcing there from a menu", async () => {
		const t = setup();
		t.routes.use({
			list: () => [],
			set: async () => ({ result: "added", saved: true }),
			remove: async () => ({ removed: true, previous: "live", saved: true }),
			listRelease: () => [],
			addRelease: async () => ({ result: "added", saved: true }),
			removeRelease: async () => ({ removed: true, saved: true }),
			listNotifications: () => [
				{ kind: "bot", channelId: undefined },
				{ kind: "parking", channelId: undefined },
				{ kind: "foodAlert", channelId: undefined },
			],
			setNotification: async () => ({ result: "set", saved: true }),
		} as never);
		const announcements = await section(t, "announcements");
		const form = formOf(await t.click(announcements, "Add open/closed…"));
		expect(form.fields.map((f) => [f.kind, f.name])).toEqual([
			["channel", "channel"],
			["radio", "style"],
		]);
		const added = replyOf(
			await t.submit(form, { channel: CHANNEL, style: "live" }, { channels: { channel: general } }),
		);
		expect(added.text).toContain("Open/closed announcements will go to");
		expect(await t.act(ADMIN_ACTIONS.announceRemove, { "channel-id": CHANNEL })).toMatchObject({
			kind: "refused",
		});
		t.routes.use({
			list: () => [{ style: "live", channelId: CHANNEL }],
			set: async () => ({ result: "added", saved: true }),
			remove: async () => ({ removed: true, previous: "live", saved: true }),
			listRelease: () => [],
			addRelease: async () => ({ result: "added", saved: true }),
			removeRelease: async () => ({ removed: true, saved: true }),
			listNotifications: () => [
				{ kind: "bot", channelId: undefined },
				{ kind: "parking", channelId: undefined },
				{ kind: "foodAlert", channelId: undefined },
			],
			setNotification: async () => ({ result: "set", saved: true }),
		} as never);
		const listed = await section(t, "announcements");
		const removed = replyOf(await t.click(listed, "Stop open/closed in…", [CHANNEL]));
		expect(removed.text).toContain("Stopped announcing in");
	});

	it("adds a release channel on a form, and stops posting there from a menu", async () => {
		const t = setup();
		t.routes.use({
			list: () => [],
			set: async () => ({ result: "added", saved: true }),
			remove: async () => ({ removed: true, previous: "live", saved: true }),
			listRelease: () => [],
			addRelease: async () => ({ result: "added", saved: true }),
			removeRelease: async () => ({ removed: true, saved: true }),
			listNotifications: () => [
				{ kind: "bot", channelId: undefined },
				{ kind: "parking", channelId: undefined },
				{ kind: "foodAlert", channelId: undefined },
			],
			setNotification: async () => ({ result: "set", saved: true }),
		} as never);
		const announcements = await section(t, "announcements");
		const form = formOf(await t.click(announcements, "Add a release channel…"));
		expect(form.fields.map((f) => [f.kind, f.name])).toEqual([["channel", "channel"]]);
		const added = replyOf(
			await t.submit(form, { channel: CHANNEL }, { channels: { channel: general } }),
		);
		expect(added.text).toContain("release notes will go to");
		t.routes.use({
			list: () => [],
			set: async () => ({ result: "added", saved: true }),
			remove: async () => ({ removed: true, previous: "live", saved: true }),
			listRelease: () => [{ channelId: CHANNEL }],
			addRelease: async () => ({ result: "added", saved: true }),
			removeRelease: async () => ({ removed: true, saved: true }),
			listNotifications: () => [
				{ kind: "bot", channelId: undefined },
				{ kind: "parking", channelId: undefined },
				{ kind: "foodAlert", channelId: undefined },
			],
			setNotification: async () => ({ result: "set", saved: true }),
		} as never);
		const listed = await section(t, "announcements");
		const removed = replyOf(await t.click(listed, "Stop release notes in…", [CHANNEL]));
		expect(removed.text).toContain("Stopped posting release notes");
	});
});

describe("the doorbell", () => {
	const general: ResolvedChannel = {
		id: CHANNEL,
		name: "general",
		caller: { canPost: true, canMentionEveryone: false, canCreatePolls: false },
	};

	it("sets the channel on a form, checks Pixel can post there, and stops posting", async () => {
		const t = setup({ doorbell: {} });
		const empty = await section(t, "doorbell");
		expect(said(empty)).toContain("No channel is set, so the doorbell isn't posted.");
		expect(labels(empty)).toEqual(["Set the channel…", "← Admin"]);
		const form = formOf(await t.click(empty, "Set the channel…"));
		expect(form.fields.map((f) => [f.kind, f.name])).toEqual([["channel", "channel"]]);
		const set = replyOf(
			await t.submit(form, { channel: CHANNEL }, { channels: { channel: general } }),
		);
		expect(set.text).toContain(`The doorbell will be posted in <#${CHANNEL}>`);
		expect(set.text).toContain("`doorbell`");
		expect(t.doorbellSettings.channelId).toBe(CHANNEL);
		expect(t.doorbellCheck).toHaveBeenCalledWith(
			CHANNEL,
			expect.objectContaining({ kind: "message" }),
		);
		expect(said(set)).toContain(`The doorbell is posted in <#${CHANNEL}>.`);
		expect(labels(set)).toEqual(["Change the channel…", "Stop posting", "← Admin"]);
		// The form opens on the channel that's set.
		expect(formOf(await t.click(set, "Change the channel…")).fields[0]).toMatchObject({
			value: CHANNEL,
		});
		const again = replyOf(
			await t.submit(form, { channel: CHANNEL }, { channels: { channel: general } }),
		);
		expect(again.text).toContain("already posted");
		const cleared = replyOf(await t.click(set, "Stop posting"));
		expect(cleared.text).toContain("isn't posted any more");
		expect(t.doorbellSettings.channelId).toBeUndefined();
		const twice = await t.act(ADMIN_ACTIONS.doorbellClear);
		expect(replyOf(twice).text).toContain("wasn't being posted");
	});

	it("refuses a channel the admin can't post in, or Pixel can't", async () => {
		const t = setup({
			doorbell: {
				check: async () => ({
					ok: false,
					problem: "I'm missing these permissions there: SendMessages",
				}),
			},
		});
		const form = formOf(await t.click(await section(t, "doorbell"), "Set the channel…"));
		const muted = { ...general, caller: { ...general.caller, canPost: false } };
		const refused = await t.submit(form, { channel: CHANNEL }, { channels: { channel: muted } });
		expect(refused.kind).toBe("refused");
		expect("reply" in refused && refused.reply.text).toContain("where you can post yourself");
		const pixel = await t.submit(form, { channel: CHANNEL }, { channels: { channel: general } });
		expect("reply" in pixel && pixel.reply.text).toBe(
			"I can't post the doorbell there: I'm missing these permissions there: SendMessages.",
		);
		expect(t.doorbellSettings.channelId).toBeUndefined();
	});

	it("says when the doorbell isn't connected, with nothing to press", async () => {
		const t = setup();
		const panel = await section(t, "doorbell");
		expect(said(panel)).toContain("The doorbell isn't connected here");
		expect(labels(panel)).toEqual(["← Admin"]);
	});
});

describe("doors and OpenR", () => {
	it("asks before switching door control off, and switches it back on", async () => {
		const t = setup();
		const initial = await section(t, "doors");
		expect(t.switches.isOn("door")).toBe(false);
		const doors = replyOf(await t.click(initial, "Switch door control on"));
		expect(doors.text).toContain("saved this setting");
		const ask = replyOf(await t.click(doors, "Switch door control off…"));
		expect(labels(ask)).toEqual(["Switch it off", "Cancel"]);
		expect(t.switches.isOn("door")).toBe(true);
		const off = replyOf(await t.click(ask, "Switch it off"));
		expect(off.text).toContain("Door control from Pixel is now **off**.");
		expect(t.switches.isOn("door")).toBe(false);
		const on = replyOf(await t.click(off, "Switch door control on"));
		expect(on.text).toContain("now **on**");
		expect(t.switches.isOn("door")).toBe(true);
	});

	it("keeps an unsaved stop visible to admins who reopen the panel", async () => {
		const t = setup();
		const doors = replyOf(await t.click(await section(t, "doors"), "Switch door control on"));
		const ask = replyOf(await t.click(doors, "Switch door control off…"));
		mkdirSync(join(dir, "home-switches.state.tmp"));
		const off = replyOf(await t.click(ask, "Switch it off"));
		expect(off.text).toContain("Shut down Pixel");
		expect(said(await section(t, "doors"))).toContain("off, unsaved");
	});

	it("logs Pixel in to OpenR, takes the code on a form, and asks before logging out", async () => {
		const openr = fakeOpenr();
		const t = setup({ openr });
		const panel = await section(t, "openr");
		expect(labels(panel)).toEqual(["Log in", "Enter the code…", "Log out…", "← Admin", "Refresh"]);
		expect(replyOf(await t.click(panel, "Log in")).text).toContain("OpenR has emailed a code");
		const form = formOf(await t.click(panel, "Enter the code…"));
		expect(replyOf(await t.submit(form, { code: "123456" })).text).toContain("logged in");
		expect(openr.completeLogin).toHaveBeenCalledWith("123456");
		const ask = replyOf(await t.click(panel, "Log out…"));
		expect(labels(ask)).toEqual(["Log out", "Cancel"]);
		await t.click(ask, "Log out");
		expect(openr.logout).toHaveBeenCalledOnce();
	});

	it("shows OpenR as not set up, with nothing to press", async () => {
		const t = setup();
		const panel = await section(t, "openr");
		expect(said(panel)).toContain("OpenR isn't configured here");
		expect(labels(panel)).toEqual(["← Admin", "Refresh"]);
	});
});
