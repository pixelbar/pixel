import { randomInt } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import {
	ATTENDANCE_COLOURS,
	type ChannelPost,
	MAX_ATTENDANCE_ANSWERS,
} from "../core/channel-posts.ts";
import { UserFacingError } from "../core/errors.ts";
import type { Logger } from "../core/logger.ts";
import { parseLocal, type Recurrence, WEEKDAYS } from "../core/recurrence.ts";

/**
 * Scheduled posts, kept in `data/schedules.yaml` so they survive restarts. Unlike the
 * rest of `data/`, this isn't safe to delete: it's the schedules themselves. Written
 * atomically (temp file and rename). If the file exists but is invalid, nothing is
 * posted and nothing can be changed until it's fixed, so a bad edit is never
 * silently overwritten.
 */

export const MAX_SCHEDULES = 50;
export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_POLL_QUESTION = 300;
export const MAX_POLL_ANSWER = 55;
export const MAX_POLL_ANSWERS = 10;
export const MAX_POLL_HOURS = 32 * 24;
/** An attendance poll's button label (Discord allows 80; this keeps them readable). */
export const MAX_ATTENDANCE_LABEL = 40;
/** A results template, before tokens are filled. */
export const MAX_RESULTS_TEXT = 500;

export type Schedule = {
	/** Short and typeable: six lowercase letters and digits. */
	id: string;
	/** For finding it again; defaults to the start of the text. */
	name: string;
	channelId: string;
	/** For display; the channel may have been renamed since. */
	channelName: string;
	post: ChannelPost;
	/** The first time, wall clock in the configured zone: "2026-10-14T19:00". */
	start: string;
	recurrence: Recurrence;
	paused: boolean;
	/** Who made it: their platform ID, and a name for humans. */
	createdBy: { ref: string; name: string };
	createdAt: string;
	/** The last occurrence handled (posted or skipped), so nothing is posted twice. */
	lastRunAt: string | null;
	/**
	 * Bounded last delivery outcome for the owner (#303 / part of #285). Safe reason
	 * codes only — never a post body or raw upstream error.
	 */
	lastOutcome?: ScheduleOutcome;
	/** For a poll: a reminder posted every day while it's open, in another channel. */
	reminder?: PollReminder;
	/** For an attendance poll: where and when Pixel posts who's coming. */
	results?: AttendanceResults;
	/** The poll posted last, so reminders can link to it and stop when it closes. */
	lastPoll?: PostedPoll;
	/** The last reminder handled (posted or skipped), so none is posted twice. */
	lastReminderAt?: string;
};

export type PollReminder = {
	channelId: string;
	/** For display; the channel may have been renamed since. */
	channelName: string;
	/** Wall clock in the configured zone, every day: "18:00". */
	at: string;
};

/**
 * An attendance poll's results posts, in a channel its creator picked: one with the
 * totals so far at `statusAt` on the day it closes (if it's still open then), and one
 * when it closes. Both texts are templates: `{{count}}`, `{{names}}` and the date
 * tokens fill in when they're posted.
 */
export type AttendanceResults = {
	channelId: string;
	/** For display; the channel may have been renamed since. */
	channelName: string;
	/** Wall clock in the configured zone, on the day it closes: "17:00". Unset for no status post. */
	statusAt?: string;
	statusText: string;
	closedText: string;
};

export type PostedPoll = {
	/** The question as it was posted, tokens filled. */
	question: string;
	url: string;
	/** The occurrence it was posted for. */
	postedAt: string;
	closesAt: string;
};

/** What happened the last time the runner handled an occurrence. */
export type ScheduleOutcome = {
	/** The occurrence's instant (ISO). */
	at: string;
	result: "posted" | "skipped" | "failed" | "paused";
	/** Safe code only: `too_late`, `no_access`, `error`. */
	reason?: "too_late" | "no_access" | "error";
};

export const OUTCOME_REASONS = ["too_late", "no_access", "error"] as const;

const ID = /^[a-z0-9]{6}$/;
const snowflake = z.string().regex(/^\d{17,20}$/);
export const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

const postSchema = z.discriminatedUnion("kind", [
	z
		.strictObject({
			kind: z.literal("message"),
			text: z.string().min(1).max(MAX_MESSAGE_LENGTH),
			/**
			 * The old "Pings: on/off" flag, written by 0.27 and earlier. Mentions now come from
			 * the text, so it's read and dropped (and gone on the next save) rather than making
			 * the whole file invalid.
			 */
			mentions: z.boolean().optional(),
		})
		.transform(({ mentions: _legacy, ...post }) => post),
	z.strictObject({
		kind: z.literal("poll"),
		question: z.string().min(1).max(MAX_POLL_QUESTION),
		answers: z.array(z.string().min(1).max(MAX_POLL_ANSWER)).min(2).max(MAX_POLL_ANSWERS),
		durationHours: z.number().int().min(1).max(MAX_POLL_HOURS),
		multiple: z.boolean(),
	}),
	z
		.strictObject({
			kind: z.literal("attendance"),
			question: z.string().min(1).max(MAX_POLL_QUESTION),
			answers: z
				.array(
					z.strictObject({
						label: z.string().min(1).max(MAX_ATTENDANCE_LABEL),
						counts: z.boolean(),
						colour: z.enum(ATTENDANCE_COLOURS).optional(),
					}),
				)
				.min(1)
				.max(MAX_ATTENDANCE_ANSWERS)
				.refine((answers) => answers.some((a) => a.counts), {
					error: "at least one answer must count as coming",
				}),
			durationHours: z.number().int().min(1).max(MAX_POLL_HOURS).optional(),
			closeAt: z
				.strictObject({
					weekday: z.enum(WEEKDAYS),
					time: z.string().regex(CLOCK),
				})
				.optional(),
		})
		.refine((p) => (p.durationHours === undefined) !== (p.closeAt === undefined), {
			error: "must have either durationHours or closeAt, not both or neither",
		}),
]);

const recurrenceSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("once") }),
	z.strictObject({
		kind: z.literal("weekly"),
		everyWeeks: z.union([z.literal(1), z.literal(2)]),
		days: z.array(z.enum(WEEKDAYS)).min(1).max(7),
	}),
	z.strictObject({
		kind: z.literal("monthly"),
		everyMonths: z.union([z.literal(1), z.literal(2)]),
	}),
]);

const reminderSchema = z.strictObject({
	channelId: snowflake,
	channelName: z.string().max(100),
	at: z.string().regex(CLOCK),
});

export const resultsSchema = z.strictObject({
	channelId: snowflake,
	channelName: z.string().max(100),
	statusAt: z.string().regex(CLOCK).optional(),
	statusText: z.string().min(1).max(MAX_RESULTS_TEXT),
	closedText: z.string().min(1).max(MAX_RESULTS_TEXT),
});

const postedPollSchema = z.strictObject({
	question: z.string().min(1).max(MAX_POLL_QUESTION),
	url: z.url({ protocol: /^https$/ }).max(500),
	postedAt: z.iso.datetime(),
	closesAt: z.iso.datetime(),
});

const outcomeSchema = z.strictObject({
	at: z.iso.datetime(),
	result: z.enum(["posted", "skipped", "failed", "paused"]),
	reason: z.enum(OUTCOME_REASONS).optional(),
});

// Delivery history is optional. Keeping it outside schedules.yaml means a
// rollback to a version with a strict schedule schema still runs every post.
const historySchema = z
	.array(
		z.strictObject({
			id: z.string().regex(ID),
			createdAt: z.iso.datetime(),
			lastRunAt: z.iso.datetime().nullable(),
			paused: z.boolean(),
			lastOutcome: outcomeSchema,
		}),
	)
	.max(MAX_SCHEDULES);

const scheduleSchema = z
	.strictObject({
		id: z.string().regex(ID),
		name: z.string().min(1).max(100),
		channelId: snowflake,
		channelName: z.string().max(100),
		post: postSchema,
		start: z
			.string()
			.refine((s) => parseLocal(s) !== undefined, { error: "must be like 2026-10-14T19:00" }),
		recurrence: recurrenceSchema,
		paused: z.boolean(),
		createdBy: z.strictObject({ ref: z.string().min(1).max(64), name: z.string().max(100) }),
		createdAt: z.iso.datetime(),
		lastRunAt: z.iso.datetime().nullable(),
		// Read inline outcomes from earlier builds of #304 until the next save.
		lastOutcome: outcomeSchema.optional(),
		reminder: reminderSchema.optional(),
		results: resultsSchema.optional(),
		lastPoll: postedPollSchema.optional(),
		lastReminderAt: z.iso.datetime().optional(),
	})
	.refine((s) => s.reminder === undefined || s.post.kind !== "message", {
		error: "only a poll can have a reminder",
		path: ["reminder"],
	})
	.refine((s) => s.results === undefined || s.post.kind === "attendance", {
		error: "only an attendance poll can have results posts",
		path: ["results"],
	});

const fileSchema = z.strictObject({ schedules: z.array(scheduleSchema).max(MAX_SCHEDULES) });

const HEADER =
	"# Pixel's scheduled posts. Managed with /schedule; NOT safe to delete. Times are wall-clock in PIXEL_TIMEZONE.\n";

export class ScheduleStoreError extends UserFacingError {
	override name = "ScheduleStoreError";
}

export class ScheduleStore {
	readonly #file: string | undefined;
	readonly #logger: Logger;
	#schedules: Schedule[] = [];
	/** Why the file can't be used, if it can't. Nothing runs or changes until it's fixed. */
	readonly problem: string | undefined;

	constructor(options: { file?: string; logger: Logger }) {
		this.#file = options.file;
		this.#logger = options.logger.child({ component: "schedules" });
		this.problem = this.#load();
	}

	/** Every schedule, in the order they were made. */
	all(): readonly Schedule[] {
		return this.#schedules;
	}

	get(id: string): Schedule | undefined {
		return this.#schedules.find((s) => s.id === id);
	}

	/** Adds a schedule, giving it an ID. */
	add(schedule: Omit<Schedule, "id">): Schedule {
		this.#writable();
		if (this.#schedules.length >= MAX_SCHEDULES) {
			throw new ScheduleStoreError(
				"There's no room for another schedule. Delete one first or ask an admin for help.",
			);
		}
		const full = { ...schedule, id: this.#newId() };
		this.#save([...this.#schedules, full]);
		return full;
	}

	/** Changes a schedule. Undefined if it no longer exists. */
	update(id: string, change: Partial<Omit<Schedule, "id">>): Schedule | undefined {
		this.#writable();
		const current = this.get(id);
		if (!current) return undefined;
		const next = { ...current, ...change };
		this.#save(this.#schedules.map((s) => (s.id === id ? next : s)));
		return next;
	}

	/** Removes a schedule. Undefined if it no longer exists. */
	remove(id: string): Schedule | undefined {
		this.#writable();
		const current = this.get(id);
		if (current) this.#save(this.#schedules.filter((s) => s.id !== id));
		return current;
	}

	#writable(): void {
		if (this.problem) {
			throw new ScheduleStoreError(
				"The schedules file is invalid, so nothing can be changed until an admin fixes it. See the logs.",
			);
		}
	}

	#newId(): string {
		const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
		for (;;) {
			const id = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
			if (!this.get(id)) return id;
		}
	}

	#load(): string | undefined {
		if (!this.#file) return undefined;
		let source: string;
		try {
			source = readFileSync(this.#file, "utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT") return undefined;
			return this.#broken(`cannot read ${this.#file} (${code ?? "unknown error"})`);
		}
		let data: unknown;
		try {
			data = parse(source);
		} catch {
			return this.#broken(`${this.#file} is not valid YAML`);
		}
		const result = fileSchema.safeParse(data);
		if (!result.success) {
			const where = result.error.issues
				.slice(0, 5)
				.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
				.join("; ");
			return this.#broken(`${this.#file} is invalid: ${where}`);
		}
		const ids = result.data.schedules.map((s) => s.id);
		if (new Set(ids).size !== ids.length)
			return this.#broken(`${this.#file} repeats a schedule id`);
		this.#schedules = result.data.schedules as Schedule[];
		this.#loadHistory(`${this.#file}.outcomes`);
		return undefined;
	}

	#loadHistory(file: string): void {
		try {
			const history = historySchema.parse(parse(readFileSync(file, "utf8")));
			for (const schedule of this.#schedules) {
				// Ignore a stale cache after a rollback, failed write or ID reuse.
				const entry = history.find(
					(item) =>
						item.id === schedule.id &&
						item.createdAt === schedule.createdAt &&
						item.lastRunAt === schedule.lastRunAt &&
						item.paused === schedule.paused,
				);
				if (entry) schedule.lastOutcome ??= entry.lastOutcome;
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
			this.#logger.warn(
				{ event: "schedules.history_unreadable" },
				"ignoring invalid schedule history",
			);
		}
	}

	#broken(problem: string): string {
		this.#logger.error({ event: "schedules.unreadable" }, `${problem}; no schedules will run`);
		return problem;
	}

	#save(next: Schedule[]): void {
		if (this.#file) {
			try {
				mkdirSync(dirname(this.#file), { recursive: true });
				const temp = `${this.#file}.tmp`;
				const schedules = next.map(({ lastOutcome: _, ...schedule }) => schedule);
				writeFileSync(temp, HEADER + stringify({ schedules }));
				renameSync(temp, this.#file);
			} catch (error) {
				this.#logger.error(
					{ event: "schedules.save_failed", err: error },
					"couldn't save the schedules",
				);
				throw new ScheduleStoreError("Couldn't save the schedules, so nothing was changed.");
			}
			// A history failure must never prevent recording an already sent post.
			try {
				const file = `${this.#file}.outcomes`;
				const history = next.flatMap(({ id, createdAt, lastRunAt, paused, lastOutcome }) =>
					lastOutcome ? [{ id, createdAt, lastRunAt, paused, lastOutcome }] : [],
				);
				writeFileSync(`${file}.tmp`, stringify(history));
				renameSync(`${file}.tmp`, file);
			} catch {
				this.#logger.warn(
					{ event: "schedules.history_save_failed" },
					"couldn't save schedule history",
				);
			}
		}
		this.#schedules = next;
	}
}
