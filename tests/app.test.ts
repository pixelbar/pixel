import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCore } from "../src/app.ts";
import type { Config } from "../src/config.ts";
import { CapabilityError } from "../src/core/capabilities.ts";
import { MESSAGES } from "../src/core/dispatcher.ts";
import { silentLogger } from "../src/core/logger.ts";
import { nullErrorReporter } from "../src/core/ports/error-reporter.ts";
import { DOORBELL_CAPABILITY } from "../src/features/doorbell/index.ts";
import { OPENR_CAPABILITY } from "../src/features/openr/index.ts";
import { PARKING_CAPABILITY } from "../src/features/parking/index.ts";
import { SCHEDULE_CAPABILITY } from "../src/features/schedules/index.ts";
import { SPACESTATE_CAPABILITY } from "../src/features/spacestate/index.ts";
import { runAdmin } from "../src/testing/admin.ts";
import { actor, IDS } from "../src/testing/fixtures.ts";

/** End-to-end through the real wiring: access files → identity → dispatcher → features. */
describe("buildCore", () => {
	let dir: string;
	let config: Config;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pixel-app-"));
		const adminsFile = join(dir, "admins.yaml");
		const membersFile = join(dir, "members.yaml");
		writeFileSync(adminsFile, `admins:\n  - ids: ["discord:${IDS.admin}"]\n`);
		writeFileSync(
			membersFile,
			`members:\n  - ids: ["discord:${IDS.admin}"]\n    tier: member\n  - ids: ["discord:${IDS.member}"]\n    tier: member\n`,
		);
		mkdirSync(join(dir, "content", "info"), { recursive: true });
		writeFileSync(
			join(dir, "content", "info", "membership.md"),
			"---\ntitle: Becoming a member\nsummary: How to join\n---\nEmail the board.\n",
		);
		config = {
			env: "local",
			runtime: "local",
			version: "test",
			commit: undefined,
			branch: undefined,
			gitSha: undefined,
			gitBranch: undefined,
			logLevel: "info",
			access: { adminsFile, membersFile },
			dataDir: join(dir, "data"),
			contentDir: join(dir, "content"),
			homeAssistantDir: "config/home-assistant",
			heartbeatMinutes: 0,
			logDir: undefined,
			timezone: "Europe/Amsterdam",
			healthPort: 0,
			sentryDsn: undefined,
			sentryTracesSampleRate: 1,
			sentryProfileSessionSampleRate: 1,
			spaceApiUrl: "https://spaceapi.example/",
			wikiApiUrl: "https://wiki.example/w/api.php",
			spaceStateApi: undefined,
			openr: undefined,
			pixelPhone: undefined,
			discord: {
				token: "x",
				appId: "100000000000000010",
				guildId: "100000000000000020",
				announcementsChannelId: undefined,
				announce: {
					botChannelId: undefined,
					parkingChannelId: undefined,
					foodAlertChannelId: undefined,
				},
				roles: { member: undefined, friend: undefined },
				roleSync: false,
			},
			homeAssistant: undefined,
			mastodon: undefined,
		};
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("checks guest restrictions on commands, help, forms, suggestions and old attendance buttons", async () => {
		const { access, dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
		const guest = actor({ userId: IDS.guest });
		const admin = actor({ userId: IDS.admin });
		for (const feature of ["feedback", "attendance", "fishbot"] as const)
			await access.apply(
				{ kind: "set-restriction", id: guest.userId, feature, duration: 1 },
				admin,
			);
		const command = { actor: guest, command: "feedback", args: {} };
		expect((await dispatcher.dispatch(command)).reply.text).toBe(MESSAGES.deniedTier);
		expect(JSON.stringify(await dispatcher.prepareForm(command))).toContain(MESSAGES.deniedTier);
		const help = async () =>
			JSON.stringify((await dispatcher.dispatch({ ...command, command: "help" })).reply);
		expect(await help()).not.toContain("/feedback");
		expect(
			await dispatcher.suggest({
				actor: guest,
				command: "fishbot",
				subcommand: "say",
				option: "phrase",
				typed: "fish",
				args: {},
			}),
		).toEqual([]);
		const result = await dispatcher.act({ actor: guest, action: "schedule.attend", args: {} });
		expect(result).toMatchObject({ kind: "refused", reply: { text: MESSAGES.deniedTier } });
		const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_001);
		try {
			expect(await help()).toContain("/feedback");
		} finally {
			now.mockRestore();
		}
	});
	it.each([
		[IDS.admin, true],
		[IDS.member, false],
		[IDS.guest, false],
	])("/admin for %s → allowed=%s", async (userId, allowed) => {
		const { dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
		const result = await dispatcher.dispatch({
			actor: actor({ userId }),
			command: "admin",
			args: {},
		});
		if (allowed) expect(result.reply.embeds?.[0]?.title).toBe("Pixel status");
		else expect(result.reply.text).toBe(MESSAGES.deniedTier);
		expect(result.private).toBe(true);
	});

	it.each([
		{ sync: false, member: "member", pending: false },
		{ sync: true, member: undefined, pending: false },
		{ sync: true, member: "member", pending: true },
	])(
		"protects only mapped changes with inbound sync enabled ($sync, $member)",
		async ({ sync, member, pending }) => {
			config.discord.roleSync = sync;
			config.discord.roles = { member, friend: "friend" };
			const bot = () => buildCore(config, silentLogger, nullErrorReporter);
			const { dispatcher } = bot();
			// No backend yet. A restart can happen before the very first push.
			const target = { id: IDS.member, displayName: "Someone", isBot: false };
			const result = await runAdmin(dispatcher, "set-level", { level: "guest" }, target);
			expect(result.private).toBe(true);
			expect(!!bot().access.view.records.get(IDS.member)?.pendingRoles).toBe(pending);
			if (pending) expect(JSON.stringify(result.reply)).toContain("Role imports are paused");
		},
	);

	it("restores the last door setting after repeated restarts without a shutdown hook", () => {
		const bot = () => buildCore(config, silentLogger, nullErrorReporter);
		const first = bot();
		expect(first.switches.isOn("door")).toBe(false);
		first.switches.set("door", true, `discord:${IDS.admin}`);
		expect(bot().switches.isOn("door")).toBe(true);
		const restarted = bot();
		expect(restarted.switches.isOn("door")).toBe(true);
		restarted.switches.set("door", false, `discord:${IDS.admin}`);
		expect(bot().switches.isOn("door")).toBe(false);
	});

	it("/whoami resolves tiers from the access files", async () => {
		const { dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
		const result = await dispatcher.dispatch({
			actor: actor({ userId: IDS.member }),
			command: "whoami",
			args: {},
		});
		expect(result.reply.embeds?.[0]?.fields?.[0]?.value).toBe("Pixelbar member");
	});

	it("/status shows a placeholder, then the live SpaceAPI state, for guests", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(
			async () => new Response(JSON.stringify({ state: { open: true } })),
		);
		const { dispatcher } = buildCore(config, silentLogger, nullErrorReporter, { fetch });
		const onPending = vi.fn(async () => {});
		const result = await dispatcher.dispatch(
			{ actor: actor({ userId: IDS.guest }), command: "status", args: {} },
			{ onPending },
		);
		expect(onPending).toHaveBeenCalledWith(
			expect.objectContaining({
				reply: { embeds: [expect.objectContaining({ title: "Checking…" })] },
				private: false,
			}),
		);
		expect(fetch).toHaveBeenCalledWith("https://spaceapi.example/", expect.anything());
		expect(result).toMatchObject({
			reply: { embeds: [expect.objectContaining({ title: "🟢 Pixelbar is open" })] },
			private: false,
		});
	});

	it("remembers when the space last changed across restarts, in data/space.state", async () => {
		const spaceApi = (...states: boolean[]) => {
			const queue = [...states];
			return vi.fn<typeof globalThis.fetch>(
				async () => new Response(JSON.stringify({ state: { open: queue.shift() } })),
			);
		};
		const status = (core: ReturnType<typeof buildCore>) =>
			core.dispatcher.dispatch({
				actor: actor({ userId: IDS.guest }),
				command: "status",
				args: {},
			});

		// First run: Pixel sees the space open, then close.
		const first = buildCore(config, silentLogger, nullErrorReporter, {
			fetch: spaceApi(true, false),
		});
		await status(first);
		await status(first);
		expect(readFileSync(join(config.dataDir, "space.state"), "utf8")).toMatch(
			/state: closed\nsince: \d{4}-\d\d-\d\dT[\d:.]+Z\n/,
		);

		// After a restart it still knows when that happened, without having seen it itself.
		const second = buildCore(config, silentLogger, nullErrorReporter, {
			fetch: spaceApi(false),
		});
		const result = await status(second);
		expect(result.reply.embeds?.[0]).toMatchObject({
			title: "🔴 Pixelbar is closed",
			description: "Closed for 0m.",
		});
	});

	it("/events shows the calendar once an adapter plugs its source in, and says so before that", async () => {
		const core = buildCore(config, silentLogger, nullErrorReporter);
		const events = () =>
			core.dispatcher.dispatch({
				actor: actor({ userId: IDS.guest }),
				command: "events",
				args: {},
			});

		// No adapter has connected yet.
		expect((await events()).reply.embeds?.[0]?.title).toBe("⚠️ Couldn't load the calendar");

		const startsAt = new Date(Date.now() + 2 * 86_400_000);
		core.calendar.use({
			upcoming: async () => [
				{
					id: "1",
					title: "Soldering workshop",
					startsAt,
					endsAt: null,
					location: "Pixelbar",
					url: "https://discord.com/events/1/2",
					repeats: "weekly",
				},
			],
		});
		const result = await events();
		expect(result.private).toBe(false);
		expect(result.reply.embeds?.[0]?.description).toContain(
			"[Soldering workshop](https://discord.com/events/1/2)",
		);
		expect(result.reply.embeds?.[0]?.description).toContain("🔁 weekly");
	});

	it("/info answers from the content folder, for guests, in public", async () => {
		const { dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
		const info = (args: Record<string, string>) =>
			dispatcher.dispatch({ actor: actor({ userId: IDS.guest }), command: "info", args });

		const topic = await info({ topic: "membership" });
		expect(topic.private).toBe(false);
		expect(topic.reply.embeds?.[0]).toMatchObject({
			title: "Becoming a member",
			description: "Email the board.",
		});

		const list = await info({});
		expect(list.reply.embeds?.[0]?.description).toContain("**membership**: How to join");
	});

	it("/info points at this server's announcements channel, or says so in words if there isn't one", async () => {
		writeFileSync(
			join(dir, "content", "info", "visiting.md"),
			"---\ntitle: Visiting\nsummary: Dropping by\n---\nCheck {{announcements-channel}} for the poll.\n",
		);
		const visiting = async (announcementsChannelId?: string) => {
			const { dispatcher } = buildCore(
				{ ...config, discord: { ...config.discord, announcementsChannelId } },
				silentLogger,
				nullErrorReporter,
			);
			const result = await dispatcher.dispatch({
				actor: actor({ userId: IDS.guest }),
				command: "info",
				args: { topic: "visiting" },
			});
			return result.reply.embeds?.[0]?.description;
		};

		expect(await visiting("100000000000000031")).toBe("Check <#100000000000000031> for the poll.");
		expect(await visiting()).toBe("Check the announcements channel for the poll.");
	});

	it("refuses to build when /info content uses a placeholder that doesn't exist", () => {
		writeFileSync(
			join(dir, "content", "info", "oops.md"),
			"---\ntitle: Oops\nsummary: Typo\n---\nSee {{announcement-channel}}.\n",
		);
		expect(() => buildCore(config, silentLogger, nullErrorReporter)).toThrow(
			/oops\.md: \{\{announcement-channel\}\} isn't a known placeholder/,
		);
	});

	it("rejects a topic that isn't in the content folder", async () => {
		const { dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
		const result = await dispatcher.dispatch({
			actor: actor({ userId: IDS.guest }),
			command: "info",
			args: { topic: "wifi-password" },
		});
		expect(result.reply.text).toMatch(/Invalid value for option "topic"/);
	});

	it("refuses to build with invalid /info content", () => {
		writeFileSync(join(dir, "content", "info", "broken.md"), "no front matter here");
		expect(() => buildCore(config, silentLogger, nullErrorReporter)).toThrow(
			/broken\.md: must start with a --- block/,
		);
	});

	it("refuses to build when there is no content folder", () => {
		rmSync(join(dir, "content"), { recursive: true });
		expect(() => buildCore(config, silentLogger, nullErrorReporter)).toThrow(
			/Invalid info content/,
		);
	});

	it("refuses to build with an invalid access file", () => {
		writeFileSync(config.access.adminsFile, "admins: []\n");
		expect(() => buildCore(config, silentLogger, nullErrorReporter)).toThrow(/at least one admin/);
	});

	it("lets guests suggest places but blocks links, food and admin actions", async () => {
		const count = vi.fn();
		const { dispatcher } = buildCore(config, silentLogger, { ...nullErrorReporter, count });
		const guest = actor({ userId: IDS.guest });
		const args = { name: "Test place" };
		expect(
			(await dispatcher.dispatch({ actor: guest, command: "food", args: {} })).reply.text,
		).toBe(MESSAGES.deniedTier);
		for (const action of ["im-hungry.add", "im-hungry.add-new", "im-hungry.empty"])
			expect(await dispatcher.act({ action, actor: guest, args })).toMatchObject({
				kind: "refused",
				reply: { text: MESSAGES.deniedTier },
			});
		expect((await dispatcher.act({ action: "im-hungry.suggest", actor: guest, args })).kind).toBe(
			"update",
		);
		expect(count.mock.calls).toEqual([
			["pixel.community", { event: "place-added", tier: "guest" }],
		]);
	});
	it("allows paid friends to submit links and wishlist entries but blocks stale controls", async () => {
		const count = vi.fn();
		const { access, dispatcher } = buildCore(config, silentLogger, { ...nullErrorReporter, count });
		const friend = actor({ userId: IDS.friend });
		const admin = actor({ userId: IDS.admin });
		await access.apply({ kind: "set-tier", id: IDS.friend, tier: "friend" }, admin);
		expect(
			(
				await dispatcher.act({
					action: "im-hungry.add",
					actor: friend,
					args: { name: "Cafe", link: "https://example.com" },
				})
			).kind,
		).toBe("update");
		const add = { action: "food.add", actor: friend, args: { item: "Crackers" } };
		expect((await dispatcher.act(add)).kind).toBe("update");
		for (let i = 0; i < 2; i++) await dispatcher.act({ ...add, action: "food.out-of-stock" });
		expect(count.mock.calls).toEqual(
			["place-added", "wishlist-added", "stock-reported"].map((event) => [
				"pixel.community",
				{ event, tier: "friend" },
			]),
		);
		await access.apply(
			{ kind: "set-restriction", id: IDS.friend, feature: "food", duration: "forever" },
			admin,
		);
		expect(await dispatcher.act(add)).toMatchObject({
			kind: "refused",
			reply: { text: MESSAGES.deniedTier },
		});
	});
	describe("capabilities", () => {
		// Every command's capability must be registered, so the tests add theirs to the ones features need.
		const DOOR = [
			{ name: "door", description: "Open the door" },
			SCHEDULE_CAPABILITY,
			SPACESTATE_CAPABILITY,
			PARKING_CAPABILITY,
			OPENR_CAPABILITY,
			DOORBELL_CAPABILITY,
		];
		const person = { id: IDS.member, displayName: "Grace", handle: "grace", isBot: false };

		it("refuses to build when a command needs a capability that isn't registered", () => {
			expect(() =>
				buildCore(config, silentLogger, nullErrorReporter, { capabilities: [] }),
			).toThrow(/Unknown capability required by command "(schedule|spacestate|park|openr)"/);
		});

		it.each(["ha-admin", "ha-doors", "openr", "ha-switches", "parking", "spacestate"])(
			"refuses a stale %s grant after a demotion to friend",
			async (capability) => {
				const { access, dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
				await access.apply(
					{ kind: "set-tier", id: IDS.member, tier: "friend" },
					actor({ userId: IDS.admin }),
				);
				const grant = await runAdmin(dispatcher, "grant", { capability }, person);
				expect(grant.reply.text).toContain("isn’t available");
				expect(access.view.records.get(IDS.member)?.capabilities).toEqual([]);
			},
		);
		it("shows only eligible options and refuses tier-wide HA administration", async () => {
			const { access, dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
			const admin = actor({ userId: IDS.admin });
			const friend = { ...person, id: IDS.friend };
			await access.apply({ kind: "set-tier", id: IDS.friend, tier: "friend" }, admin);
			const choices = (await runAdmin(dispatcher, "whois", {}, friend)).reply.controls
				?.flat()
				.find((c) => c.kind === "select" && c.placeholder === "Grant capabilities…");
			expect(choices?.kind === "select" && choices.options.map((o) => o.value)).toEqual([
				"ha-lights",
				"schedule-posts",
				"doorbell",
			]);
			expect(
				(await runAdmin(dispatcher, "grant-level", { level: "member", capability: "ha-admin" }))
					.reply.text,
			).toContain("isn’t available");
			expect(access.view.records.get(IDS.friend)?.capabilities).toEqual([]);
		});
		it("distinguishes usable, inactive and revoked access even for legacy grants", async () => {
			const { access, dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
			const admin = actor({ userId: IDS.admin });
			const friend = { ...person, id: IDS.friend };
			await access.apply({ kind: "set-tier", id: IDS.friend, tier: "friend" }, admin);
			await access.setTierCapabilities(
				{ tier: "friend", capabilities: ["ha-admin", "schedule-posts", "ha-doors", "spacestate"] },
				admin,
			);
			await access.apply(
				{ kind: "set-restriction", id: IDS.friend, feature: "feedback", duration: "forever" },
				admin,
			);
			const who = async (userId: string) =>
				(await dispatcher.dispatch({ actor: actor({ userId }), command: "whoami", args: {} })).reply
					.embeds?.[0]?.fields;
			const fields = await who(IDS.friend);
			expect(fields).toContainEqual({ name: "Active capabilities", value: "schedule-posts" });
			expect(fields).toContainEqual({ name: "Restrictions", value: "Feedback until lifted" });
			expect(fields?.find((f) => f.name === "Commands")?.value).toContain("/schedule");
			expect(fields?.find((f) => f.name === "Commands")?.value).not.toContain("/feedback");
			expect(JSON.stringify(await who(IDS.admin))).toContain("ha-admin");
			const detail = JSON.stringify((await runAdmin(dispatcher, "list", {}, friend)).reply);
			expect(detail).toContain("inactive, needs member");
			expect(detail).toContain("feature offline");
		});
		it.each(["member", "guest"])(
			"inherits only on the exact admin ID on a shared %s record until removed and reloaded",
			async (level) => {
				const members = `members:
  - ids: ["discord:${IDS.admin}", "discord:${IDS.friend}"]
    tier: ${level}
  - ids: ["discord:${IDS.member}"]
    tier: member
`;
				writeFileSync(config.access.membersFile, members);
				const { access, dispatcher, capabilities } = buildCore(
					config,
					silentLogger,
					nullErrorReporter,
				);
				const active = capabilities
					.all()
					.filter((c) => !c.dormant)
					.map((c) => c.name);
				const who = async (id: string) =>
					(
						await dispatcher.dispatch({ actor: actor({ userId: id }), command: "whoami", args: {} })
					).reply.embeds?.[0]?.fields?.find((f) => f.name === "Active capabilities")?.value;
				expect(await who(IDS.admin)).toBe(active.join(", "));
				expect(await who(IDS.friend)).toBe("None");
				expect(readFileSync(config.access.membersFile, "utf8")).toBe(members);
				writeFileSync(config.access.adminsFile, `admins:\n  - ids: ["discord:${IDS.member}"]\n`);
				await access.reload(actor({ userId: IDS.admin }));
				expect(await who(IDS.admin)).toBe("None");
				expect(await who(IDS.member)).toBe(active.join(", "));
			},
		);
		it("shows, revokes and restores automatic access without saving personal grants", async () => {
			const { access, dispatcher } = buildCore(config, silentLogger, nullErrorReporter);
			const target = { ...person, id: IDS.admin };
			expect(JSON.stringify((await runAdmin(dispatcher, "list", {}, target)).reply)).toContain(
				"inherited as admin",
			);
			expect(
				JSON.stringify((await runAdmin(dispatcher, "whois", {}, target)).reply.controls),
			).not.toContain("Grant capabilities…");
			await runAdmin(dispatcher, "revoke", { capability: "openr" }, target);
			expect(access.view.records.get(IDS.admin)?.revoked).toEqual(["openr"]);
			await runAdmin(dispatcher, "grant", { capability: "openr" }, target);
			expect(access.view.records.get(IDS.admin)?.revoked).toEqual([]);
			expect(access.view.records.get(IDS.admin)?.capabilities).toEqual([]);
		});
		it("registers the Home Assistant capabilities, so admins can grant them", async () => {
			const core = buildCore(config, silentLogger, nullErrorReporter);
			expect(core.capabilities.all().map((c) => c.name)).toEqual([
				"ha-admin",
				"ha-lights",
				"ha-switches",
				"ha-doors",
				"schedule-posts",
				"spacestate",
				"parking",
				"openr",
				"doorbell",
			]);
			const listed = await runAdmin(core.dispatcher, "list", {});
			const text = JSON.stringify(listed.reply);
			for (const name of ["ha-admin", "ha-lights", "ha-switches", "ha-doors"]) {
				expect(text).toContain(name);
			}
			const grant = await runAdmin(core.dispatcher, "grant", { capability: "ha-lights" }, person);
			expect(grant.reply.embeds?.[0]?.title).toBe("Capability granted");
			expect(core.access.view.records.get(IDS.member)?.capabilities).toEqual(["ha-lights"]);
		});

		// Temporarily disabled with the feature (see features/index.ts).
		describe.skip("/spacestate", () => {
			const spaceStateApi = {
				url: "https://space.example/state",
				user: "pixel",
				token: "tok",
				headers: {},
			};
			const setState = (core: ReturnType<typeof buildCore>, userId: string, state: string) =>
				core.dispatcher.dispatch({
					actor: actor({ userId }),
					command: "spacestate",
					subcommand: "set",
					args: { state },
				});
			const grant = (core: ReturnType<typeof buildCore>) =>
				runAdmin(core.dispatcher, "grant", { capability: "spacestate" }, person);

			it("calls the configured API, only once an admin has granted the capability", async () => {
				const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("SUCCESS"));
				const core = buildCore({ ...config, spaceStateApi }, silentLogger, nullErrorReporter, {
					fetch,
				});

				// A member without the capability, and an admin without it, are refused.
				for (const userId of [IDS.member, IDS.admin]) {
					expect((await setState(core, userId, "close")).reply.text).toBe(MESSAGES.deniedTier);
				}
				expect(fetch).not.toHaveBeenCalled();

				await grant(core);
				const result = await setState(core, IDS.member, "close");
				expect(result.reply.text).toContain("**closed**");
				expect(fetch).toHaveBeenCalledOnce();
				const sent = new URL(String(fetch.mock.calls[0]?.[0]));
				expect(sent.origin + sent.pathname).toBe("https://space.example/state");
				expect(Object.fromEntries(sent.searchParams)).toEqual({
					user: "pixel",
					token: "tok",
					state: "closed",
				});
				expect(fetch.mock.calls[0]?.[1]?.method).toBe("POST");

				// Admins still can't use it without holding the capability themselves.
				expect((await setState(core, IDS.admin, "open")).reply.text).toBe(MESSAGES.deniedTier);
			});

			it("shows the request and response to the reporter, with the user and token redacted", async () => {
				const attach = vi.fn();
				const reporter = { ...nullErrorReporter, attach };
				const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("SUCCESS"));
				const core = buildCore({ ...config, spaceStateApi }, silentLogger, reporter, { fetch });
				await grant(core);
				await setState(core, IDS.member, "open");

				expect(attach).toHaveBeenCalledOnce();
				expect(attach).toHaveBeenCalledWith(
					"spacestate_api",
					expect.objectContaining({
						request: expect.objectContaining({
							url: "https://space.example/state",
						}),
						response: expect.objectContaining({ status: 200, body: "SUCCESS" }),
						outcome: "success",
					}),
				);
				expect(JSON.stringify(attach.mock.calls)).not.toMatch(/tok(?!en)|user=pixel/);
			});

			it("says it isn't set up when there is no API configured", async () => {
				const core = buildCore(config, silentLogger, nullErrorReporter);
				await grant(core);
				const result = await setState(core, IDS.member, "open");
				expect(result.reply.text).toMatch(/isn't set up/);
				expect(result.private).toBe(true);
			});
		});

		it("DMs the person on grant and revoke, and not when nothing changes", async () => {
			const sent: { userId: string; text: string }[] = [];
			const core = buildCore(config, silentLogger, nullErrorReporter);
			core.capabilityNotify.attach({
				send: async (userId, text) => {
					sent.push({ userId, text });
				},
			});
			for (const op of ["grant", "grant", "revoke", "revoke"] as const) {
				await runAdmin(core.dispatcher, op, { capability: "ha-lights" }, person);
			}

			expect(sent).toHaveLength(2);
			expect(sent[0]).toMatchObject({ userId: IDS.member });
			expect(sent[0]?.text).toContain("**ha-lights**");
			expect(sent[0]?.text).toMatch(/granted/i);
			expect(sent[1]?.text).toMatch(/revoked/i);
			expect(core.access.view.records.get(IDS.member)?.capabilities).toEqual([]);
		});

		it("still grants when the DM cannot be sent", async () => {
			const core = buildCore(config, silentLogger, nullErrorReporter);
			core.capabilityNotify.attach({
				send: async () => {
					throw new Error("they have DMs from server members closed");
				},
			});
			const result = await runAdmin(core.dispatcher, "grant", { capability: "ha-lights" }, person);
			expect(result.reply.embeds?.[0]?.title).toBe("Capability granted");
			expect(result.reply.text ?? "").not.toMatch(/DM|closed/i);
			expect(core.access.view.records.get(IDS.member)?.capabilities).toEqual(["ha-lights"]);
		});

		it("lets an admin grant one, which then shows in the member's principal and the file", async () => {
			const core = buildCore(config, silentLogger, nullErrorReporter, { capabilities: DOOR });
			const grant = await runAdmin(core.dispatcher, "grant", { capability: "door" }, person);
			expect(grant.reply.embeds?.[0]?.title).toBe("Capability granted");
			expect(readFileSync(config.access.membersFile, "utf8")).toContain("door");
			expect(core.access.view.records.get(IDS.member)?.capabilities).toEqual(["door"]);

			// A restart sees it too.
			const restarted = buildCore(config, silentLogger, nullErrorReporter, { capabilities: DOOR });
			expect(restarted.access.view.records.get(IDS.member)?.capabilities).toEqual(["door"]);
		});

		it("refuses a member, a friend and a guest the admin commands", async () => {
			const core = buildCore(config, silentLogger, nullErrorReporter, { capabilities: DOOR });
			for (const userId of [IDS.member, IDS.friend, IDS.guest]) {
				const result = await runAdmin(core.dispatcher, "list", {}, undefined, { userId });
				expect(result.reply.text).toBe(MESSAGES.deniedTier);
			}
		});

		it("ignores capability names in the file that don't exist, and reports them without failing", () => {
			writeFileSync(
				config.access.membersFile,
				`members:\n  - ids: ["discord:${IDS.admin}"]\n    tier: member\n  - ids: ["discord:${IDS.member}"]\n    tier: member\n    capabilities:\n      - gone\n`,
			);
			const captureBackground = vi.fn();
			const core = buildCore(config, silentLogger, { ...nullErrorReporter, captureBackground });
			expect(core.access.view.records.get(IDS.member)?.capabilities).toEqual(["gone"]);
			expect(captureBackground).toHaveBeenCalledTimes(1);
			const [error, source] = captureBackground.mock.calls[0] ?? [];
			expect(error).toBeInstanceOf(CapabilityError);
			expect(source).toBe("access-config");
		});

		it("stays quiet when every name in the file exists", () => {
			writeFileSync(
				config.access.membersFile,
				`members:\n  - ids: ["discord:${IDS.admin}"]\n    tier: member\n  - ids: ["discord:${IDS.member}"]\n    tier: member\n    capabilities:\n      - door\n`,
			);
			const captureBackground = vi.fn();
			buildCore(
				config,
				silentLogger,
				{ ...nullErrorReporter, captureBackground },
				{ capabilities: DOOR },
			);
			expect(captureBackground).not.toHaveBeenCalled();
		});
	});

	describe("feedback", () => {
		const ask = (core: ReturnType<typeof buildCore>, userId: string) =>
			core.dispatcher.dispatch({
				actor: actor({ userId, displayName: "Someone" }),
				command: "feedback",
				args: { message: "The quiz night is missing from /events" },
			});

		it("says it isn't set up when nothing is plugged in, and nothing is sent", async () => {
			const result = await ask(buildCore(config, silentLogger, nullErrorReporter), IDS.guest);
			expect(result.reply.text).toBe("Feedback isn't set up right now, sorry.");
			expect(result.private).toBe(true);
		});

		it("sends it, for a guest too, with who it's from", async () => {
			const send = vi.fn(() => true);
			const core = buildCore(config, silentLogger, nullErrorReporter, { feedback: { send } });
			const result = await ask(core, IDS.guest);
			expect(result.reply.text).toContain("Thank you");
			expect(send).toHaveBeenCalledWith({
				message: "The quiz night is missing from /events",
				from: expect.objectContaining({ userId: IDS.guest, tier: "guest", displayName: "Someone" }),
			});
		});
	});

	describe("Home Assistant devices", () => {
		const haConfig = (haDir: string): Config => ({
			...config,
			homeAssistantDir: haDir,
			homeAssistant: { url: "https://ha.example", token: "not-a-real-token" },
		});

		it("doesn't look for a devices file when Home Assistant isn't configured", () => {
			const core = buildCore(
				{ ...config, homeAssistantDir: join(dir, "nowhere") },
				silentLogger,
				nullErrorReporter,
			);
			expect(core.homeDevices.configured).toBe(false);
			expect(core.homeDevices.view.devices).toEqual([]);
		});

		it("refuses to build when Home Assistant is configured but the devices file is missing", () => {
			expect(() =>
				buildCore(haConfig(join(dir, "nowhere")), silentLogger, nullErrorReporter),
			).toThrow(/cannot read file/);
		});

		it("refuses to build with an invalid devices file", () => {
			const haDir = join(dir, "ha");
			mkdirSync(haDir);
			writeFileSync(join(haDir, "devices.yaml"), "devices:\n  - name: BAD\n");
			expect(() => buildCore(haConfig(haDir), silentLogger, nullErrorReporter)).toThrow(
				/invalid devices file/,
			);
		});

		it("ignores a leftover inventory.yaml: only devices.yaml decides what people can use", async () => {
			const haDir = join(dir, "ha");
			mkdirSync(haDir);
			writeFileSync(join(haDir, "devices.yaml"), "devices: []\n");
			writeFileSync(
				join(haDir, "inventory.yaml"),
				"inventory:\n  - name: lamp\n    entity: light.lamp\n    kind: light\n",
			);
			const core = buildCore(haConfig(haDir), silentLogger, nullErrorReporter);
			expect(core.homeDevices.view.devices).toEqual([]);
			expect(core.homeDevices.view.byName.has("lamp")).toBe(false);
		});

		it("loads the devices when the file is valid", () => {
			const haDir = join(dir, "ha");
			mkdirSync(haDir);
			writeFileSync(
				join(haDir, "devices.yaml"),
				"devices:\n  - name: lamp\n    entity: light.lamp\n    kind: light\n    actions: [on]\n",
			);
			const core = buildCore(haConfig(haDir), silentLogger, nullErrorReporter);
			expect(core.homeDevices.configured).toBe(true);
			expect(core.homeDevices.view.byName.get("lamp")?.entityId).toBe("light.lamp");
		});
	});
});
