import { mkdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { SubcommandDefinition } from "../../../src/core/command.ts";
import { silentLogger } from "../../../src/core/logger.ts";
import { createDoorsSubgroup, describeDoors } from "../../../src/features/admin/doors.ts";
import { context, IDS, principal } from "../../../src/testing/fixtures.ts";
import { armedSwitch } from "../../door-switch.ts";

function setup(saveFails = false) {
	const { switches, file } = armedSwitch();
	if (saveFails) mkdirSync(`${file}.tmp`);
	const reporter = { breadcrumb: vi.fn() };
	const warn = vi.fn();
	const logger = { ...silentLogger, warn };
	const group = createDoorsSubgroup({ switches, reporter });
	const run = (name: "on" | "off") =>
		(group.subcommands.find((s) => s.name === name) as SubcommandDefinition).handler(
			context({ principal: principal("admin", { userId: IDS.admin }), logger }),
		);
	return { switches, reporter, group, run, warn };
}

describe("/admin → Doors", () => {
	it("is admin-only at every level, and private", () => {
		const { group } = setup();
		expect(group.access.minTier).toBe("admin");
		expect(group.subcommands.map((s) => [s.name, s.access.minTier, s.private])).toEqual([
			["off", "admin", true],
			["on", "admin", true],
		]);
	});

	it("switches door control off and back on, saying what changed", async () => {
		const { switches, run } = setup();
		const reply = await run("off");
		expect(reply.text).toContain("Door control from Pixel is now **off**.");
		expect(reply.text).toContain("already sent may still take effect");
		expect(switches.isOn("door")).toBe(false);
		expect((await run("off")).text).toContain("Door control from Pixel was already **off**.");
		expect((await run("on")).text).toContain("Door control from Pixel is now **on**.");
		expect(switches.isOn("door")).toBe(true);
	});

	it("leaves a breadcrumb with who did it", async () => {
		const { run, reporter } = setup();
		await run("off");
		expect(reporter.breadcrumb).toHaveBeenCalledWith("home.kind_switched", "doors off", {
			user: `discord:${IDS.admin}`,
			saved: "true",
		});
	});

	it("logs each switch on the command's logger, naming the admin", async () => {
		const { run, warn } = setup();
		await run("off");
		expect(warn).toHaveBeenLastCalledWith(
			{
				event: "home.kind_switched",
				kind: "door",
				on: false,
				requestedOn: false,
				changed: true,
				saved: true,
				user: `discord:${IDS.admin}`,
				userName: "Test User",
				userHandle: "test-user",
			},
			"door control switched off",
		);
		await run("on");
		expect(warn).toHaveBeenLastCalledWith(
			expect.objectContaining({ event: "home.kind_switched", on: true, changed: true }),
			"door control switched on",
		);
		expect(warn).toHaveBeenCalledTimes(2);
	});

	it("warns when the switch couldn't be saved, and logs that it wasn't", async () => {
		const { run, warn, reporter, switches } = setup(true);
		expect((await run("off")).text).toContain("couldn't save");
		expect(switches.isOn("door")).toBe(false);
		const reply = await run("on");
		expect(reply.text).toContain("Door control remains off");
		expect(reply.text).not.toContain("**on**");
		expect(switches.isOn("door")).toBe(false);
		expect(warn).toHaveBeenLastCalledWith(
			expect.objectContaining({
				event: "home.kind_switched",
				requestedOn: true,
				on: false,
				changed: false,
				saved: false,
			}),
			"door switch save failed, control is off",
		);
		expect(reporter.breadcrumb).toHaveBeenLastCalledWith(
			"home.kind_switched",
			"doors off",
			expect.objectContaining({ saved: "false" }),
		);
	});

	it("shows the state for /admin", () => {
		const { switches } = setup();
		expect(describeDoors(switches)).toBe("Door control: on");
		switches.set("door", false, "x");
		expect(describeDoors(switches)).toBe(
			"Door control: **off** (`/admin` → Doors → **Switch door control on**)",
		);
	});
});
