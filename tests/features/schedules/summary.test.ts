import { describe, expect, it } from "vitest";
import { parseLocal } from "../../../src/core/recurrence.ts";
import {
	describeOutcome,
	fingerprintTiming,
	listOutcome,
	listScheduleDescription,
	scheduleSummaryLine,
	shortWhen,
} from "../../../src/features/schedules/summary.ts";
import type { Schedule } from "../../../src/services/schedules.ts";

const AMS = "Europe/Amsterdam";

function local(typed: string) {
	const time = parseLocal(typed);
	if (!time) throw new Error("Invalid test date");
	return time;
}

const schedule = (over: Partial<Schedule> = {}): Schedule =>
	({
		id: "abc234",
		name: "Pizza",
		channelId: "100000000000000050",
		channelName: "general",
		post: { kind: "message", text: "Hi" },
		start: "2026-10-16T08:00",
		recurrence: { kind: "weekly", everyWeeks: 1, days: ["fri"] },
		paused: false,
		createdBy: { ref: "discord:1", name: "Ada" },
		createdAt: "2026-10-12T08:00:00.000Z",
		lastRunAt: null,
		...over,
	}) as Schedule;

describe("scheduleSummaryLine", () => {
	it("describes a weekly post without a conflicting date (#303)", () => {
		const start = local("2026-10-16T08:00");
		const line = scheduleSummaryLine({
			channelName: "general",
			start,
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["fri"] },
			next: new Date("2026-10-16T06:00:00Z"),
			zone: AMS,
			draft: true,
		});
		expect(line).toContain("Would post every Friday at **08:00** in #general");
		expect(line).toContain("next on **Fri 16 Oct**");
		expect(line).not.toMatch(/When/i);
	});

	it("describes fortnightly and monthly repeats", () => {
		const start = local("2026-10-16T08:00");
		expect(
			scheduleSummaryLine({
				channelName: "general",
				start,
				recurrence: { kind: "weekly", everyWeeks: 2, days: ["fri"] },
				next: new Date("2026-10-16T06:00:00Z"),
				zone: AMS,
			}),
		).toContain("Posts every other week on Friday at **08:00**");
		expect(
			scheduleSummaryLine({
				channelName: "general",
				start: local("2026-10-14T19:00"),
				recurrence: { kind: "monthly", everyMonths: 1 },
				next: new Date("2026-10-14T17:00:00Z"),
				zone: AMS,
			}),
		).toContain("Posts monthly on the 14th at **19:00**");
		expect(
			scheduleSummaryLine({
				channelName: "general",
				start: local("2026-10-14T19:00"),
				recurrence: { kind: "monthly", everyMonths: 2 },
				next: undefined,
				zone: AMS,
			}),
		).toContain("Posts every other month on the 14th at **19:00** in #general");
	});

	it("describes a one-off without a next clause", () => {
		const start = local("2026-10-14T19:00");
		const line = scheduleSummaryLine({
			channelName: "general",
			start,
			recurrence: { kind: "once" },
			next: new Date("2026-10-14T17:00:00Z"),
			zone: AMS,
		});
		expect(line).toContain("Posts once on **Wed 14 Oct 2026, 19:00** in #general");
		expect(line).not.toContain("next on");
	});
});

describe("listScheduleDescription", () => {
	it("includes next run and last outcome when present", () => {
		const description = listScheduleDescription(
			schedule({
				lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "posted" },
			}),
			{ next: new Date("2026-10-16T06:00:00Z"), zone: AMS },
		);
		expect(description).toContain("#general");
		expect(description).toContain("next Fri 16 Oct 08:00");
		expect(description).toContain("posted");
		expect(description).toContain("weekly on Friday");
		expect([...description].length).toBeLessThanOrEqual(100);
	});

	it("says paused without inventing a next run", () => {
		expect(
			listScheduleDescription(schedule({ paused: true, recurrence: { kind: "once" } }), {
				next: undefined,
				zone: AMS,
			}),
		).toBe("#general · paused · once");
	});

	it("labels fortnightly and monthly, and names another creator", () => {
		expect(
			listScheduleDescription(
				schedule({
					recurrence: { kind: "weekly", everyWeeks: 2, days: ["sat"] },
					start: "2026-10-17T08:00",
				}),
				{ next: new Date("2026-10-17T06:00:00Z"), zone: AMS, byOther: "Sam" },
			),
		).toContain("every 2 weeks on Saturday · by Sam");
		expect(
			listScheduleDescription(
				schedule({
					recurrence: { kind: "monthly", everyMonths: 2 },
					start: "2026-10-12T19:00",
				}),
				{ next: new Date("2026-10-12T17:00:00Z"), zone: AMS },
			),
		).toContain("every 2 months on the 12th");
		expect(
			listScheduleDescription(
				schedule({
					recurrence: { kind: "monthly", everyMonths: 1 },
					start: "2026-10-12T19:00",
				}),
				{ next: undefined, zone: AMS },
			),
		).toContain("finished · monthly on the 12th");
	});

	it("trims descriptions that would exceed Discord's 100-character limit", () => {
		const description = listScheduleDescription(
			schedule({
				channelName: "a-very-long-channel-name-that-eats-the-budget",
				recurrence: { kind: "weekly", everyWeeks: 2, days: ["mon", "tue", "wed", "thu", "fri"] },
				lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "skipped", reason: "too_late" },
			}),
			{
				next: new Date("2026-10-16T06:00:00Z"),
				zone: AMS,
				byOther: "Someone with a long display name",
			},
		);
		expect([...description].length).toBe(100);
		expect(description.endsWith("…")).toBe(true);
	});
});

describe("listOutcome / describeOutcome", () => {
	it("covers each result code", () => {
		expect(listOutcome(schedule())).toBeUndefined();
		expect(
			listOutcome(schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "posted" } })),
		).toBe("posted");
		expect(
			listOutcome(schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "skipped" } })),
		).toBe("skipped");
		expect(
			listOutcome(schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "failed" } })),
		).toBe("failed");
		expect(
			listOutcome(schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "paused" } })),
		).toBe("paused");
	});

	it("writes detail wording with safe reasons", () => {
		expect(describeOutcome(schedule(), AMS)).toBeUndefined();
		expect(
			describeOutcome(
				schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "posted" } }),
				AMS,
			),
		).toContain("**posted**");
		expect(
			describeOutcome(
				schedule({
					lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "skipped", reason: "too_late" },
				}),
				AMS,
			),
		).toContain("too late");
		expect(
			describeOutcome(
				schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "failed" } }),
				AMS,
			),
		).toContain("**failed**");
		expect(
			describeOutcome(
				schedule({
					lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "paused", reason: "no_access" },
				}),
				AMS,
			),
		).toContain("creator lost access");
		expect(
			describeOutcome(
				schedule({ lastOutcome: { at: "2026-10-09T06:00:00.000Z", result: "skipped" } }),
				AMS,
			),
		).not.toContain("too late");
	});
});

describe("shortWhen / fingerprintTiming", () => {
	it("omits the clock time", () => {
		expect(shortWhen(local("2026-01-08T08:00"))).toBe("Thu 8 Jan");
	});

	it("fingerprints timing fields stably", () => {
		expect(
			fingerprintTiming({ repeat: "weekly", when: "", time: "08:00", days: ["fri", "mon"] }),
		).toBe("weekly||08:00|fri,mon");
		expect(fingerprintTiming({ repeat: "once", when: " wed ", time: "", days: undefined })).toBe(
			"once|wed||",
		);
	});
});
