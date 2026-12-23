import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { silentLogger } from "../src/core/logger.ts";
import { KindSwitch } from "../src/services/kind-switch.ts";
import { IDS } from "../src/testing/fixtures.ts";

/** Each test arms its own real switch, with no access to Pixel's data directory. */
export function armedSwitch() {
	const dir = mkdtempSync(join(tmpdir(), "pixel-doors-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "home-switches.state");
	const switches = new KindSwitch({ file, logger: silentLogger, switchable: ["door"] });
	if (!switches.set("door", true, `discord:${IDS.admin}`).saved)
		throw new Error("Cannot arm test switch");
	return { switches, file };
}
