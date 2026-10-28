import { join } from "node:path";
import * as Sentry from "@sentry/node";
import { createDiscordAdapter } from "./adapters/discord/index.ts";
import { HomeAssistantBackend } from "./adapters/home-assistant/backend.ts";
import { startMastodonPublisher } from "./adapters/mastodon/index.ts";
import { createOpenr } from "./adapters/openr/index.ts";
import { createAcceptClient } from "./adapters/pixel-phone/accept.ts";
import { createPixelPhoneReader } from "./adapters/pixel-phone/index.ts";
import { buildCore } from "./app.ts";
import { loadConfig } from "./config.ts";
import { type Stop, startFeatures } from "./core/feature.ts";
import { RoleSync } from "./core/role-sync.ts";
import { createBotStatus } from "./features/bot-status/index.ts";
import { loadBuildInfo } from "./observability/build-info.ts";
import { startHealthServer } from "./observability/health.ts";
import {
	type Heartbeat,
	planHeartbeat,
	sentryCheckIn,
	startHeartbeat,
} from "./observability/heartbeat.ts";
import { createLogger } from "./observability/logger.ts";
import { logProcessFailures } from "./observability/process-logging.ts";
import { createSentryFeedback } from "./observability/sentry-feedback.ts";
import { createSentryReporter } from "./observability/sentry-reporter.ts";
import { findMissingDevices } from "./services/home-devices.ts";
import { InstanceLease } from "./services/instance-lease.ts";

/** How often an instance checks whether another one has taken over (ADR 0021). */
const LEASE_CHECK_EVERY_MS = 5_000;

/** How often the role sync reads the Discord roles. */
const ROLE_SYNC_EVERY_MS = 60_000;

async function main(): Promise<void> {
	const config = loadConfig();
	const logger = createLogger(config);
	logProcessFailures(logger);
	const reporter = createSentryReporter();
	// Sends nothing until an admin logs in, or `start()` refreshes a saved session.
	const openr = createOpenr({
		openr: config.openr,
		sessionFile: join(config.dataDir, "openr-session.json"),
		logger,
		reporter,
	});
	const {
		access,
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
		...(openr ? { doorSystem: openr } : {}),
		...(config.pixelPhone
			? {
					doorbellAccept: createAcceptClient({
						url: config.pixelPhone.url,
						apiKey: config.pixelPhone.apiKey,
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
	let stopLeaseWatch: Stop = () => {};
	/** Set once a newer instance has taken over: this one answers nothing and waits to be stopped. */
	let standingBy = false;
	// During a deploy the old and new instance overlap; the newest one answers (ADR 0021).
	const lease = new InstanceLease({
		file: join(config.dataDir, "instance.lease"),
		logger,
		onLost: () => void standBy(),
	});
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
		isActive: () => lease.holds(),
		onReady: () => {
			// Take over from an instance still running from before this deploy, then start work.
			void lease
				.claim()
				.catch((error: unknown) => {
					// Answer anyway: an unreadable share must not take the bot down.
					logger.error({ event: "instance.claim_failed", err: error }, "couldn't claim the lease");
					reporter.captureBackground(error, "instance-lease");
				})
				.then(() => {
					if (standingBy) return;
					stopLeaseWatch = lease.watch(LEASE_CHECK_EVERY_MS);
					stopFeatures = startFeatures(features);
					if (pixelPhone) stopDoorbell = pixelPhone.start();
					if (roleSync) stopRoleSync = roleSync.start();
					heartbeat?.beat();
					// Say Pixel is online once Home Assistant has had a moment to connect, so the
					// status it posts is meaningful. Never holds anything up.
					void Promise.race([homeAssistantSettled(), delay(10_000)]).then(() => botStatus.up());
				});
		},
	});
	// Home Assistant connects in the background and reconnects forever, so it never holds up the
	// bot. It doesn't count towards health either: Home Assistant being down shouldn't restart Pixel.
	let homeAssistant: HomeAssistantBackend | undefined;
	const homeAssistantSettled = () => homeAssistant?.settled ?? Promise.resolve();
	if (config.homeAssistant) {
		const backend = new HomeAssistantBackend({ ...config.homeAssistant, logger });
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
	const health = startHealthServer(config.healthPort, () => discord.isReady());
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

	/** Stops everything that answers or posts, and leaves Discord, so only the newer instance does. */
	async function standBy(): Promise<void> {
		if (standingBy || stopping) return;
		standingBy = true;
		stopLeaseWatch();
		stopDoorbell();
		stopFeatures();
		stopRoleSync();
		heartbeat?.stop();
		spaceStatus.stop();
		stopOpenr?.();
		homeAssistant?.close();
		await discord.stop();
	}

	let stopping = false;
	const shutdown = async (signal: string) => {
		if (stopping) return;
		stopping = true;
		logger.info({ event: "shutdown", signal, standingBy }, "shutting down");
		// Say goodbye while still connected, but never let it hold up the shutdown. An instance
		// that is standing by says nothing: the newer one is online.
		if (!standingBy) {
			await Promise.race([botStatus.down("restarting or shutting down"), delay(5000)]);
		}
		stopLeaseWatch();
		stopDoorbell();
		stopFeatures();
		stopRoleSync();
		heartbeat?.stop();
		spaceStatus.stop();
		stopOpenr?.();
		homeAssistant?.close();
		if (!standingBy) await discord.stop();
		health.close();
		await Sentry.flush(2000);
		process.exit(0);
	};
	process.on("SIGINT", () => void shutdown("SIGINT"));
	process.on("SIGTERM", () => void shutdown("SIGTERM"));

	await discord.start();
}

main().catch(async (error: unknown) => {
	// Config and access errors carry safe, actionable messages; print them plainly.
	process.stderr.write(
		`Pixel failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
	);
	Sentry.captureException(error);
	await Sentry.flush(2000);
	process.exit(1);
});

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
