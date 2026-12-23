import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "../../src/core/logger.ts";
import { KindSwitch } from "../../src/services/kind-switch.ts";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pixel-switch-"));
	file = join(dir, "data", "home-switches.state");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function logs() {
	const warn = vi.fn();
	const error = vi.fn();
	const logger = { ...silentLogger, warn, error };
	logger.child = () => logger;
	return { logger, warn, error };
}
const make = (logger = silentLogger) => new KindSwitch({ file, logger, switchable: ["door"] });

describe("KindSwitch", () => {
	it("starts with doors off and lights on when nothing has been saved", () => {
		const switches = make();
		expect(switches.isOn("door")).toBe(false);
		expect(switches.signal("door").aborted).toBe(true);
		expect(switches.isOn("light")).toBe(true);
	});

	it("switches a kind off and on, saying whether it changed, and leaves logging the change to the caller", () => {
		const { logger, warn } = logs();
		const switches = make(logger);
		expect(switches.set("door", true, "discord:1")).toEqual({ changed: true, saved: true });
		const old = switches.signal("door");
		const light = switches.signal("light");
		expect(switches.set("door", false, "discord:1")).toEqual({ changed: true, saved: true });
		expect(old.aborted).toBe(true);
		expect(light.aborted).toBe(false);
		expect(switches.isOn("door")).toBe(false);
		expect(switches.isOn("light")).toBe(true);
		expect(switches.set("door", false, "discord:1")).toEqual({ changed: false, saved: true });
		expect(switches.set("door", true, "discord:2")).toEqual({ changed: true, saved: true });
		expect(switches.isOn("door")).toBe(true);
		expect(old.aborted).toBe(true);
		expect(switches.signal("door").aborted).toBe(false);
		// The caller logs it with the actor's names (`/admin` → Doors), so it isn't logged twice.
		expect(warn).not.toHaveBeenCalled();
	});

	it("records who changed the switch and ignores enabled state after an unclean exit", () => {
		make().set("door", false, "discord:1");
		expect(make().isOn("door")).toBe(false);
		const text = readFileSync(file, "utf8");
		expect(text).toContain("off:");
		expect(text).toContain("changedBy: discord:1");
		make().set("door", true, "discord:1");
		expect(make().isOn("door")).toBe(false);
	});

	it("restores a saved enable across repeated clean restarts, then remembers a stop", () => {
		const first = make();
		first.set("door", true, "discord:1");
		const signal = first.signal("door");
		first.shutdown();
		expect(signal.aborted).toBe(true);
		const second = make();
		expect(second.isOn("door")).toBe(true);
		expect(second.signal("door").aborted).toBe(false);
		second.shutdown();
		const third = make();
		expect(third.isOn("door")).toBe(true);
		third.set("door", false, "discord:1");
		third.shutdown();
		expect(make().isOn("door")).toBe(false);
	});

	it("consumes the clean shutdown record before serving requests, even if the next run crashes", () => {
		const first = make();
		first.set("door", true, "discord:1");
		first.shutdown();
		expect(make().isOn("door")).toBe(true);
		const restarted = make();
		expect(restarted.isOn("door")).toBe(false);
		restarted.shutdown();
		expect(make().isOn("door")).toBe(false);
	});

	it("rejects a mismatched record and consumes it even when the main file is missing", () => {
		const switches = make();
		switches.set("door", true, "discord:1");
		switches.shutdown();
		const saved = readFileSync(file, "utf8");
		writeFileSync(file, "off: []\n");
		expect(make().isOn("door")).toBe(false);
		writeFileSync(`${file}.resume`, saved);
		rmSync(file);
		expect(make().isOn("door")).toBe(false);
		writeFileSync(file, saved);
		expect(make().isOn("door")).toBe(false);
	});

	it("fails closed and logs a failed shutdown write", () => {
		const { logger, error } = logs();
		const switches = make(logger);
		switches.set("door", true, "discord:1");
		mkdirSync(`${file}.resume.tmp`);
		switches.shutdown();
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({ event: "home.kind_switch_resume_failed" }),
			expect.any(String),
		);
		expect(make().isOn("door")).toBe(false);
	});

	it("leaves doors off if the clean shutdown record can't be read", () => {
		const { logger, error } = logs();
		make().set("door", true, "discord:1");
		mkdirSync(`${file}.resume`);
		expect(make(logger).isOn("door")).toBe(false);
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({ event: "home.kind_switch_unreadable", why: "resume" }),
			expect.any(String),
		);
	});

	it.each([
		["invalid YAML", "off: [door\n"],
		["the wrong shape", "off: door\n"],
		["unknown keys", "off: []\nextra: 1\n"],
	])("switches the switchable kinds off when the file has %s, and says so", (_label, text) => {
		mkdirSync(join(dir, "data"), { recursive: true });
		writeFileSync(file, text);
		writeFileSync(`${file}.resume`, text);
		const { logger, error } = logs();
		const switches = make(logger);
		expect(switches.isOn("door")).toBe(false);
		expect(switches.isOn("light")).toBe(true);
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({ event: "home.kind_switch_unreadable" }),
			expect.any(String),
		);
		// An admin switching it on rewrites the file, so it's fixed from then on.
		expect(switches.set("door", true, "discord:1").saved).toBe(true);
		expect(switches.isOn("door")).toBe(true);
		switches.shutdown();
		error.mockClear();
		expect(make(logger).isOn("door")).toBe(true);
		expect(error).not.toHaveBeenCalled();
	});

	it("switches off when the file can't be read at all", () => {
		mkdirSync(file, { recursive: true });
		expect(make().isOn("door")).toBe(false);
	});

	it("refuses to enable if saving fails and says so", () => {
		writeFileSync(join(dir, "data"), "a file where the directory should be");
		const { logger, error } = logs();
		const switches = make(logger);
		// The state can't be read either, so doors start off (fail closed).
		expect(switches.isOn("door")).toBe(false);
		expect(switches.set("door", true, "discord:1")).toEqual({ changed: false, saved: false });
		expect(switches.isOn("door")).toBe(false);
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({ event: "home.kind_switch_save_failed" }),
			expect.any(String),
		);
	});

	it("stops immediately even if the old enabled file survives a failed save and restart", () => {
		const first = make();
		expect(first.set("door", true, "discord:1").saved).toBe(true);
		first.shutdown();
		const switches = make();
		expect(switches.isOn("door")).toBe(true);
		const enabled = readFileSync(file, "utf8");
		expect(enabled).toContain("off: []");
		const signal = switches.signal("door");
		mkdirSync(`${file}.tmp`);
		expect(switches.set("door", false, "discord:1")).toEqual({ changed: true, saved: false });
		expect(signal.aborted).toBe(true);
		expect(switches.isOn("door")).toBe(false);
		expect(readFileSync(file, "utf8")).toBe(enabled);
		switches.shutdown();
		const restarted = make();
		expect(restarted.isOn("door")).toBe(false);
		expect(restarted.set("door", true, "discord:1")).toEqual({ changed: false, saved: false });
		expect(restarted.isOn("door")).toBe(false);
		rmSync(`${file}.tmp`, { recursive: true });
		expect(restarted.set("door", true, "discord:1")).toEqual({ changed: true, saved: true });
	});

	it("starts off if the state file disappears after an enable", () => {
		make().set("door", true, "discord:1");
		rmSync(file);
		expect(make().isOn("door")).toBe(false);
	});

	it("never reports success without a file", () => {
		const switches = new KindSwitch({ logger: silentLogger, switchable: ["door"] });
		expect(switches.set("door", true, "x")).toEqual({ changed: false, saved: false });
		expect(switches.set("door", false, "x")).toEqual({ changed: false, saved: false });
		expect(switches.isOn("door")).toBe(false);
	});
});
