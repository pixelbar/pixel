import { join } from "node:path";
import { createDiscordAdapter } from "./adapters/discord/index.ts";
import { HomeAssistantBackend } from "./adapters/home-assistant/backend.ts";
import { startMastodonPublisher } from "./adapters/mastodon/index.ts";
import { createOpenr } from "./adapters/openr/index.ts";
import { createAcceptClient } from "./adapters/pixel-phone/accept.ts";
import { createPixelPhoneReader } from "./adapters/pixel-phone/index.ts";
import { buildCore } from "./app.ts";
import type { Config } from "./config.ts";
import { type Stop, startFeatures } from "./core/feature.ts";
import type { Logger } from "./core/logger.ts";
import { RoleSync } from "./core/role-sync.ts";
import { createBotStatus } from "./features/bot-status/index.ts";
import { loadBuildInfo } from "./observability/build-info.ts";
import {
	type Heartbeat,
	planHeartbeat,
	sentryCheckIn,
	startHeartbeat,
} from "./observability/heartbeat.ts";
import { createSentryFeedback } from "./observability/sentry-feedback.ts";
import { createSentryReporter } from "./observability/sentry-reporter.ts";
import { findMissingDevices } from "./services/home-devices.ts";
import { InstanceLease } from "./services/instance-lease.ts";

/** How often the role sync reads the Discord roles. */
const ROLE_SYNC_EVERY_MS = 60_000;

/** One process, one claim. Release only from the synchronous exit hook. */
export function createInstance(config: Config, logger: Logger, lost: () => void) {
	const stop = new AbortController();
	const lease = new InstanceLease(config.dataDir, logger, lost);
	let worker: ReturnType<typeof createWorker> | undefined;
	const serving = () => !stop.signal.aborted && !!worker?.serving();
	return {
		serving,
		ready: () => serving() || (!stop.signal.aborted && lease.waitingReady),
		async start() {
			if (!(await lease.acquire(stop.signal)) || stop.signal.aborted) return;
			worker = createWorker(config, logger, () => lease.holds());
			try {
				await worker.start();
			} catch (error) {
				if (stop.signal.aborted) return;
				await worker.stop();
				throw error;
			}
		},
		stop() {
			stop.abort();
			return worker?.stop();
		},
		release: () => lease.release(),
	};
}

/** Construct only after taking the lock. Even building the core can write shared files. */
function createWorker(config: Config, logger: Logger, owns: () => boolean) {
	let stopping = false;
	let serving = false;
	const active = () => !stopping && owns();
	// Check again at the actual HTTP call, including after a session refresh.
	const guardedFetch: typeof fetch = async (input, init) => {
		if (!active()) throw new Error("Pixel is stopping");
		return fetch(input, init);
	};
	const reporter = createSentryReporter();
	// Sends nothing until an admin logs in, or `start()` refreshes a saved session.
	const openr = createOpenr({
		openr: config.openr,
		fetch: guardedFetch,
		sessionFile: join(config.dataDir, "openr-session.json"),
		logger,
		reporter,
	});
	const {
		access,
		switches,
		dispatcher,
		registry,
		spaceStatus,
		announcer,
		announcementRoutes,
		announcementRouteStore,
		calendar,
		channelPosts,
		roles,
		capabilityNotify,
		directMessages,
		doorbell,
		home,
		homeDevices,
		features,
	} = buildCore(config, logger, reporter, {
		feedback: createSentryFeedback(),
		fetch: guardedFetch,
		...(openr ? { doorSystem: openr } : {}),
		...(config.pixelPhone
			? {
					doorbellAccept: createAcceptClient({
						url: config.pixelPhone.url,
						apiKey: config.pixelPhone.apiKey,
						fetch: guardedFetch,
					}),
				}
			: {}),
	});

	logger.info(
		{ event: "startup", commands: registry.all().length, access: access.view.counts },
		"starting Pixel",
	);

	const build = loadBuildInfo(config);
	const botStatus = createBotStatus({
		announcer,
		build,
		startedAt: new Date(),
		home,
		spaceStatus,
		logger,
	});
	logger.info({ event: "build", ...build }, "build info");

	// Background work (e.g. announcing space changes) starts once Discord is ready,
	// so the announcement publishers exist before the first change is announced.
	let stopFeatures: Stop = () => {};
	let stopRoleSync: Stop = () => {};
	let stopDoorbell: Stop = () => {};
	// pixel-phone's call events. Read once the features that post them have started.
	const pixelPhone = createPixelPhoneReader({
		config: config.pixelPhone,
		events: doorbell,
		logger,
		reporter,
	});
	// Reads the mapped roles back into members.yaml. Only with DISCORD_ROLE_SYNC=on.
	const roleSync = config.discord.roleSync
		? new RoleSync({ access, roles, logger, reporter, everyMs: ROLE_SYNC_EVERY_MS })
		: undefined;
	if (!roleSync) logger.info({ event: "role_sync.off" }, "role sync is off");
	let heartbeat: Heartbeat | undefined;
	const discord = createDiscordAdapter({
		token: config.discord.token,
		guildId: config.discord.guildId,
		dispatcher,
		logger,
		botStatusStateFile: join(config.dataDir, "bot-status.state"),
		announcementPostsDir: join(config.dataDir, "announcement-posts"),
		announcementRouteStore,
		announcementRoutes,
		announcer,
		calendar,
		channelPosts,
		roles,
		capabilityNotify,
		directMessages,
		roleMapping: config.discord.roles,
		reportError: (error, actor) => reporter.captureBackground(error, "discord", actor),
		isActive: active,
		onReady: () => {
			if (!active()) return;
			serving = true;
			logger.info({ event: "instance.serving" }, "accepting Discord interactions");
			stopFeatures = startFeatures(features, active);
			if (pixelPhone) stopDoorbell = pixelPhone.start(active);
			if (roleSync) stopRoleSync = roleSync.start(active);
			heartbeat?.beat();
			// Say Pixel is online once Home Assistant has had a moment to connect, so the
			// status it posts is meaningful. Never holds anything up.
			void Promise.race([homeAssistantSettled(), delay(10_000)]).then(() =>
				active() && serving ? botStatus.up() : undefined,
			);
		},
	});
	// Home Assistant connects in the background and reconnects forever, so it never holds up the
	// bot. It doesn't count towards health either: Home Assistant being down shouldn't restart Pixel.
	let homeAssistant: HomeAssistantBackend | undefined;
	const homeAssistantSettled = () => homeAssistant?.settled ?? Promise.resolve();
	if (config.homeAssistant) {
		const backend = new HomeAssistantBackend({ ...config.homeAssistant, logger, isActive: active });
		homeAssistant = backend;
		home.attach(backend);
		backend.settled
			.then(async () => {
				if ((await home.check()).kind === "connecting") {
					// The first attempt couldn't reach it. It keeps trying in the background: say so
					// once, then check the login and the devices when it does connect.
					reporter.captureBackground(
						new Error("Couldn't connect to Home Assistant at startup. Still trying."),
						"home-assistant",
					);
					await backend.connected;
					await home.check();
				}
				// A typo in the devices file shows up as a warning, never a failure.
				const missing = await findMissingDevices(homeDevices.view, home);
				if (missing && missing.length > 0) {
					logger.warn(
						{ event: "home.devices_missing", devices: missing },
						"some devices' entities weren't found in Home Assistant",
					);
				}
			})
			.catch((error: unknown) => reporter.captureBackground(error, "home-assistant"));
	} else {
		logger.info({ event: "home.unconfigured" }, "Home Assistant isn't configured");
	}
	// Outbound only. Missing config leaves it off; a later outage is reported and never
	// blocks Discord. Registered before Discord connects so it exists when features start.
	startMastodonPublisher({ mastodon: config.mastodon, announcer, logger });
	// Keeps a saved OpenR session alive from the start, so the doors work as soon as Discord does.
	const stopOpenr = openr?.start();
	// Check in with Sentry while healthy, so it can alert when Pixel goes quiet (a crash, a
	// hang, the host going down). Only with Sentry set up, and never from a laptop.
	const heartbeatPlan = planHeartbeat(config);
	if ("monitorSlug" in heartbeatPlan) {
		heartbeat = startHeartbeat({
			intervalMs: heartbeatPlan.intervalMinutes * 60_000,
			isHealthy: () => discord.isReady(),
			checkIn: sentryCheckIn(heartbeatPlan.monitorSlug, heartbeatPlan.intervalMinutes),
			logger,
		});
	} else {
		logger.info({ event: "heartbeat.off", reason: heartbeatPlan.off }, "heartbeat is off");
	}
	spaceStatus.start();

	return {
		async start() {
			let timer: NodeJS.Timeout | undefined;
			try {
				await Promise.race([
					discord.start(),
					new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(new Error("Discord startup timed out")), 90_000);
					}),
				]);
			} finally {
				clearTimeout(timer);
			}
		},
		serving: () => serving && !stopping && discord.isReady(),
		async stop() {
			if (stopping) return;
			stopping = true;
			// Close admission and cancel unsent device actions synchronously. Keep the
			// gateway for replies and this run's status edit until the drain completes.
			switches.retire();
			const drains = [
				discord.drain(),
				stopDoorbell(),
				stopFeatures(),
				stopRoleSync(),
				stopOpenr?.(),
			];
			heartbeat?.stop();
			spaceStatus.stop();
			homeAssistant?.close();
			if (serving && owns())
				drains.push(Promise.race([botStatus.down("restarting or shutting down"), delay(5000)]));
			await Promise.race([Promise.allSettled(drains), delay(15_000)]);
			await discord.stop();
			logger.info({ event: "instance.disconnected" }, "disconnected from Discord");
		},
	};
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
