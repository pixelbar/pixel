import { describe, expect, it } from "vitest";
import { formatLocal, parseLocal } from "../../../src/core/recurrence.ts";
import { timeOfDayRefusal, whenRefusal } from "../../../src/core/time-help.ts";
import type { Draft } from "../../../src/features/schedules/drafts.ts";
import {
	nextMonthlyStart,
	nextWeeklyStart,
	parseMonthDay,
	resolveTiming,
	timingFieldsFrom,
	timingShownOf,
} from "../../../src/features/schedules/timing.ts";
import type { Schedule } from "../../../src/services/schedules.ts";

const AMS = "Europe/Amsterdam";
// Monday 12 October 2026, 10:00 Amsterdam
const NOW = new Date("2026-10-12T08:00:00Z");

const messages = {
	badTime: (problem: Parameters<typeof whenRefusal>[0], zone: string) =>
		whenRefusal(problem, { field: "When", zone, hint: "x" }),
	badClock: (zone: string) => timeOfDayRefusal({ field: "Time", zone, hint: "x" }),
	badMonthDay: "bad month day",
	needDays: "need days",
	nothingLeft: "nothing left",
};

const baseDraft = (over: Partial<Draft> = {}): Draft =>
	({
		id: "draft01",
		owner: "discord:1",
		kind: "message",
		when: "",
		time: "",
		repeat: "once",
		text: "Hi",
		question: "",
		answers: "",
		closeMode: "duration",
		durationHours: 24,
		multiple: false,
		...over,
	}) as Draft;

const sampleSchedule = (over: Partial<Schedule> = {}): Schedule =>
	({
		id: "abc234",
		name: "Pizza",
		channelId: "100000000000000050",
		channelName: "general",
		post: { kind: "message", text: "Hi" },
		start: "2026-10-17T08:00",
		recurrence: { kind: "weekly", everyWeeks: 1, days: ["sat"] },
		paused: false,
		createdBy: { ref: "discord:1", name: "Ada" },
		createdAt: NOW.toISOString(),
		lastRunAt: null,
		...over,
	}) as Schedule;

describe("nextWeeklyStart", () => {
	it("picks the next selected weekday at the given time (#303)", () => {
		// Monday 10:00 → next Friday 08:00
		const start = nextWeeklyStart(["fri"], { hour: 8, minute: 0 }, NOW, AMS);
		expect(formatLocal(start)).toBe("2026-10-16T08:00");
	});

	it("uses later today when that weekday and time are still ahead", () => {
		const start = nextWeeklyStart(["mon"], { hour: 19, minute: 0 }, NOW, AMS);
		expect(formatLocal(start)).toBe("2026-10-12T19:00");
	});
});

describe("nextMonthlyStart / parseMonthDay", () => {
	it("reads day-of-month forms", () => {
		expect(parseMonthDay("14")).toBe(14);
		expect(parseMonthDay("14th")).toBe(14);
		expect(parseMonthDay("the 3rd")).toBe(3);
		expect(parseMonthDay("0")).toBeUndefined();
		expect(parseMonthDay("32")).toBeUndefined();
	});

	it("finds the next month day after now", () => {
		const start = nextMonthlyStart(14, { hour: 19, minute: 0 }, 1, NOW, AMS);
		expect(formatLocal(start)).toBe("2026-10-14T19:00");
	});
});

describe("resolveTiming", () => {
	it("derives weekly start from days and time with no separate date", () => {
		const result = resolveTiming(
			baseDraft({ repeat: "weekly", days: ["fri"], time: "08:00" }),
			undefined,
			NOW,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-10-16T08:00");
		expect(result.recurrence).toEqual({ kind: "weekly", everyWeeks: 1, days: ["fri"] });
		expect(result.retimed).toBe(true);
	});

	it("keeps savedStart when an edit leaves timing alone (migration / #303)", () => {
		const schedule = sampleSchedule({
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["sat"] },
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({
				editing: schedule.id,
				...fields,
			}),
			schedule,
			NOW,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-10-17T08:00");
		expect(result.recurrence).toEqual(schedule.recurrence);
		expect(result.retimed).toBe(false);
	});

	it("keeps fortnightly week alignment when timing is unchanged", () => {
		const schedule = sampleSchedule({
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["sat"] },
			lastRunAt: "2026-10-17T06:00:00.000Z",
		});
		const fields = timingFieldsFrom(schedule);
		expect(fields.repeat).toBe("fortnightly");
		const result = resolveTiming(baseDraft({ ...fields }), schedule, NOW, AMS, messages);
		expect(result.start).toEqual(parseLocal("2026-10-17T08:00"));
		expect(result.retimed).toBe(false);
	});

	it("recomputes start when weekly days change (makes #301 impossible)", () => {
		const schedule = sampleSchedule({
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["sat"] },
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({
				...fields,
				days: ["fri"],
				// fingerprint no longer matches timingAsShown
			}),
			schedule,
			NOW,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-10-16T08:00");
		expect(result.recurrence).toEqual({ kind: "weekly", everyWeeks: 1, days: ["fri"] });
		expect(result.retimed).toBe(true);
	});

	it("reads a one-off When as a date and time", () => {
		const result = resolveTiming(
			baseDraft({ repeat: "once", when: "wed 19:00" }),
			undefined,
			NOW,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-10-14T19:00");
		expect(result.recurrence).toEqual({ kind: "once" });
	});

	it("recomputes start when only the weekly time changes", () => {
		const schedule = sampleSchedule({
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["sat"] },
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({
				...fields,
				time: "19:00",
			}),
			schedule,
			NOW,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-10-17T19:00");
		expect(result.recurrence).toEqual(schedule.recurrence);
		expect(result.retimed).toBe(true);
	});

	it("reads monthly day-of-month plus a time", () => {
		const result = resolveTiming(
			baseDraft({ repeat: "monthly", when: "14", time: "19:00" }),
			undefined,
			NOW,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-10-14T19:00");
		expect(result.recurrence).toEqual({ kind: "monthly", everyMonths: 1 });
	});
});

describe("timingShownOf / timingFieldsFrom", () => {
	it("round-trips a weekly schedule's edit prefills", () => {
		const schedule = sampleSchedule();
		const fields = timingFieldsFrom(schedule);
		expect(fields.time).toBe("08:00");
		expect(fields.days).toEqual(["sat"]);
		expect(fields.when).toBe("");
		expect(timingShownOf(fields)).toBe(fields.timingAsShown);
	});
});
