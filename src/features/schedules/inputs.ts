import { formatMinutes, parseDurationMinutes } from "../../core/duration.ts";
import { UserFacingError } from "../../core/errors.ts";
import { listDays, WEEKDAY_NAMES, WEEKDAYS, type Weekday } from "../../core/recurrence.ts";
import { formatTimeOfDay, parseDays, parseTimeOfDay } from "../../core/when.ts";
import { MAX_POLL_HOURS } from "../../services/schedules.ts";
import { ordinal } from "./summary.ts";
import type { TimingFields } from "./timing.ts";

/** One shared day + clock syntax for posting and closing, including "Wed at 5 pm". */
function dayAndTime(input: string) {
	const match = /^(.+?)\s+(?:at\s+)?(\S+(?:\s+[ap]m)?)$/i.exec(input);
	return { day: match?.[1] ?? input, time: match?.[2] ?? "" };
}

/** As in readWhen, "Wed midnight" ends Wednesday. "Wed 00:00" starts it. */
function nextDay(day: Weekday): Weekday {
	return WEEKDAYS[WEEKDAYS.indexOf(day) + 1] ?? "mon";
}

function requireExplicitMidnight(): never {
	throw new UserFacingError(
		"In **Post when**, write the date or weekday when the new day starts and use `00:00`. For example, `monthly on the 1st at 00:00`.",
	);
}

/** No repeat prefix means a one-off. Its date and time still go through readWhen. */
export function postingFields(typed: string): TimingFields {
	const value = typed.trim().replace(/\s+/g, " ");
	const monthly = /^(monthly|every month|every (?:other|2) months?)\b(?: on)?\s*(.*)$/i.exec(value);
	if (monthly) {
		const { day, time } = dayAndTime(monthly[2] ?? "");
		// Moving a clamped day into the following month isn't a fixed day-of-month rule.
		if (time.toLowerCase() === "midnight") requireExplicitMidnight();
		return {
			repeat: /other|2/i.test(monthly[1] ?? "") ? "every-2-months" : "monthly",
			when: day,
			time,
		};
	}
	const weekly =
		/^(every (?:other|2) weeks?|every other|fortnightly|every week|weekly|every)\b(?: on)?\s*(.*)$/i.exec(
			value,
		);
	if (weekly) {
		const { day, time } = dayAndTime(weekly[2] ?? "");
		const repeat = /other|2|fortnightly/i.test(weekly[1] ?? "") ? "fortnightly" : "weekly";
		const days = parseDays(day);
		if (days?.length && time.toLowerCase() === "midnight") {
			// Moving only Sunday into the next week would split an active fortnight.
			if (repeat === "fortnightly" && days.includes("sun") && days.length > 1)
				requireExplicitMidnight();
			return { repeat, days: days.map(nextDay), time: "00:00", when: "" };
		}
		return { repeat, days, time, when: "" };
	}
	return { repeat: "once", when: value, time: "" };
}

export function postingText(fields: TimingFields): string {
	switch (fields.repeat) {
		case "once":
			return fields.when;
		case "weekly":
		case "fortnightly":
			return `${fields.repeat === "weekly" ? "Every" : "Every other"} ${listDays(fields.days ?? [])} at ${fields.time}`;
		default:
			return `${fields.repeat === "monthly" ? "Monthly" : "Every 2 months"} on the ${ordinal(Number(fields.when))} at ${fields.time}`;
	}
}

/** A poll duration in whole hours, or undefined if it isn't one. */
export function pollHours(typed: string): number | undefined {
	const minutes = parseDurationMinutes(typed);
	return minutes !== undefined && minutes > 0 && minutes % 60 === 0 ? minutes / 60 : undefined;
}

export function durationLabel(hours: number): string {
	return hours % 24 === 0 ? formatMinutes(hours * 60) : `${hours} hour${hours === 1 ? "" : "s"}`;
}

export function pollDuration(typed: string): number {
	const hours = pollHours(typed);
	if (!hours || hours > MAX_POLL_HOURS) {
		throw new UserFacingError(
			"**Voting closes** needs a whole number of hours from 1 hour to 32 days. Try `8 hours` or `1 day`.",
		);
	}
	return hours;
}

export function attendanceClosing(
	typed: string,
	zone: string,
): { durationHours: number } | { closeAt: { weekday: Weekday; time: string } } {
	const input = typed.trim();
	if (parseDurationMinutes(input) !== undefined) return { durationHours: pollDuration(input) };
	const { day, time } = dayAndTime(input);
	const days = parseDays(day);
	const clock = parseTimeOfDay(time);
	if (days?.length !== 1 || !days[0] || !clock) {
		throw new UserFacingError(
			`**Voting closes** needs a duration like \`1 day\` or one weekday and a time like \`Wednesday 17:00\` (${zone}).`,
		);
	}
	const weekday = time.toLowerCase() === "midnight" ? nextDay(days[0]) : days[0];
	return { closeAt: { weekday, time: formatTimeOfDay(clock) } };
}

export function closingText(closeAt: { weekday: Weekday; time: string }): string {
	return `${WEEKDAY_NAMES[closeAt.weekday]} ${closeAt.time}`;
}
