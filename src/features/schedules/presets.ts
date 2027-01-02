import { DEFAULT_CLOSED_TEXT, DEFAULT_STATUS_TEXT } from "./attendance.ts";
import type { Draft } from "./drafts.ts";

export const ATTENDANCE_PRESETS = ["weeknight", "weekend"] as const;
export type AttendancePreset = (typeof ATTENDANCE_PRESETS)[number];

export const PRESET_LABELS: Record<AttendancePreset, string> = {
	weeknight: "Weeknight (Mon→Wed)",
	weekend: "Weekend (Fri→Sun)",
};

/** Presets prefill the same form. Follow-ups move with the poll until explicitly changed. */
export function attendancePreset(
	preset: AttendancePreset,
): Pick<Draft, "when" | "closing" | "reminder" | "results"> {
	return {
		when: preset === "weeknight" ? "Every Monday at 09:00" : "Every Friday at 09:00",
		closing: preset === "weeknight" ? "Wednesday 17:00" : "Sunday 17:00",
		reminder: { at: "12:00", channel: "post" },
		results: {
			at: "16:00",
			statusText: DEFAULT_STATUS_TEXT,
			closedText: DEFAULT_CLOSED_TEXT,
			channel: "post",
		},
	};
}
