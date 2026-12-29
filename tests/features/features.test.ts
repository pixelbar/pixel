import { describe, expect, it, vi } from "vitest";
import { AnnouncementRoutes } from "../../src/core/announcement-routes.ts";
import { Announcer } from "../../src/core/announcer.ts";
import { Calendar } from "../../src/core/calendar.ts";
import { CapabilityRegistry } from "../../src/core/capabilities.ts";
import { ChannelPosts } from "../../src/core/channel-posts.ts";
import type { SubcommandDefinition } from "../../src/core/command.ts";
import { DirectMessages } from "../../src/core/direct-messages.ts";
import { Dispatcher } from "../../src/core/dispatcher.ts";
import { DoorbellEvents } from "../../src/core/doorbell.ts";
import { UserFacingError } from "../../src/core/errors.ts";
import type { Feature } from "../../src/core/feature.ts";
import { formatDuration } from "../../src/core/format.ts";
import { Home } from "../../src/core/home.ts";
import { IdentityService } from "../../src/core/identity.ts";
import { silentLogger } from "../../src/core/logger.ts";
import type { AccessStore } from "../../src/core/ports/access-store.ts";
import { type ErrorReporter, nullErrorReporter } from "../../src/core/ports/error-reporter.ts";
import { nullFeedbackSink } from "../../src/core/ports/feedback.ts";
import { notConnectedGate } from "../../src/core/ports/gate.ts";
import { RateLimiter } from "../../src/core/rate-limit.ts";
import { CommandRegistry } from "../../src/core/registry.ts";
import { RoleMirror } from "../../src/core/role-mirror.ts";
import { createAdminFeature } from "../../src/features/admin/index.ts";
import { CAPABILITIES } from "../../src/features/capabilities.ts";
import { createHelpFeature } from "../../src/features/help/index.ts";
import { buildFeatures } from "../../src/features/index.ts";
import { PRIVACY_NOTICE_URL } from "../../src/features/links.ts";
import { createPingFeature } from "../../src/features/ping/index.ts";
import { createWhoamiFeature } from "../../src/features/whoami/index.ts";
import { AttendanceStore } from "../../src/services/attendance.ts";
import { DoorbellSettings } from "../../src/services/doorbell-settings.ts";
import { FoodWishlistStore } from "../../src/services/food-wishlist.ts";
import { HomeDeviceStore } from "../../src/services/home-devices.ts";
import { ImHungryStore } from "../../src/services/im-hungry.ts";
import { KindSwitch } from "../../src/services/kind-switch.ts";
import { ScheduleStore } from "../../src/services/schedules.ts";
import type { SpaceStatus } from "../../src/services/space-status.ts";
import { FakeWiki } from "../../src/testing/fake-wiki.ts";
import { actor, context, IDS, plain, principal } from "../../src/testing/fixtures.ts";
import { inMemoryParking } from "../../src/testing/parking.ts";
import { armedSwitch } from "../door-switch.ts";

const counts = { admins: 2, members: 10, friends: 3 };
const access: AccessStore = {
	view: {
		discord: new Map(),
		records: new Map(),
		adminCapabilities: [],
		tierCapabilities: { friend: [], member: [] },
		counts,
		warnings: [],
	},
	apply: async () => {
		throw new Error("unused");
	},
	setTierCapabilities: async () => {
		throw new Error("unused");
	},
	reload: async () => ({ before: counts, after: counts }),
};

const spaceStatus: SpaceStatus = {
	pollIntervalMs: 30_000,
	checkNow: async () => ({ state: "open", since: null, checkedAt: new Date() }),
	start() {},
	stop() {},
	onChange: () => () => {},
};

const deps = () => ({
	version: "1.0.0",
	packageVersion: "1.0.0",
	env: "local" as const,
	commit: undefined,
	branch: undefined,
	dataDir: "data",
	runtime: "local" as const,
	startedAt: new Date(),
	access,
	capabilities: new CapabilityRegistry(CAPABILITIES),
	roles: new RoleMirror({ logger: silentLogger, reporter: nullErrorReporter }),
	home: new Home({ logger: silentLogger, reporter: nullErrorReporter }),
	homeDevices: HomeDeviceStore.empty(),
	announcementRoutes: new AnnouncementRoutes(),
	switches: new KindSwitch({ logger: silentLogger, switchable: ["door"] }),
	feedback: nullFeedbackSink,
	reporter: nullErrorReporter,
	spaceStatus,
	spaceState: undefined,
	announcer: new Announcer({ logger: silentLogger, reporter: nullErrorReporter }),
	calendar: new Calendar({ logger: silentLogger, reporter: nullErrorReporter }),
	channelPosts: new ChannelPosts(),
	schedules: new ScheduleStore({ logger: silentLogger }),
	attendance: new AttendanceStore({ logger: silentLogger }),
	parkingSpots: inMemoryParking().spots,
	parkingWindows: inMemoryParking().windows,
	parkingBookings: inMemoryParking().bookings,
	gate: notConnectedGate,
	doorSystem: undefined,
	openrDoors: [],
	openrGateDoor: undefined,
	directMessages: new DirectMessages(),
	parkingChannelId: () => undefined,
	canSchedule: async () => false,
	infoTopics: [
		{ id: "membership", title: "Becoming a member", summary: "How to join", body: "Email us." },
	],
	wiki: new FakeWiki(),
	timezone: "Europe/Amsterdam",
	logger: silentLogger,
	foodWishlist: new FoodWishlistStore({ logger: silentLogger }),
	foodAlertChannelId: () => undefined,
	imHungry: new ImHungryStore({ logger: silentLogger }),
	doorbell: {
		events: new DoorbellEvents({ logger: silentLogger, reporter: nullErrorReporter }),
		settings: new DoorbellSettings({ logger: silentLogger }),
		accept: undefined,
	},
});

function onlyCommand(feature: Feature) {
	return plain(feature.commands?.[0]);
}

describe("buildFeatures with OpenR", () => {
	const openr = (gateDoor: string | undefined) => {
		const doorSystem = {
			status: () => ({ state: "logged-out" }) as const,
			startLogin: vi.fn(),
			completeLogin: vi.fn(),
			logout: vi.fn(),
			open: vi.fn(async () => ({ opened: true }) as const),
			doorStatus: vi.fn(async () => ({ kind: "failed" }) as const),
		};
		const { gate: _, ...rest } = deps();
		const parking = inMemoryParking();
		parking.spots.add({ name: "ours", permanent: true });
		const { switches } = armedSwitch();
		const features = buildFeatures({
			...rest,
			switches,
			parkingSpots: parking.spots,
			parkingBookings: parking.bookings,
			doorSystem,
			openrDoors: [{ name: "Entrance", id: "103" }],
			openrGateDoor: gateDoor,
		});
		const sub = (feature: string, command: string, name?: string) => {
			const def = features
				.find((f) => f.name === feature)
				?.commands?.find((c) => c.name === command);
			const found = name ? def?.subcommands?.find((c) => c.name === name) : def;
			return found as SubcommandDefinition;
		};
		return { doorSystem, sub, features, switches, parking };
	};
	const parker = principal("member", { userId: IDS.member }, ["parking"]);

	it("cancels work waiting for identity or a placeholder and keeps the parking booking", async () => {
		const { features, switches, doorSystem, parking } = openr("125");
		const registry = new CommandRegistry({ capabilities: new CapabilityRegistry(CAPABILITIES) });
		for (const feature of features) registry.register(feature);
		const dispatcher = new Dispatcher({
			registry,
			identity: new IdentityService(
				[{ name: "test", tierFor: async () => "member" }],
				[{ name: "test", capabilitiesFor: async () => ["openr", "parking"] }],
			),
			rateLimiter: new RateLimiter({ capacity: 10, refillPerSecond: 0 }),
			logger: silentLogger,
			reporter: nullErrorReporter,
		});
		const member = actor({ userId: IDS.member });
		const stopAndEnable = () => {
			switches.set("door", false, `discord:${IDS.admin}`);
			switches.set("door", true, `discord:${IDS.admin}`);
		};
		const request = {
			actor: member,
			command: "openr",
			subcommand: "open",
			args: { door: "Entrance" },
		};
		const door = await dispatcher.dispatch(request, { onPending: async () => stopAndEnable() });
		expect(door.reply.text).toContain("before I could send");

		const booking = dispatcher.dispatch({
			actor: member,
			command: "park",
			args: { for: "rest of day" },
		});
		stopAndEnable();
		expect((await booking).reply.embeds?.[0]?.description).toContain("Your booking still stands");
		expect(parking.bookings.all()).toHaveLength(1);
		const gate = () => dispatcher.act({ actor: member, action: "park.gate", args: {} });
		const pending = gate();
		stopAndEnable();
		expect(await pending).toMatchObject({ kind: "update" });
		expect(doorSystem.open).not.toHaveBeenCalled();

		await dispatcher.dispatch(request);
		await gate();
		expect(doorSystem.open).toHaveBeenCalledTimes(2);
		expect(doorSystem.open).toHaveBeenCalledWith("103", switches.signal("door"));
		expect(doorSystem.open).toHaveBeenCalledWith("125", switches.signal("door"));
	});

	it("opens OpenR's gate door for /park", async () => {
		const { doorSystem, sub } = openr("125");
		const reply = await sub("parking", "park").handler(
			context({ args: { for: "1h" }, principal: parker }),
		);
		expect(doorSystem.open).toHaveBeenCalledWith("125", expect.any(AbortSignal));
		expect(reply.embeds?.[0]?.description).toContain("The gate is opening.");
	});

	it("keeps the gate shut without a gate door", async () => {
		const { doorSystem, sub } = openr(undefined);
		const reply = await sub("parking", "park").handler(
			context({ args: { for: "1h" }, principal: parker }),
		);
		expect(doorSystem.open).not.toHaveBeenCalled();
		expect(reply.embeds?.[0]?.description).toContain("Pixel can't open the gate right now");
	});

	it("opens the configured doors with /openr open", async () => {
		const { doorSystem, sub } = openr("125");
		await sub("openr", "openr", "open").handler(
			context({ args: { door: "Entrance" }, principal: principal("member", {}, ["openr"]) }),
		);
		expect(doorSystem.open).toHaveBeenCalledWith("103", expect.any(AbortSignal));
	});

	it("shows OpenR and the door switch on /admin", async () => {
		const { sub } = openr("125");
		const reply = await sub("admin", "admin").handler(context());
		const fields = Object.fromEntries(
			(reply.embeds?.[0]?.fields ?? []).map((f) => [f.name, f.value]),
		);
		expect(fields.OpenR).toBe("OpenR: **logged out**. Log in with `/admin` → OpenR → **Log in**.");
		expect(fields.Doors).toBe("Door control: on");
		expect(fields["Home Assistant"]).toBe("Not configured");
	});
});

describe("buildFeatures", () => {
	it("registers cleanly (every command declares access)", () => {
		const registry = new CommandRegistry({ capabilities: new CapabilityRegistry(CAPABILITIES) });
		for (const f of buildFeatures(deps())) registry.register(f);
		expect(
			registry
				.all()
				.map((c) => c.definition.name)
				.sort(),
		).toEqual([
			"admin",
			"events",
			"feedback",
			"fishbot",
			"food",
			"ha",
			"help",
			"im-hungry",
			"info",
			"openr",
			"park",
			"ping",
			"schedule",
			"status",
			"whoami",
			"wiki",
		]);
	});

	it("keeps grant menus aligned with every command and action floor", () => {
		const registry = new CapabilityRegistry(CAPABILITIES);
		for (const feature of buildFeatures(deps())) {
			for (const definition of [...(feature.commands ?? []), ...(feature.actions ?? [])]) {
				const { capability, minTier } = definition.access;
				if (capability)
					expect(registry.get(capability), definition.name).toMatchObject({ minTier });
			}
		}
	});
	it("keeps every command within Discord's 4000-character limit", () => {
		// Discord counts names, descriptions and choices across a command and everything in it.
		type Sized = {
			name: string;
			description: string;
			choices?: readonly string[];
			options?: readonly Sized[];
			subcommands?: readonly Sized[];
		};
		const size = (n: Sized): number =>
			n.name.length +
			n.description.length +
			(n.choices ?? []).reduce((sum, c) => sum + 2 * c.length, 0) +
			[...(n.options ?? []), ...(n.subcommands ?? [])].reduce((sum, o) => sum + size(o), 0);
		for (const command of buildFeatures(deps()).flatMap((f) => f.commands ?? [])) {
			expect(size(command as Sized), command.name).toBeLessThanOrEqual(4000);
		}
	});

	it("restricts /admin to admins and opens /status, /events, /info and /wiki to guests", () => {
		const registry = new CommandRegistry({ capabilities: new CapabilityRegistry(CAPABILITIES) });
		for (const f of buildFeatures(deps())) registry.register(f);
		const admin = registry.get("admin")?.definition;
		expect(admin?.access.minTier).toBe("admin");
		// One command that opens a panel; everything else is admin-only actions.
		expect(admin?.subcommands).toBeUndefined();
		expect(admin?.private).toBe(true);
		expect(registry.get("status")?.definition.access.minTier).toBe("guest");
		expect(registry.get("events")?.definition.access.minTier).toBe("guest");
		expect(registry.get("info")?.definition.access.minTier).toBe("guest");
		expect(registry.get("wiki")?.definition.access.minTier).toBe("guest");
	});
});

describe("ping", () => {
	it("replies with the version", async () => {
		const reply = await onlyCommand(createPingFeature({ version: "1.2.3" })).handler(context());
		expect(reply.text).toContain("1.2.3");
	});
});

describe("whoami", () => {
	it("privately shows the caller's tier and ID", async () => {
		const cmd = onlyCommand(createWhoamiFeature(new CapabilityRegistry(CAPABILITIES)));
		expect(cmd.private).toBe(true);
		const reply = await cmd.handler(
			context({ principal: principal("friend", { userId: IDS.friend }) }),
		);
		const values = reply.embeds?.[0]?.fields?.map((f) => f.value);
		expect(values).toEqual(["Friend of Pixelbar", IDS.friend, "None", "None"]);
	});
});

describe("help", () => {
	it("lists available commands alphabetically and links the privacy notice", async () => {
		const reply = await onlyCommand(createHelpFeature()).handler(
			context({
				availableCommands: [
					{ name: "whoami", description: "Who" },
					{ name: "help", description: "Help" },
				],
			}),
		);
		expect(reply.embeds?.[0]?.description).toBe("**/help** — Help\n**/whoami** — Who");
		expect(reply.embeds?.[0]?.fields).toEqual([
			{
				name: "Privacy",
				value: `What Pixel stores about you, and how to ask for a copy or deletion: ${PRIVACY_NOTICE_URL}`,
			},
		]);
	});
});

function adminFeature(
	store: Pick<AccessStore, "view" | "apply" | "setTierCapabilities" | "reload"> = access,
	reporter: ErrorReporter = nullErrorReporter,
) {
	return createAdminFeature({
		env: "local",
		directMessages: { send: vi.fn() },
		version: "1.0.0",
		startedAt: new Date(0),
		access: store,
		capabilities: new CapabilityRegistry(CAPABILITIES),
		roles: new RoleMirror({ logger: silentLogger, reporter: nullErrorReporter }),
		home: new Home({ logger: silentLogger, reporter: nullErrorReporter }),
		homeDevices: HomeDeviceStore.empty(),
		announcementRoutes: new AnnouncementRoutes(),
		switches: new KindSwitch({ logger: silentLogger, switchable: ["door"] }),
		reporter,
		now: () => new Date(90 * 60_000),
		parking: inMemoryParking(),
		openr: { system: undefined, doors: [], gateDoor: undefined },
		doorbell: {
			settings: new DoorbellSettings({ logger: silentLogger }),
			posts: new ChannelPosts(),
			configured: false,
		},
	});
}

/** `/admin` (the status), or the action behind Reload the access lists. */
function adminSubcommand(
	name: "status" | "reload",
	store: Pick<AccessStore, "view" | "apply" | "setTierCapabilities" | "reload"> = access,
	reporter: ErrorReporter = nullErrorReporter,
) {
	const feature = adminFeature(store, reporter);
	const command = feature.commands?.[0];
	if (!command || command.subcommands !== undefined) throw new Error("no /admin");
	if (name === "status") return command;
	const reload = feature.actions?.find((a) => a.name === "admin.reload");
	if (!reload) throw new Error("no admin.reload");
	return {
		private: true,
		handler: async (ctx: ReturnType<typeof context>) => {
			const result = await reload.handler(ctx);
			return "reply" in result ? result.reply : {};
		},
	};
}

describe("admin", () => {
	it("reloads the access lists as the caller, and reports before and after", async () => {
		const after = { admins: 2, members: 11, friends: 3 };
		const reload = vi.fn(async () => ({ before: counts, after }));
		const caller = principal("admin", { userId: IDS.admin });
		const reply = await adminSubcommand("reload", {
			view: { ...access.view, warnings: ["x", "y"] },
			apply: access.apply,
			setTierCapabilities: access.setTierCapabilities,
			reload,
		}).handler(context({ principal: caller }));
		expect(reload).toHaveBeenCalledWith(caller);
		expect(reply.text).toContain("Before: 2 admins · 10 members · 3 friends");
		expect(reply.text).toContain("Now: 2 admins · 11 members · 3 friends");
		expect(reply.text).toContain("2 warning(s)");
	});

	it("doesn't mention warnings when there are none", async () => {
		const reply = await adminSubcommand("reload").handler(
			context({ principal: principal("admin") }),
		);
		expect(reply.text).not.toContain("warning");
	});

	it("reports capabilities that no longer exist, by name, and says they're ignored", async () => {
		const captureBackground = vi.fn();
		const record = (capabilities: string[]) => ({
			ids: [`discord:${IDS.member}`],
			tier: "member" as const,
			capabilities,
			revoked: [],
		});

		const store = {
			view: {
				...access.view,
				records: new Map([[IDS.member, record(["gone", "old"])]]),
			},
			apply: access.apply,
			setTierCapabilities: access.setTierCapabilities,
			reload: access.reload,
		};
		const reload = adminSubcommand("reload", store, { ...nullErrorReporter, captureBackground });
		const reply = await reload.handler(context({ principal: principal("admin") }));
		expect(reply.text).toContain("don't exist and are ignored: gone, old.");
		expect(captureBackground).toHaveBeenCalledTimes(1);
	});

	it("lets a failed reload's message through", async () => {
		const failing = {
			view: access.view,
			apply: access.apply,
			setTierCapabilities: access.setTierCapabilities,
			reload: async () => {
				throw new UserFacingError("Reload failed");
			},
		};
		await expect(
			adminSubcommand("reload", failing).handler(context({ principal: principal("admin") })),
		).rejects.toThrow("Reload failed");
	});

	it("shows counts but no IDs", async () => {
		const status = adminSubcommand("status");
		expect(status.private).toBe(true);
		const reply = await status.handler(context({ principal: principal("admin") }));
		const fields = reply.embeds?.[0]?.fields ?? [];
		expect(fields.find((f) => f.name === "Uptime")?.value).toBe("1h 30m");
		expect(fields.find((f) => f.name === "Access lists")?.value).toBe(
			"2 admins · 10 members · 3 friends",
		);
	});
});

describe("formatDuration", () => {
	it.each([
		[0, "0m"],
		[-5_000, "0m"],
		[59 * 60_000, "59m"],
		[25 * 3_600_000 + 60_000, "1d 1h 1m"],
	])("formatDuration(%i) = %s", (ms, expected) => {
		expect(formatDuration(ms)).toBe(expected);
	});
});
