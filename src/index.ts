import { mkdirSync } from "node:fs";
import * as Sentry from "@sentry/node";
import { loadConfig } from "./config.ts";
import { HOME_KINDS } from "./core/home-kinds/index.ts";
import { startHealthServer } from "./observability/health.ts";
import { createLogger } from "./observability/logger.ts";
import { logProcessFailures } from "./observability/process-logging.ts";
import { loadAccessConfig } from "./services/access-config.ts";
import { loadHomeDevices } from "./services/home-devices.ts";
import { createInstance } from "./worker.ts";

async function main(): Promise<void> {
	const config = loadConfig();
	const logger = createLogger(config);
	logProcessFailures(logger);
	// Validate before advertising readiness to replace a working revision.
	// The worker re-reads these and all mutable state after the previous writer exits.
	loadAccessConfig(config.access);
	if (config.homeAssistant) loadHomeDevices(config.homeAssistantDir, HOME_KINDS);
	mkdirSync(config.dataDir, { recursive: true });
	const instance = createInstance(config, logger, () => process.exit(1));
	// The last synchronous operation, even after failed startup or a timed-out drain.
	process.once("exit", instance.release);
	const health = startHealthServer(config.healthPort, instance.ready, instance.serving);
	let stopping = false;
	const shutdown = async (signal: string) => {
		if (stopping) return;
		stopping = true;
		logger.info({ event: "shutdown", signal }, "shutting down");
		setTimeout(() => process.exit(1), 25_000).unref();
		try {
			await instance.stop();
			health.close();
			await Sentry.flush(2000);
			process.exit(0);
		} catch (error) {
			logger.error({ event: "shutdown.failed", err: error }, "couldn't finish shutdown");
			process.exit(1);
		}
	};
	process.on("SIGINT", () => void shutdown("SIGINT"));
	process.on("SIGTERM", () => void shutdown("SIGTERM"));

	await instance.start();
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
