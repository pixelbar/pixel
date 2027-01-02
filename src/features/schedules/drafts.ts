import { randomBytes } from "node:crypto";
import type { AttendanceColour } from "../../core/channel-posts.ts";
import type { ResolvedChannel } from "../../core/command.ts";
import type { Weekday } from "../../core/recurrence.ts";

export const REPEATS = ["once", "weekly", "fortnightly", "monthly", "every-2-months"] as const;
export type Repeat = (typeof REPEATS)[number];

/** A saved channel has no picker permissions. All channels are rechecked on Save. */
export type DraftChannel = Pick<ResolvedChannel, "id" | "name"> & {
	caller?: ResolvedChannel["caller"];
};

/**
 * A scheduled post being made or changed, before it's saved. Nothing in a draft
 * posts or reaches the schedules file until the person presses Save.
 * Drafts live in memory: a restart drops them, like the controls that point at them.
 */
export type Draft = {
	id: string;
	/** Who it belongs to (`actorRef`). Nobody else can see or change it. */
	owner: string;
	/** The schedule it changes, for an edit. */
	editing?: string;
	/** All destinations the prefilled content came from, even after repicking a channel. */
	sourceChannels?: readonly string[];
	kind: "message" | "poll" | "attendance";
	channel?: DraftChannel;
	/**
	 * Timing as answered one question at a time (#303):
	 * - once: a date and time in `when`
	 * - weekly/fortnightly: `days` + `time` (no separate date)
	 * - monthly / every-2-months: day-of-month in `when` + `time`
	 */
	when: string;
	/** Time of day for repeating schedules, as typed ("08:00", "8am"). */
	time: string;
	/**
	 * Fingerprint of timing fields when the draft was opened for edit. Matching it
	 * means keep `savedStart` so posts don't move.
	 */
	timingAsShown?: string;
	/** The schedule's start while editing, kept when timing is unchanged. */
	savedStart?: string;
	repeat: Repeat;
	/** For weekly and fortnightly. Required before save; never derived from a date. */
	days?: readonly Weekday[];
	text: string;
	question: string;
	/** As typed: one per line. */
	answers: string;
	/** For polls: how the closing time is set. */
	closeMode: "duration" | "day-time";
	/** For duration mode: how long it stays open. */
	durationHours: number;
	/** For day-time mode: which weekday it closes. */
	closeWeekday?: Weekday;
	/** For day-time mode: what time it closes (HH:MM). */
	closeTime?: string;
	multiple: boolean;
	/** For an attendance poll: which answers count as coming, by position. Unset means the first. */
	counting?: readonly number[];
	/** For an attendance poll: each answer's button colour, by position. Missing ones are grey. */
	colours?: readonly AttendanceColour[];
	/** Unset means the start of the text. */
	name?: string;
	/**
	 * For a poll: a reminder every day while it's open. Presets follow the post
	 * channel until the user chooses a destination of their own.
	 */
	reminder?: {
		at: string;
		channel?: DraftChannel | "post";
	};
	/**
	 * For an attendance poll: where and when the totals are posted. `at` is as typed
	 * (empty for no status post), and the channel is as for `reminder`. Unset means no
	 * results posts: the totals only show on the poll.
	 */
	results?: {
		at: string;
		statusText: string;
		closedText: string;
		channel: DraftChannel | "post";
	};
};

export function destination(draft: Draft, channel: DraftChannel | "post" | undefined) {
	return channel === "post" ? draft.channel : channel;
}

/** Submitting an unchanged prefilled picker keeps a preset following the poll. */
export function pickedDestination(
	draft: Draft,
	previous: DraftChannel | "post" | undefined,
	picked: ResolvedChannel | undefined,
	hasSettings: boolean,
): DraftChannel | "post" | undefined {
	if (previous === "post") {
		if (picked?.caller.canPost && picked.id === draft.channel?.id) return "post";
		if (!picked && !draft.channel && hasSettings) return "post";
	}
	return picked;
}

/** How long a draft lasts without being touched. */
const DRAFT_MS = 30 * 60_000;
/** At most this many drafts at once, the oldest dropped first. */
const MAX_DRAFTS = 100;

export class Drafts {
	readonly #drafts = new Map<string, { draft: Draft; expires: number }>();
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	create(fields: Omit<Draft, "id">): Draft {
		const now = this.#now();
		for (const [id, entry] of this.#drafts) if (entry.expires <= now) this.#drafts.delete(id);
		while (this.#drafts.size >= MAX_DRAFTS)
			this.#drafts.delete(this.#drafts.keys().next().value as string);
		const draft = { ...fields, id: randomBytes(6).toString("hex") };
		this.#drafts.set(draft.id, { draft, expires: now + DRAFT_MS });
		return draft;
	}

	/** The draft, if it exists, hasn't expired and belongs to `owner`. */
	get(id: string, owner: string): Draft | undefined {
		const entry = this.#drafts.get(id);
		if (!entry || entry.draft.owner !== owner) return undefined;
		if (entry.expires <= this.#now()) {
			this.#drafts.delete(id);
			return undefined;
		}
		return entry.draft;
	}

	/** Changes a draft and gives it more time. */
	update(draft: Draft, change: Partial<Omit<Draft, "id" | "owner">>): Draft {
		const updated = { ...draft, ...change };
		// Re-inserted, so the cap drops the least recently touched draft, not the oldest made.
		this.#drafts.delete(draft.id);
		this.#drafts.set(draft.id, { draft: updated, expires: this.#now() + DRAFT_MS });
		return updated;
	}

	remove(id: string): void {
		this.#drafts.delete(id);
	}
}
