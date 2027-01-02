import { describe, expect, it } from "vitest";
import {
	formatLocal,
	type LocalDateTime,
	nextOccurrence,
	parseLocal,
	type Recurrence,
	toLocal,
} from "../../../src/core/recurrence.ts";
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

/** Upcoming wall times in Amsterdam from `after`. */
function series(
	start: LocalDateTime,
	recurrence: Recurrence,
	after: Date,
	count: number,
): string[] {
	const out: string[] = [];
	let from = after;
	for (let i = 0; i < count; i++) {
		const next = nextOccurrence(start, recurrence, AMS, from);
		if (!next) break;
		out.push(formatLocal(toLocal(next, AMS)));
		from = next;
	}
	return out;
}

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

	it("keeps day 31 as the start anchor when the first post falls in February (#304)", () => {
		// Tuesday 10 February 2027, 12:00 Amsterdam — shorter month must not rewrite the day.
		const feb = new Date("2027-02-10T11:00:00Z");
		const start = nextMonthlyStart(31, { hour: 9, minute: 0 }, 1, feb, AMS);
		expect(start.day).toBe(31);
		expect(formatLocal(start)).toBe("2027-01-31T09:00");
		expect(series(start, { kind: "monthly", everyMonths: 1 }, feb, 3)).toEqual([
			"2027-02-28T09:00",
			"2027-03-31T09:00",
			"2027-04-30T09:00",
		]);
	});

	it("keeps day 31 for every-2-months when the first post is in a short month", () => {
		const feb = new Date("2027-02-10T11:00:00Z");
		const start = nextMonthlyStart(31, { hour: 9, minute: 0 }, 2, feb, AMS);
		expect(start.day).toBe(31);
		expect(formatLocal(start)).toBe("2026-12-31T09:00");
		expect(series(start, { kind: "monthly", everyMonths: 2 }, feb, 3)).toEqual([
			"2027-02-28T09:00",
			"2027-04-30T09:00",
			"2027-06-30T09:00",
		]);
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

	it("moves the first post to the upcoming Friday when changing a future Saturday (#301)", () => {
		const schedule = sampleSchedule({
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["sat"] },
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({
				...fields,
				days: ["fri"],
			}),
			schedule,
			NOW,
			AMS,
			messages,
		);
		expect(series(result.start, result.recurrence, NOW, 2)).toEqual([
			"2026-10-16T08:00",
			"2026-10-23T08:00",
		]);
		expect(result.recurrence).toEqual({ kind: "weekly", everyWeeks: 1, days: ["fri"] });
		expect(result.retimed).toBe(true);
	});

	it("allows an earlier selected day of the first active fortnight without changing weeks", () => {
		const schedule = sampleSchedule({
			start: "2026-10-24T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["sat"] },
		});
		const result = resolveTiming(
			{ ...timingFieldsFrom(schedule), days: ["sat", "fri"] },
			schedule,
			NOW,
			AMS,
			messages,
		);
		expect(series(result.start, result.recurrence, NOW, 3)).toEqual([
			"2026-10-23T08:00",
			"2026-10-24T08:00",
			"2026-11-06T08:00",
		]);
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

	it("keeps the calendar start when only the weekly time changes", () => {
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

	it("keeps fortnightly phase when only the time changes (#304)", () => {
		// Fri 15 Jan 2027 start → due Fri 29 Jan and Fri 12 Feb. Mid-week time edit
		// must not slip onto Fri 22 Jan / Fri 5 Feb.
		const midWeek = new Date("2027-01-20T11:00:00Z");
		const schedule = sampleSchedule({
			start: "2027-01-15T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["fri"] },
			lastRunAt: "2027-01-15T07:00:00.000Z",
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({ ...fields, time: "19:00" }),
			schedule,
			midWeek,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2027-01-15T19:00");
		expect(result.retimed).toBe(true);
		expect(series(result.start, result.recurrence, midWeek, 2)).toEqual([
			"2027-01-29T19:00",
			"2027-02-12T19:00",
		]);
	});

	it("keeps fortnightly phase when days change", () => {
		const midWeek = new Date("2027-01-20T11:00:00Z");
		const schedule = sampleSchedule({
			start: "2027-01-15T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["fri"] },
			lastRunAt: "2027-01-15T07:00:00.000Z",
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({ ...fields, days: ["thu", "fri"] }),
			schedule,
			midWeek,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2027-01-15T08:00");
		expect(series(result.start, result.recurrence, midWeek, 3)).toEqual([
			"2027-01-28T08:00",
			"2027-01-29T08:00",
			"2027-02-11T08:00",
		]);
	});

	it("keeps monthly day 31 when only the time changes in February (#304)", () => {
		const feb = new Date("2027-02-10T11:00:00Z");
		const schedule = sampleSchedule({
			start: "2027-01-31T09:00",
			recurrence: { kind: "monthly", everyMonths: 1 },
			lastRunAt: "2027-01-31T08:00:00.000Z",
		});
		const fields = timingFieldsFrom(schedule);
		expect(fields.when).toBe("31");
		const result = resolveTiming(
			baseDraft({ ...fields, time: "19:00" }),
			schedule,
			feb,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2027-01-31T19:00");
		expect(result.start.day).toBe(31);
		expect(series(result.start, result.recurrence, feb, 2)).toEqual([
			"2027-02-28T19:00",
			"2027-03-31T19:00",
		]);
	});

	it("keeps every-2-months phase when only the time changes", () => {
		const feb = new Date("2027-02-10T11:00:00Z");
		const schedule = sampleSchedule({
			start: "2026-12-31T09:00",
			recurrence: { kind: "monthly", everyMonths: 2 },
			lastRunAt: "2026-12-31T08:00:00.000Z",
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({ ...fields, time: "18:30" }),
			schedule,
			feb,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2026-12-31T18:30");
		expect(series(result.start, result.recurrence, feb, 2)).toEqual([
			"2027-02-28T18:30",
			"2027-04-30T18:30",
		]);
	});

	it("keeps the calendar day across a DST spring-forward on a time-only edit", () => {
		// Sunday 28 March 2027 is the Amsterdam spring-forward. Edit mid-week.
		const mid = new Date("2027-03-25T11:00:00Z");
		const schedule = sampleSchedule({
			start: "2027-03-21T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["sun"] },
			lastRunAt: "2027-03-21T07:00:00.000Z",
		});
		const fields = timingFieldsFrom(schedule);
		const result = resolveTiming(
			baseDraft({ ...fields, time: "09:00" }),
			schedule,
			mid,
			AMS,
			messages,
		);
		expect(formatLocal(result.start)).toBe("2027-03-21T09:00");
		expect(series(result.start, result.recurrence, mid, 1)).toEqual(["2027-03-28T09:00"]);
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

	it("stores day 31 (not Feb 28) when creating a monthly schedule in February", () => {
		const feb = new Date("2027-02-10T11:00:00Z");
		const result = resolveTiming(
			baseDraft({ repeat: "monthly", when: "31", time: "09:00" }),
			undefined,
			feb,
			AMS,
			messages,
		);
		expect(result.start.day).toBe(31);
		expect(formatLocal(result.start)).toBe("2027-01-31T09:00");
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
