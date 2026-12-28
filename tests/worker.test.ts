import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDiscordAdapter, type DiscordAdapterDeps } from "../src/adapters/discord/index.ts";
import { createAzureQueue } from "../src/adapters/pixel-phone/azure-queue.ts";
import { loadConfig } from "../src/config.ts";
import { DOORBELL_ANSWER_ACTION } from "../src/core/doorbell.ts";
import { silentLogger } from "../src/core/logger.ts";
import { ScheduleStore } from "../src/services/schedules.ts";
import { actor, IDS } from "../src/testing/fixtures.ts";
import { createInstance } from "../src/worker.ts";

vi.mock("../src/adapters/discord/index.ts", () => ({ createDiscordAdapter: vi.fn() }));
vi.mock("../src/adapters/pixel-phone/azure-queue.ts", () => ({ createAzureQueue: vi.fn() }));

describe("revision handover", () => {
	let dir: string;
	let clients: DiscordAdapterDeps[];
	let status: string[];
	const receive = vi.fn(async () => []);
	const post = vi.fn(async () => ({ url: "https://example.test/1", messageId: "1" }));
	const holders = vi.fn(async () => ({
		kind: "ok" as const,
		managed: ["friend"] as const,
		self: IDS.admin,
		people: [{ userId: IDS.guest, tiers: ["friend"] as const, username: "Test" }],
	}));
	const accept = vi.fn(() => new Response(null, { status: 202 }));
	const info = vi.fn();
	const logger = { ...silentLogger, info, child: () => logger };

	function instance() {
		const config = loadConfig({
			DISCORD_TOKEN: "fake",
			DISCORD_APP_ID: IDS.admin,
			DISCORD_GUILD_ID: IDS.friend,
			DISCORD_ROLE_FRIEND: "friend",
			DISCORD_ROLE_SYNC: "on",
			PIXEL_DATA_DIR: dir,
			PIXEL_ADMINS_FILE: join(dir, "admins.yaml"),
			PIXEL_MEMBERS_FILE: join(dir, "members.yaml"),
			PIXEL_GIT_SHA: "abcdef0",
			PIXEL_GIT_BRANCH: "test",
			PIXEL_PHONE_URL: "https://phone.example",
			PIXEL_PHONE_API_KEY: "x".repeat(32),
			PIXEL_PHONE_QUEUE_URL: "https://fake.queue.core.windows.net/phone-events",
		});
		return createInstance(config, logger, () => {
			throw new Error("lost lock");
		});
	}
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-10-14T17:00:00Z"));
		dir = mkdtempSync(join(tmpdir(), "pixel-worker-"));
		writeFileSync(join(dir, "admins.yaml"), `admins:\n  - ids: ["discord:${IDS.admin}"]\n`);
		writeFileSync(
			join(dir, "members.yaml"),
			`members:\n  - ids: ["discord:${IDS.admin}"]\n    tier: member\n  - ids: ["discord:${IDS.member}"]\n    tier: member\n    capabilities: [schedule-posts, doorbell]\n`,
		);
		clients = [];
		status = [];
		vi.stubGlobal("fetch", async (url: string) =>
			String(url).startsWith("https://phone.example/") ? accept() : Response.json({ open: false }),
		);
		vi.mocked(createAzureQueue).mockReturnValue({ receive, delete: vi.fn() });
		vi.mocked(createDiscordAdapter).mockImplementation((deps) => {
			clients.push(deps);
			const id = clients.length;
			return {
				async start() {
					deps.announcer.register({
						id: "test",
						async publish(a) {
							if (a.kind === "bot.status") status.push(`${id} ${a.phase}`);
						},
					});
					deps.channelPosts.use({
						post,
						visibleChannels: async () => new Set([IDS.guest]),
						check: vi.fn(),
						postAttendance: vi.fn(),
						editAttendance: vi.fn(),
						postDoorbell: vi.fn(),
						editDoorbell: vi.fn(),
					});
					deps.roles.attach({ holders, apply: vi.fn(), states: vi.fn(), inspect: vi.fn() });
					deps.onReady?.();
				},
				drain: async () => {},
				stop: async () => {
					status.push(`${id} disconnected`);
				},
				isReady: () => true,
			};
		});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps a single gateway, response, due post, role writer and queue reader through a pending post", async () => {
		const pending = Promise.withResolvers<void>();
		post.mockImplementationOnce(async () => {
			await pending.promise;
			return { url: "https://example.test/1", messageId: "1" };
		});
		new ScheduleStore({ file: join(dir, "schedules.yaml"), logger }).add({
			name: "Example",
			channelId: IDS.guest,
			channelName: "test",
			post: { kind: "message", text: "hello" },
			start: "2026-10-14T19:00",
			recurrence: { kind: "once" },
			paused: false,
			createdBy: { ref: `discord:${IDS.member}`, name: "Test" },
			createdAt: "2026-10-12T08:00:00.000Z",
			lastRunAt: null,
		});
		const a = instance(),
			b = instance();
		await a.start();
		const next = b.start();
		await vi.advanceTimersByTimeAsync(6000);
		expect(a.serving()).toBe(true);
		expect(b.ready()).toBe(true);
		expect(b.serving()).toBe(false);
		expect(clients).toHaveLength(1);
		const responses = await Promise.all(
			clients
				.filter((c) => c.isActive())
				.map((c) => c.dispatcher.dispatch({ actor: actor(), command: "ping", args: {} })),
		);
		expect(responses).toHaveLength(1);
		expect(holders).toHaveBeenCalledOnce();
		expect(post).toHaveBeenCalledOnce();
		expect(receive).toHaveBeenCalledTimes(7);
		const answer = () =>
			clients[0]?.dispatcher.act({
				actor: actor({ userId: IDS.member }),
				action: DOORBELL_ANSWER_ACTION,
				args: { call: "20261014-000000000001" },
			});
		await answer();
		expect(accept).toHaveBeenCalledOnce();
		const draining = a.stop();
		expect(clients[0]?.isActive()).toBe(false);
		expect(a.ready()).toBe(false);
		// An action previously admitted but still awaiting dispatch cannot send now.
		await answer();
		await vi.advanceTimersByTimeAsync(2000);
		expect(accept).toHaveBeenCalledOnce();
		expect(receive).toHaveBeenCalledTimes(7);
		expect(status).toEqual(["1 up", "1 down"]);
		expect(clients).toHaveLength(1);
		pending.resolve();
		await draining;
		a.release();
		await vi.advanceTimersByTimeAsync(1000);
		await next;
		expect(b.serving()).toBe(true);
		expect(status).toEqual(["1 up", "1 down", "1 disconnected", "2 up"]);
		expect(post).toHaveBeenCalledOnce();
		expect(info.mock.calls.filter(([fields]) => fields.event === "role_sync.applied")).toHaveLength(
			1,
		);
		expect(accept).toHaveBeenCalledOnce();
		await b.stop();
		b.release();
	});

	it("a login failure disconnects without goodbye, then a rollback can start", async () => {
		const disconnect = vi.fn();
		vi.mocked(createDiscordAdapter).mockReturnValueOnce({
			start: vi.fn().mockRejectedValue(new Error("login failed")),
			drain: vi.fn(),
			stop: disconnect,
			isReady: () => false,
		});
		const failed = instance();
		await expect(failed.start()).rejects.toThrow("login failed");
		expect(disconnect).toHaveBeenCalledOnce();
		expect(failed.ready()).toBe(false);
		expect(receive).not.toHaveBeenCalled();
		expect(holders).not.toHaveBeenCalled();
		failed.release();
		const rollback = instance();
		await rollback.start();
		expect(rollback.serving()).toBe(true);
		await rollback.stop();
		rollback.release();
	});
});
