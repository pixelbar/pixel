import type { Weekday } from "../../core/recurrence.ts";
import { DEFAULT_CLOSED_TEXT, DEFAULT_STATUS_TEXT } from "./attendance.ts";
import type { Draft } from "./drafts.ts";

/**
 * Sensible defaults for attendance polls (#303). Users can still change every
 * field afterwards. Resolve default destinations when the draft is evaluated
 * so picking a channel never re-applies timing or replaces custom settings.
 */

export const ATTENDANCE_PRESETS = ["weeknight", "weekend"] as const;
export type AttendancePreset = (typeof ATTENDANCE_PRESETS)[number];

export const PRESET_LABELS: Record<AttendancePreset, string> = {
	weeknight: "Weeknight (Mon→Wed)",
	weekend: "Weekend (Fri→Sun)",
};

type PresetTiming = {
	repeat: "weekly";
	days: readonly Weekday[];
	time: string;
	closeWeekday: Weekday;
	closeTime: string;
	remindAt: string;
	statusAt: string;
};

const PRESETS: Record<AttendancePreset, PresetTiming> = {
	weeknight: {
		repeat: "weekly",
		days: ["mon"],
		time: "09:00",
		closeWeekday: "wed",
		closeTime: "17:00",
		remindAt: "12:00",
		statusAt: "16:00",
	},
	weekend: {
		repeat: "weekly",
		days: ["fri"],
		time: "09:00",
		closeWeekday: "sun",
		closeTime: "17:00",
		remindAt: "12:00",
		statusAt: "16:00",
	},
};

export function applyAttendancePreset(
	draft: Draft,
	preset: AttendancePreset,
): Partial<Omit<Draft, "id" | "owner">> {
	const p = PRESETS[preset];
	return {
		repeat: p.repeat,
		days: [...p.days],
		time: p.time,
		when: "",
		timingAsShown: undefined,
		closeMode: "day-time",
		closeWeekday: p.closeWeekday,
		closeTime: p.closeTime,
		reminder: { at: p.remindAt, channel: "post" },
		results: {
			at: p.statusAt,
			statusText: draft.results?.statusText || DEFAULT_STATUS_TEXT,
			closedText: draft.results?.closedText || DEFAULT_CLOSED_TEXT,
			channel: "post",
		},
		question: draft.question.trim() === "" ? "Who's coming?" : draft.question,
		answers: draft.answers.trim() === "" ? "Coming\nNot coming" : draft.answers,
	};
}

export function presetDescription(preset: AttendancePreset): string {
	const p = PRESETS[preset];
	const day = p.days[0] ?? "mon";
	return `Post ${day} ${p.time}, remind daily at ${p.remindAt}, totals ${p.closeWeekday} ${p.statusAt}, close at ${p.closeTime}`;
}
