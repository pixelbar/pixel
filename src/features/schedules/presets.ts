import type { Weekday } from "../../core/recurrence.ts";
import { DEFAULT_CLOSED_TEXT, DEFAULT_STATUS_TEXT } from "./attendance.ts";
import type { AttendancePresetId, Draft } from "./drafts.ts";

/**
 * Sensible defaults for attendance polls (#303). Users can still change every
 * field afterwards. Reminder and results channels follow the post channel once
 * it's picked; until then the preset stays pending.
 */

export const ATTENDANCE_PRESETS = [
	"weeknight",
	"weekend",
] as const satisfies readonly AttendancePresetId[];
export type AttendancePreset = AttendancePresetId;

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
		statusAt: "17:00",
	},
	weekend: {
		repeat: "weekly",
		days: ["fri"],
		time: "09:00",
		closeWeekday: "sun",
		closeTime: "17:00",
		remindAt: "12:00",
		statusAt: "17:00",
	},
};

/** Timing and closing from a preset (always). Reminder/results when a channel is known. */
export function applyAttendancePreset(
	draft: Draft,
	preset: AttendancePreset,
): Partial<Omit<Draft, "id" | "owner">> {
	const p = PRESETS[preset];
	const channel = draft.channel
		? { id: draft.channel.id, name: draft.channel.name, caller: draft.channel.caller }
		: undefined;
	return {
		repeat: p.repeat,
		days: [...p.days],
		time: p.time,
		when: "",
		timingAsShown: undefined,
		closeMode: "day-time",
		closeWeekday: p.closeWeekday,
		closeTime: p.closeTime,
		pendingPreset: channel ? undefined : preset,
		reminder: channel ? { at: p.remindAt, channel } : undefined,
		results: channel
			? {
					at: p.statusAt,
					statusText: draft.results?.statusText || DEFAULT_STATUS_TEXT,
					closedText: draft.results?.closedText || DEFAULT_CLOSED_TEXT,
					channel,
				}
			: undefined,
		question: draft.question.trim() === "" ? "Who's coming?" : draft.question,
		answers: draft.answers.trim() === "" ? "Coming\nNot coming" : draft.answers,
	};
}

/** After a channel is picked, finish a preset that was waiting for one. */
export function finishPendingPreset(
	draft: Draft,
): Partial<Omit<Draft, "id" | "owner">> | undefined {
	if (!draft.pendingPreset || !draft.channel) return undefined;
	return applyAttendancePreset(draft, draft.pendingPreset);
}

export function presetDescription(preset: AttendancePreset): string {
	const p = PRESETS[preset];
	const day = p.days[0] ?? "mon";
	return `Post ${day} ${p.time}, remind daily at ${p.remindAt}, results ${p.closeWeekday} ${p.statusAt}`;
}
