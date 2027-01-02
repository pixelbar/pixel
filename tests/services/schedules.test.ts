import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { silentLogger } from "../../src/core/logger.ts";
import {
	MAX_SCHEDULES,
	type Schedule,
	ScheduleStore,
	ScheduleStoreError,
} from "../../src/services/schedules.ts";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pixel-schedules-"));
	file = join(dir, "data", "schedules.yaml");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sample = (over: Partial<Omit<Schedule, "id">> = {}): Omit<Schedule, "id"> => ({
	name: "Weekly poll",
	channelId: "100000000000000050",
	channelName: "general",
	post: { kind: "message", text: "Hello" },
	start: "2026-10-14T19:00",
	recurrence: { kind: "weekly", everyWeeks: 1, days: ["wed", "sat"] },
	paused: false,
	createdBy: { ref: "discord:100000000000000002", name: "Ada" },
	createdAt: "2026-10-12T08:00:00.000Z",
	lastRunAt: null,
	...over,
});

function logs() {
	const error = vi.fn();
	const logger = { ...silentLogger, error };
	logger.child = () => logger;
	return { logger, error };
}

describe("ScheduleStore", () => {
	it("starts empty without a file, and saves what's added", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		expect(store.problem).toBeUndefined();
		expect(store.all()).toEqual([]);
		const added = store.add(sample());
		expect(added.id).toMatch(/^[a-z0-9]{6}$/);
		expect(store.get(added.id)).toEqual(added);
		expect(readFileSync(file, "utf8")).toContain("NOT safe to delete");
		expect(new ScheduleStore({ file, logger: silentLogger }).all()).toEqual([added]);
	});

	it("keeps a poll and every kind of repeat across a restart", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		store.add(
			sample({
				post: {
					kind: "poll",
					question: "Who's in?",
					answers: ["Yes", "No"],
					durationHours: 24,
					multiple: true,
				},
			}),
		);
		store.add(sample({ recurrence: { kind: "monthly", everyMonths: 2 } }));
		store.add(sample({ recurrence: { kind: "once" }, lastRunAt: "2026-10-14T17:00:00.000Z" }));
		expect(new ScheduleStore({ file, logger: silentLogger }).all()).toEqual(store.all());
	});

	it("keeps a last delivery outcome across a restart (#303)", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		const added = store.add(
			sample({
				lastOutcome: {
					at: "2026-10-14T17:00:00.000Z",
					result: "posted",
				},
			}),
		);
		// The strict schema in v0.31 rejects any additional key in the main file.
		expect(parse(readFileSync(file, "utf8"))).toEqual({
			schedules: [{ ...sample(), id: added.id }],
		});
		const history = readFileSync(`${file}.outcomes`, "utf8");
		expect(history).not.toMatch(/Hello|Ada|general|discord:/);
		expect(new ScheduleStore({ file, logger: silentLogger }).get(added.id)?.lastOutcome).toEqual({
			at: "2026-10-14T17:00:00.000Z",
			result: "posted",
		});
	});

	it("migrates an inline outcome on save and removes history on deletion", () => {
		const lastOutcome = { at: "2026-10-14T17:00:00.000Z", result: "posted" } as const;
		mkdirSync(join(dir, "data"));
		writeFileSync(file, stringify({ schedules: [{ ...sample({ lastOutcome }), id: "abc234" }] }));
		const store = new ScheduleStore({ file, logger: silentLogger });
		expect(store.get("abc234")?.lastOutcome).toEqual(lastOutcome);
		store.update("abc234", { paused: true });
		expect(readFileSync(file, "utf8")).not.toContain("lastOutcome");
		expect(new ScheduleStore({ file, logger: silentLogger }).get("abc234")?.lastOutcome).toEqual(
			lastOutcome,
		);
		store.remove("abc234");
		expect(parse(readFileSync(`${file}.outcomes`, "utf8"))).toEqual([]);
	});

	it("ignores stale history if an older release has since handled another post", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		const at = "2026-10-14T17:00:00.000Z";
		const { id } = store.add(sample({ lastRunAt: at, lastOutcome: { at, result: "posted" } }));
		const after = { ...sample({ lastRunAt: "2026-10-17T17:00:00.000Z" }), id };
		writeFileSync(file, stringify({ schedules: [after] }));
		expect(new ScheduleStore({ file, logger: silentLogger }).all()).toEqual([after]);
	});

	it("keeps running and records handled occurrences even with unreadable or unwritable history", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		const { id } = store.add(sample());
		writeFileSync(`${file}.outcomes`, "invalid");
		mkdirSync(`${file}.outcomes.tmp`);
		const warn = vi.fn();
		const logger = { ...silentLogger, warn };
		logger.child = () => logger;
		const loaded = new ScheduleStore({ file, logger });
		expect(loaded.problem).toBeUndefined();
		const at = "2026-10-14T17:00:00.000Z";
		loaded.update(id, { lastRunAt: at, lastOutcome: { at, result: "posted" } });
		expect(warn.mock.calls.map(([fields]) => fields.event)).toEqual([
			"schedules.history_unreadable",
			"schedules.history_save_failed",
		]);
		const restarted = new ScheduleStore({ file, logger: silentLogger });
		expect(restarted.get(id)?.lastRunAt).toBe(at);
		expect(restarted.get(id)?.lastOutcome).toBeUndefined();
	});

	it("still loads older schedule files that have no lastOutcome", () => {
		mkdirSync(join(dir, "data"), { recursive: true });
		writeFileSync(
			file,
			`schedules:
  - id: abc234
    name: Weekly
    channelId: "100000000000000050"
    channelName: general
    post:
      kind: message
      text: Hello
    start: 2026-10-14T19:00
    recurrence:
      kind: once
    paused: false
    createdBy:
      ref: discord:100000000000000002
      name: Ada
    createdAt: 2026-10-12T08:00:00.000Z
    lastRunAt: null
`,
		);
		const store = new ScheduleStore({ file, logger: silentLogger });
		expect(store.problem).toBeUndefined();
		expect(store.get("abc234")?.lastOutcome).toBeUndefined();
	});

	it("reads a message saved with the old pings flag, and drops it on the next save", () => {
		mkdirSync(join(dir, "data"), { recursive: true });
		const legacy = (mentions: boolean, id: string) =>
			`  - id: ${id}
    name: Weekly
    channelId: "100000000000000050"
    channelName: general
    post:
      kind: message
      text: Hello
      mentions: ${mentions}
    start: 2026-10-14T19:00
    recurrence:
      kind: once
    paused: false
    createdBy:
      ref: discord:100000000000000002
      name: Ada
    createdAt: 2026-10-12T08:00:00.000Z
    lastRunAt: null
`;
		writeFileSync(file, `schedules:\n${legacy(false, "abc234")}${legacy(true, "abc235")}`);
		const store = new ScheduleStore({ file, logger: silentLogger });
		expect(store.problem).toBeUndefined();
		expect(store.all().map((s) => s.post)).toEqual([
			{ kind: "message", text: "Hello" },
			{ kind: "message", text: "Hello" },
		]);
		store.update("abc234", { paused: true });
		expect(readFileSync(file, "utf8")).not.toContain("mentions");
	});

	it("still refuses a pings flag that isn't true or false", () => {
		mkdirSync(join(dir, "data"), { recursive: true });
		writeFileSync(
			file,
			`schedules:
  - id: abc234
    name: Weekly
    channelId: "100000000000000050"
    channelName: general
    post: { kind: message, text: Hello, mentions: "yes" }
    start: 2026-10-14T19:00
    recurrence: { kind: once }
    paused: false
    createdBy: { ref: "discord:100000000000000002", name: Ada }
    createdAt: 2026-10-12T08:00:00.000Z
    lastRunAt: null
`,
		);
		expect(new ScheduleStore({ file, logger: logs().logger }).problem).toMatch(/mentions/);
	});

	it("updates and removes, and says when something is gone", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		const added = store.add(sample());
		expect(store.update(added.id, { paused: true })?.paused).toBe(true);
		expect(new ScheduleStore({ file, logger: silentLogger }).get(added.id)?.paused).toBe(true);
		expect(store.update("nope00", { paused: true })).toBeUndefined();
		expect(store.remove(added.id)?.id).toBe(added.id);
		expect(store.remove(added.id)).toBeUndefined();
		expect(new ScheduleStore({ file, logger: silentLogger }).all()).toEqual([]);
	});

	it("gives every schedule its own ID", () => {
		const store = new ScheduleStore({ logger: silentLogger });
		const ids = new Set(Array.from({ length: 30 }, () => store.add(sample()).id));
		expect(ids.size).toBe(30);
	});

	it("keeps a poll's reminder and the poll it last posted across a restart, and drops a removed one", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		const { id } = store.add(
			sample({
				post: {
					kind: "poll",
					question: "In?",
					answers: ["Yes", "No"],
					durationHours: 24,
					multiple: false,
				},
				reminder: { channelId: "100000000000000051", channelName: "chat", at: "18:00" },
				lastPoll: {
					question: "In?",
					url: "https://discord.com/channels/1/2/3",
					postedAt: "2026-10-14T17:00:00.000Z",
					closesAt: "2026-10-15T17:00:00.000Z",
				},
				lastReminderAt: "2026-10-15T16:00:00.000Z",
			}),
		);
		expect(new ScheduleStore({ file, logger: silentLogger }).all()).toEqual(store.all());
		store.update(id, { reminder: undefined });
		expect(readFileSync(file, "utf8")).not.toContain("reminder:");
		expect(new ScheduleStore({ file, logger: silentLogger }).get(id)?.reminder).toBeUndefined();
	});

	it.each([
		[
			"a reminder on a message",
			"    reminder: { channelId: '100000000000000051', channelName: c, at: '18:00' }\n",
		],
		[
			"a reminder time that isn't a time of day",
			"    post: { kind: poll, question: q, answers: [a, b], durationHours: 1, multiple: false }\n    reminder: { channelId: '100000000000000051', channelName: c, at: '24:00' }\n",
		],
		[
			"results on a poll that isn't an attendance poll",
			"    post: { kind: poll, question: q, answers: [a, b], durationHours: 1, multiple: false }\n    results: { channelId: '100000000000000051', channelName: c, statusText: s, closedText: c }\n",
		],
		[
			"an attendance poll where no answer counts",
			"    post: { kind: attendance, question: q, answers: [{ label: a, counts: false }], durationHours: 1 }\n",
		],
		[
			"an attendance poll with a colour that isn't one of Discord's",
			"    post: { kind: attendance, question: q, answers: [{ label: a, counts: true, colour: purple }], durationHours: 1 }\n",
		],
		[
			"an attendance poll with six answers",
			`    post: { kind: attendance, question: q, answers: [${"{ label: a, counts: true }, ".repeat(6)}], durationHours: 1 }\n`,
		],
		[
			"a status time that isn't a time of day",
			"    post: { kind: attendance, question: q, answers: [{ label: a, counts: true }], durationHours: 1 }\n    results: { channelId: '100000000000000051', channelName: c, statusAt: '5pm', statusText: s, closedText: c }\n",
		],
		[
			"a poll link that isn't https",
			"    lastPoll: { question: q, url: 'javascript:alert(1)', postedAt: 2026-10-14T17:00:00.000Z, closesAt: 2026-10-15T17:00:00.000Z }\n",
		],
	])("refuses %s", (_label, extra) => {
		mkdirSync(join(dir, "data"), { recursive: true });
		const base =
			"schedules:\n  - id: abc234\n    name: n\n    channelId: '100000000000000050'\n    channelName: g\n    start: 2026-10-14T19:00\n    recurrence: { kind: once }\n    paused: false\n    createdBy: { ref: 'discord:1', name: A }\n    createdAt: 2026-10-12T08:00:00.000Z\n    lastRunAt: null\n";
		const post = extra.includes("post:") ? "" : "    post: { kind: message, text: hi }\n";
		writeFileSync(file, base + post + extra);
		expect(new ScheduleStore({ file, logger: logs().logger }).problem).toBeDefined();
	});

	it("keeps an attendance poll, its reminder and its results across a restart", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		store.add(
			sample({
				post: {
					kind: "attendance",
					question: "Who's coming?",
					answers: [
						{ label: "Coming", counts: true, colour: "green" },
						{ label: "Not coming", counts: false },
					],
					durationHours: 14,
				},
				reminder: { channelId: "100000000000000051", channelName: "chat", at: "12:00" },
				results: {
					channelId: "100000000000000052",
					channelName: "results",
					statusAt: "17:00",
					statusText: "{{count}} so far",
					closedText: "{{count}} came",
				},
			}),
		);
		expect(new ScheduleStore({ file, logger: silentLogger }).all()).toEqual(store.all());
	});

	it("refuses more than the limit", () => {
		const store = new ScheduleStore({ logger: silentLogger });
		for (let i = 0; i < MAX_SCHEDULES; i++) store.add(sample());
		expect(() => store.add(sample())).toThrow(ScheduleStoreError);
	});

	it.each([
		["invalid YAML", "schedules: [oops\n"],
		["the wrong shape", "schedules: nope\n"],
		["a bad schedule", "schedules:\n  - id: x\n"],
		[
			"a repeated id",
			`schedules:\n${["a", "b"].map(() => "  - id: abc234\n    name: n\n    channelId: '100000000000000050'\n    channelName: g\n    post: { kind: message, text: hi }\n    start: 2026-10-14T19:00\n    recurrence: { kind: once }\n    paused: false\n    createdBy: { ref: 'discord:1', name: A }\n    createdAt: 2026-10-12T08:00:00.000Z\n    lastRunAt: null\n").join("")}`,
		],
	])(
		"runs nothing and changes nothing when the file has %s, and never overwrites it",
		(_label, text) => {
			mkdirSync(join(dir, "data"), { recursive: true });
			writeFileSync(file, text);
			const { logger, error } = logs();
			const store = new ScheduleStore({ file, logger });
			expect(store.problem).toBeDefined();
			expect(store.all()).toEqual([]);
			expect(() => store.add(sample())).toThrow(/invalid/);
			expect(() => store.update("abc234", {})).toThrow(ScheduleStoreError);
			expect(() => store.remove("abc234")).toThrow(ScheduleStoreError);
			expect(readFileSync(file, "utf8")).toBe(text);
			expect(error).toHaveBeenCalledWith(
				expect.objectContaining({ event: "schedules.unreadable" }),
				expect.any(String),
			);
		},
	);

	it("can't read a directory where the file should be", () => {
		mkdirSync(file, { recursive: true });
		expect(new ScheduleStore({ file, logger: silentLogger }).problem).toMatch(/cannot read/);
	});

	it("leaves everything as it was when saving fails", () => {
		const store = new ScheduleStore({ file, logger: silentLogger });
		writeFileSync(join(dir, "data"), "a file where the directory should be");
		expect(() => store.add(sample())).toThrow(/Couldn't save/);
		expect(store.all()).toEqual([]);
	});
});
