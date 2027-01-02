import { escapeMarkdown } from "../../core/format.ts";
import {
	type LocalDateTime,
	listDays,
	parseLocal,
	type Recurrence,
	toLocal,
	type Weekday,
	weekdayOf,
} from "../../core/recurrence.ts";
import { describeDate, describeWhen, formatTimeOfDay } from "../../core/when.ts";
import type { Schedule } from "../../services/schedules.ts";

/**
 * Plain-language timing for drafts and saved schedules (#303). Lead with this so
 * When and repeat days can't silently disagree.
 */

const SHORT_WEEKDAY: Record<Weekday, string> = {
	mon: "Mon",
	tue: "Tue",
	wed: "Wed",
	thu: "Thu",
	fri: "Fri",
	sat: "Sat",
	sun: "Sun",
};

/** "Fri 8 Jan" — next-run snippet without repeating the clock time. */
export function shortWhen(t: LocalDateTime): string {
	const month = describeDate(t).split(" ")[1] ?? "";
	return `${SHORT_WEEKDAY[weekdayOf(t)]} ${t.day} ${month}`;
}

/**
 * "Posts every Friday at 08:00 in #channel, next on Fri 8 Jan"
 * Once has no "next on" clause — the date is already in the phrase.
 */
export function scheduleSummaryLine(options: {
	channelName: string;
	start: LocalDateTime;
	recurrence: Recurrence;
	next: Date | undefined;
	zone: string;
	/** When true, say "Would post" (draft) instead of "Posts". */
	draft?: boolean;
}): string {
	const { channelName, start, recurrence, next, zone, draft } = options;
	const channel = `#${escapeMarkdown(channelName)}`;
	const verb = draft ? "Would post" : "Posts";
	const time = formatTimeOfDay(start);
	if (recurrence.kind === "once") {
		return `${verb} once on **${escapeMarkdown(describeWhen(start))}** in ${channel}`;
	}
	const repeat =
		recurrence.kind === "weekly"
			? recurrence.everyWeeks === 2
				? `every other week on ${listDays(recurrence.days)}`
				: `every ${listDays(recurrence.days)}`
			: recurrence.everyMonths === 2
				? `every other month on the ${ordinal(start.day)}`
				: `monthly on the ${ordinal(start.day)}`;
	const nextBit =
		next !== undefined ? `, next on **${escapeMarkdown(shortWhen(toLocal(next, zone)))}**` : "";
	return `${verb} ${repeat} at **${time}** in ${channel}${nextBit}`;
}

/** How a schedule shows in the list select (plain text, ≤100 chars). */
export function listScheduleDescription(
	schedule: Schedule,
	options: {
		next: Date | undefined;
		zone: string;
		byOther?: string;
	},
): string {
	const { next, zone, byOther } = options;
	const repeat = listRepeatLabel(schedule);
	const status = schedule.paused
		? "paused"
		: next
			? `next ${shortWhen(toLocal(next, zone))} ${formatTimeOfDay(toLocal(next, zone))}`
			: "finished";
	const outcome = listOutcome(schedule);
	const parts = [
		`#${schedule.channelName}`,
		status,
		...(outcome ? [outcome] : []),
		repeat,
		...(byOther ? [`by ${byOther}`] : []),
	];
	return trimDescription(parts.join(" · "));
}

function listRepeatLabel(schedule: Pick<Schedule, "start" | "recurrence">): string {
	const start = parseLocal(schedule.start);
	const r = schedule.recurrence;
	switch (r.kind) {
		case "weekly":
			return `${r.everyWeeks === 2 ? "every 2 weeks" : "weekly"} on ${listDays(r.days)}`;
		case "monthly":
			return start
				? `${r.everyMonths === 2 ? "every 2 months" : "monthly"} on the ${ordinal(start.day)}`
				: r.everyMonths === 2
					? "every 2 months"
					: "monthly";
		default:
			return "once";
	}
}

/** "posted", "skipped", "failed", or undefined when nothing has run yet. */
export function listOutcome(schedule: Schedule): string | undefined {
	const outcome = schedule.lastOutcome;
	if (!outcome) return undefined;
	switch (outcome.result) {
		case "posted":
			return "posted";
		case "skipped":
			return "skipped";
		case "failed":
			return "failed";
		case "paused":
			return "paused";
	}
}

/** Detail / list wording for the last delivery outcome. */
export function describeOutcome(schedule: Schedule, zone: string): string | undefined {
	const outcome = schedule.lastOutcome;
	if (!outcome) return undefined;
	const when = escapeMarkdown(describeWhen(toLocal(new Date(outcome.at), zone)));
	switch (outcome.result) {
		case "posted":
			return `Last outcome: **posted** on ${when}.`;
		case "skipped":
			return `Last outcome: **skipped** on ${when}${outcome.reason === "too_late" ? " (too late)" : ""}.`;
		case "failed":
			return `Last outcome: **failed** on ${when}.`;
		case "paused":
			return `Last outcome: **paused** on ${when}${outcome.reason === "no_access" ? " (creator lost access)" : ""}.`;
	}
}

function trimDescription(text: string): string {
	if ([...text].length <= 100) return text;
	return `${[...text].slice(0, 99).join("")}…`;
}

export function ordinal(n: number): string {
	const tens = n % 100;
	if (tens >= 11 && tens <= 13) return `${n}th`;
	return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

export function fingerprintTiming(input: {
	repeat: string;
	when: string;
	time: string;
	days: readonly Weekday[] | undefined;
}): string {
	const days = input.days?.length ? [...input.days].sort().join(",") : "";
	return `${input.repeat}|${input.when.trim()}|${input.time.trim()}|${days}`;
}
