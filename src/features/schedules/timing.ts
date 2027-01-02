import { UserFacingError } from "../../core/errors.ts";
import {
	daysInMonth,
	formatLocal,
	type LocalDateTime,
	nextOccurrence,
	parseLocal,
	type Recurrence,
	toInstant,
	toLocal,
	WEEKDAYS,
	type Weekday,
	weekdayOf,
} from "../../core/recurrence.ts";
import {
	formatTimeOfDay,
	parseTimeOfDay,
	readWhen,
	type TimeOfDay,
	type WhenProblem,
} from "../../core/when.ts";
import type { Schedule } from "../../services/schedules.ts";
import type { Draft } from "./drafts.ts";
import { fingerprintTiming } from "./summary.ts";

/**
 * Turns a draft's timing answers into a stored start + recurrence (#303).
 *
 * Once: a date and time. Weekly/fortnightly: days + a time of day (no separate
 * date that can contradict the days). Monthly: day-of-month + a time. When an
 * edit leaves timing alone, the saved start is kept so existing schedules keep
 * posting at the same times. Time-only (and same-interval days) edits keep the
 * week/month phase of `savedStart`; monthly start always stores the intended
 * day-of-month, never a shorter month's clamped day (#304).
 */

type Repeat = "once" | "weekly" | "fortnightly" | "monthly" | "every-2-months";

export type TimingFields = Pick<Draft, "timingAsShown" | "savedStart"> & {
	repeat: Repeat;
	when: string;
	time: string;
	days?: readonly Weekday[];
};

export type TimingResult = {
	start: LocalDateTime;
	recurrence: Recurrence;
	retimed: boolean;
};

export function recurrenceFor(
	repeat: Repeat,
	start: LocalDateTime,
	days: readonly Weekday[] | undefined,
): Recurrence {
	switch (repeat) {
		case "weekly":
		case "fortnightly":
			return {
				kind: "weekly",
				everyWeeks: repeat === "weekly" ? 1 : 2,
				days: days && days.length > 0 ? [...days] : [weekdayOf(start)],
			};
		case "monthly":
			return { kind: "monthly", everyMonths: 1 };
		case "every-2-months":
			return { kind: "monthly", everyMonths: 2 };
		default:
			return { kind: "once" };
	}
}

export function resolveTiming(
	draft: TimingFields,
	schedule: Schedule | undefined,
	now: Date,
	zone: string,
	messages: {
		badTime: (problem: WhenProblem, zone: string) => string;
		badClock: (zone: string) => string;
		badMonthDay: string;
		needDays: string;
		nothingLeft: string;
	},
): TimingResult {
	const unchanged =
		schedule !== undefined &&
		draft.timingAsShown !== undefined &&
		fingerprintTiming({
			repeat: draft.repeat,
			when: draft.when,
			time: draft.time,
			days: draft.days,
		}) === draft.timingAsShown;

	if (unchanged && draft.savedStart) {
		const start = parseLocal(draft.savedStart) as LocalDateTime;
		// The form shows weekdays in calendar order. Preserve a saved list's order
		// when it represents the same days so a content edit never resets lastRunAt.
		const saved = schedule.recurrence;
		const days =
			saved.kind === "weekly" &&
			draft.days &&
			[...saved.days].sort().join(",") === [...draft.days].sort().join(",")
				? saved.days
				: draft.days;
		const recurrence = recurrenceFor(draft.repeat, start, days);
		const retimed =
			formatLocal(start) !== schedule.start ||
			JSON.stringify(recurrence) !== JSON.stringify(schedule.recurrence);
		assertHasNext({ ...schedule, start: formatLocal(start), recurrence }, zone, now, messages);
		return { start, recurrence, retimed };
	}

	if (draft.repeat === "once") {
		const read = readWhen(draft.when, now, zone);
		if (!read.ok) throw new UserFacingError(messages.badTime(read.problem, zone));
		const start = read.at;
		const recurrence: Recurrence = { kind: "once" };
		if (!schedule) return { start, recurrence, retimed: true };
		assertHasNext({ ...schedule, start: formatLocal(start), recurrence }, zone, now, messages);
		return {
			start,
			recurrence,
			retimed:
				formatLocal(start) !== schedule.start ||
				JSON.stringify(recurrence) !== JSON.stringify(schedule.recurrence),
		};
	}

	if (draft.repeat === "weekly" || draft.repeat === "fortnightly") {
		const days = draft.days;
		if (!days || days.length === 0) throw new UserFacingError(messages.needDays);
		const clock = parseTimeOfDay(draft.time);
		if (!clock) throw new UserFacingError(messages.badClock(zone));
		const everyWeeks = draft.repeat === "weekly" ? 1 : 2;
		const saved = draft.savedStart ? parseLocal(draft.savedStart) : undefined;
		const prior = schedule?.recurrence;
		let start: LocalDateTime;
		if (saved && prior?.kind === "weekly" && prior.everyWeeks === everyWeeks) {
			start = { ...saved, ...clock };
			// Start is both a week anchor and a lower bound. Before the first
			// post, an earlier newly selected weekday must be allowed to run.
			if (days.some((day) => !prior.days.includes(day)) && toInstant(saved, zone) > now) {
				if (everyWeeks === 1) {
					start = nextWeeklyStart(days, clock, now, zone);
				} else {
					// Keep the same active fortnight, including its earlier weekdays.
					const first = Math.min(...days.map((day) => WEEKDAYS.indexOf(day)));
					const offset = first - WEEKDAYS.indexOf(weekdayOf(saved));
					start = { ...addCalendarDays(saved, offset), ...clock };
				}
			}
		} else {
			start = nextWeeklyStart(days, clock, now, zone);
		}
		const recurrence = recurrenceFor(draft.repeat, start, days);
		if (!schedule) return { start, recurrence, retimed: true };
		assertHasNext({ ...schedule, start: formatLocal(start), recurrence }, zone, now, messages);
		return {
			start,
			recurrence,
			retimed:
				formatLocal(start) !== schedule.start ||
				JSON.stringify(recurrence) !== JSON.stringify(schedule.recurrence),
		};
	}

	// monthly / every-2-months: day of month + time
	const day = parseMonthDay(draft.when);
	if (day === undefined) throw new UserFacingError(messages.badMonthDay);
	const clock = parseTimeOfDay(draft.time);
	if (!clock) throw new UserFacingError(messages.badClock(zone));
	const everyMonths = draft.repeat === "every-2-months" ? 2 : 1;
	// Keep the intended day-of-month on the start anchor when only the clock
	// changes (and the every-N-months phase). Re-picking the day recomputes.
	const saved = draft.savedStart ? parseLocal(draft.savedStart) : undefined;
	const keepMonthPhase =
		schedule !== undefined &&
		saved !== undefined &&
		schedule.recurrence.kind === "monthly" &&
		schedule.recurrence.everyMonths === everyMonths &&
		saved.day === day;
	const start = keepMonthPhase
		? { ...saved, hour: clock.hour, minute: clock.minute }
		: nextMonthlyStart(day, clock, everyMonths, now, zone);
	const recurrence: Recurrence = { kind: "monthly", everyMonths };
	if (!schedule) return { start, recurrence, retimed: true };
	assertHasNext({ ...schedule, start: formatLocal(start), recurrence }, zone, now, messages);
	return {
		start,
		recurrence,
		retimed:
			formatLocal(start) !== schedule.start ||
			JSON.stringify(recurrence) !== JSON.stringify(schedule.recurrence),
	};
}

/** First future occurrence of any of `days` at `clock`. */
export function nextWeeklyStart(
	days: readonly Weekday[],
	clock: TimeOfDay,
	now: Date,
	zone: string,
): LocalDateTime {
	const local = toLocal(now, zone);
	for (let i = 0; i < 14; i++) {
		const date = addCalendarDays(local, i);
		if (!days.includes(weekdayOf(date))) continue;
		const at: LocalDateTime = {
			year: date.year,
			month: date.month,
			day: date.day,
			hour: clock.hour,
			minute: clock.minute,
		};
		if (toInstant(at, zone) > now) return at;
	}
	// Always finds one within a fortnight when days is non-empty.
	const fallback = addCalendarDays(local, 7);
	return {
		year: fallback.year,
		month: fallback.month,
		day: fallback.day,
		hour: clock.hour,
		minute: clock.minute,
	};
}

/**
 * First future monthly occurrence, stored with the intended day-of-month as the
 * start anchor (never the clamped shorter-month day). `nextOccurrence` clamps
 * per month when posting; writing Feb 28 back as start would make every later
 * month post on the 28th.
 */
export function nextMonthlyStart(
	dayOfMonth: number,
	clock: TimeOfDay,
	everyMonths: 1 | 2,
	now: Date,
	zone: string,
): LocalDateTime {
	const local = toLocal(now, zone);
	let year = local.year;
	let month = local.month;
	let first: LocalDateTime | undefined;
	for (let i = 0; i < 6; i++) {
		const day = Math.min(dayOfMonth, daysInMonth(year, month));
		const at: LocalDateTime = { year, month, day, hour: clock.hour, minute: clock.minute };
		if (toInstant(at, zone) > now) {
			first = at;
			break;
		}
		month += everyMonths;
		while (month > 12) {
			month -= 12;
			year++;
		}
	}
	if (!first) {
		return {
			year: local.year,
			month: local.month,
			day: Math.min(dayOfMonth, daysInMonth(local.year, local.month)),
			hour: clock.hour,
			minute: clock.minute,
		};
	}
	return monthlyDayAnchor(dayOfMonth, clock, everyMonths, first);
}

/**
 * A valid calendar date whose `day` is the intended day-of-month, on the same
 * everyMonths phase as `first` (stepping back through shorter months if needed).
 */
function monthlyDayAnchor(
	dayOfMonth: number,
	clock: TimeOfDay,
	everyMonths: 1 | 2,
	first: LocalDateTime,
): LocalDateTime {
	let year = first.year;
	let month = first.month;
	for (let i = 0; i < 24; i++) {
		if (dayOfMonth <= daysInMonth(year, month)) {
			return {
				year,
				month,
				day: dayOfMonth,
				hour: clock.hour,
				minute: clock.minute,
			};
		}
		month -= everyMonths;
		while (month < 1) {
			month += 12;
			year--;
		}
	}
	return {
		year: first.year,
		month: first.month,
		day: Math.min(dayOfMonth, daysInMonth(first.year, first.month)),
		hour: clock.hour,
		minute: clock.minute,
	};
}

/** "14", "14th", "the 14th" → 1–31. */
export function parseMonthDay(typed: string): number | undefined {
	const match = /^\s*(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s*$/i.exec(typed);
	if (!match) return undefined;
	const day = Number(match[1]);
	return day >= 1 && day <= 31 ? day : undefined;
}

export function typedMonthDay(day: number): string {
	return String(day);
}

export function typedClock(t: Pick<LocalDateTime, "hour" | "minute">): string {
	return formatTimeOfDay(t);
}

export function timingShownOf(draft: TimingFields): string {
	return fingerprintTiming({
		repeat: draft.repeat,
		when: draft.when,
		time: draft.time,
		days: draft.days,
	});
}

/** Prefills timing fields from a saved schedule for editing. */
export function timingFieldsFrom(schedule: Schedule): {
	when: string;
	time: string;
	days: readonly Weekday[] | undefined;
	repeat: Repeat;
	timingAsShown: string;
	savedStart: string;
} {
	const start = parseLocal(schedule.start) as LocalDateTime;
	const repeat: Repeat =
		schedule.recurrence.kind === "weekly"
			? schedule.recurrence.everyWeeks === 2
				? "fortnightly"
				: "weekly"
			: schedule.recurrence.kind === "monthly"
				? schedule.recurrence.everyMonths === 2
					? "every-2-months"
					: "monthly"
				: "once";
	const days = schedule.recurrence.kind === "weekly" ? schedule.recurrence.days : undefined;
	const time = repeat === "once" ? "" : typedClock(start);
	const when =
		repeat === "once"
			? typedOnceWhen(start)
			: repeat === "monthly" || repeat === "every-2-months"
				? typedMonthDay(start.day)
				: "";
	const fields = { when, time, days, repeat };
	return {
		...fields,
		timingAsShown: timingShownOf(fields),
		savedStart: schedule.start,
	};
}

function typedOnceWhen(t: LocalDateTime): string {
	const months = [
		"jan",
		"feb",
		"mar",
		"apr",
		"may",
		"jun",
		"jul",
		"aug",
		"sep",
		"oct",
		"nov",
		"dec",
	];
	return `${t.day} ${months[t.month - 1]} ${t.year} ${formatTimeOfDay(t)}`;
}

function assertHasNext(
	schedule: Schedule,
	zone: string,
	now: Date,
	messages: { nothingLeft: string },
): void {
	const start = parseLocal(schedule.start);
	if (!start) throw new UserFacingError(messages.nothingLeft);
	const after =
		schedule.lastRunAt && new Date(schedule.lastRunAt) > now ? new Date(schedule.lastRunAt) : now;
	if (!nextOccurrence(start, schedule.recurrence, zone, after)) {
		throw new UserFacingError(messages.nothingLeft);
	}
}

function addCalendarDays(
	t: Pick<LocalDateTime, "year" | "month" | "day">,
	days: number,
): Pick<LocalDateTime, "year" | "month" | "day"> {
	const ms = Date.UTC(t.year, t.month - 1, t.day) + days * 86_400_000;
	const d = new Date(ms);
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export { WEEKDAYS };
