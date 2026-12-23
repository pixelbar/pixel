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
	const error = vi.fn();
	const logger = { ...silentLogger, warn, error };
	const send = vi.fn(async (_id: string, _text: string) => {});
	const discord = new Map([
		[IDS.admin, "admin"],
		[IDS.member, "member"],
		[IDS.friend, "friend"],
		["100000000000000005", "admin"],
	] as const);
	const group = createDoorsSubgroup({
		switches,
		reporter,
		env: "dev",
		directMessages: { send },
		access: { view: { discord } },
	});
	const run = (name: "on" | "off") =>
		(group.subcommands.find((s) => s.name === name) as SubcommandDefinition).handler(
			context({ principal: principal("admin", { userId: IDS.admin }), logger }),
		);
	return { switches, reporter, group, run, warn, send, error };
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
		const { switches, run, send } = setup();
		const reply = await run("off");
		expect(reply.text).toContain("Door control from Pixel is now **off**.");
		expect(reply.text).toContain("already sent may still take effect");
		expect(switches.isOn("door")).toBe(false);
		expect((await run("off")).text).toContain("Door control from Pixel was already **off**.");
		expect((await run("on")).text).toContain("Door control from Pixel is now **on**.");
		expect(switches.isOn("door")).toBe(true);
		expect(send).not.toHaveBeenCalled();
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

	it.each(["on", "off"] as const)(
		"alerts only admins on a failed %s save even if one inbox is closed",
		async (requested) => {
			const { run, send, error, switches } = setup(true);
			send.mockRejectedValueOnce(new Error("closed inbox"));
			const reply = await run(requested);
			expect(reply.private).toBe(true);
			expect(reply.text).toContain("a restart could turn it back on");
			expect(describeDoors(switches)).toContain("off, unsaved");
			expect(send.mock.calls.map(([id]) => id)).toEqual([IDS.admin, "100000000000000005"]);
			for (const [, alert] of send.mock.calls) {
				expect(alert).toContain("Pixel (dev)");
				expect(alert).toContain("Shut down Pixel");
				expect(alert).toContain("already sent may still take effect");
			}
			expect(error).toHaveBeenCalledWith(
				{ event: "home.kind_switch_alert_failed", recipient: `discord:${IDS.admin}` },
				expect.any(String),
			);
		},
	);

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
