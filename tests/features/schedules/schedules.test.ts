import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formArgs, renderForm } from "../../../src/adapters/discord/controls.ts";
import type { PlatformActor, Tier } from "../../../src/core/access.ts";
import { CapabilityRegistry } from "../../../src/core/capabilities.ts";
import {
	ATTEND_ACTION,
	type AttendanceMessage,
	type ChannelCheck,
	type ChannelPost,
	ChannelPosts,
} from "../../../src/core/channel-posts.ts";
import type { ResolvedChannel } from "../../../src/core/command.ts";
import { type ActionOutcome, Dispatcher, MESSAGES } from "../../../src/core/dispatcher.ts";
import { IdentityService } from "../../../src/core/identity.ts";
import { createInterpolator } from "../../../src/core/interpolate.ts";
import { silentLogger } from "../../../src/core/logger.ts";
import { nullErrorReporter } from "../../../src/core/ports/error-reporter.ts";
import { RateLimiter } from "../../../src/core/rate-limit.ts";
import { CommandRegistry } from "../../../src/core/registry.ts";
import type { Embed, Reply } from "../../../src/core/reply.ts";
import { type Control, type Form, UI_LIMITS } from "../../../src/core/ui.ts";
import {
	DEFAULT_CLOSED_TEXT,
	DEFAULT_STATUS_TEXT,
} from "../../../src/features/schedules/attendance.ts";
import {
	ACTIONS,
	createSchedulesFeature,
	PAGE_SIZE,
	parseAnswers,
	SCHEDULE_CAPABILITY,
	SCHEDULE_MESSAGES,
	TICK_MS,
	withMention,
} from "../../../src/features/schedules/index.ts";
import { pollHours } from "../../../src/features/schedules/inputs.ts";
import { AttendanceStore } from "../../../src/services/attendance.ts";
import {
	MAX_MESSAGE_LENGTH,
	MAX_SCHEDULES,
	type Schedule,
	ScheduleStore,
} from "../../../src/services/schedules.ts";
import { actor, IDS } from "../../../src/testing/fixtures.ts";

const AMS = "Europe/Amsterdam";
// Monday 12 October 2026, 10:00 in Amsterdam.
const NOW = new Date("2026-10-12T08:00:00Z");
const CHANNEL = "100000000000000050";
const OTHER_CHANNEL = "100000000000000051";
const OTHER_MEMBER = "100000000000000012";
const PEOPLE: Record<string, { tier: Tier; holds: string[] }> = {
	[IDS.member]: { tier: "member", holds: [SCHEDULE_CAPABILITY.name] },
	[OTHER_MEMBER]: { tier: "member", holds: [SCHEDULE_CAPABILITY.name] },
	[IDS.admin]: { tier: "admin", holds: [] },
	[IDS.friend]: { tier: "friend", holds: [SCHEDULE_CAPABILITY.name] },
};

const channel = (
	caller: Partial<ResolvedChannel["caller"]> = {},
	id = CHANNEL,
): ResolvedChannel => ({
	id,
	name: id === CHANNEL ? "general" : "events",
	caller: { canPost: true, canMentionEveryone: false, canCreatePolls: true, ...caller },
});

/** Every control on a reply, row by row. */
const controlsOf = (reply: Reply): Control[] => (reply.controls ?? []).flat();

/** Everything an embed says, for matching. */
const said = (embed: Embed | undefined) =>
	[
		embed?.title,
		embed?.description,
		...(embed?.fields ?? []).map((f) => `${f.name}: ${f.value}`),
	].join("\n");

/** Fails if Discord would refuse what's shown. */
function expectFits(outcome: ActionOutcome | { reply: Reply }) {
	if ("kind" in outcome && outcome.kind === "form") {
		const { form } = outcome;
		expect(form.fields.length).toBeLessThanOrEqual(UI_LIMITS.formFields);
		expect([...form.title].length).toBeLessThanOrEqual(UI_LIMITS.formTitle);
		for (const field of form.fields) {
			expect([...field.label].length).toBeLessThanOrEqual(UI_LIMITS.fieldLabel);
			expect([...(field.description ?? "")].length).toBeLessThanOrEqual(UI_LIMITS.fieldDescription);
		}
		return;
	}
	if (!("reply" in outcome)) return;
	const rows = outcome.reply.controls ?? [];
	expect(rows.length).toBeLessThanOrEqual(UI_LIMITS.rows);
	for (const row of rows) {
		expect(row.length).toBeLessThanOrEqual(UI_LIMITS.buttonsPerRow);
		for (const control of row) {
			if (control.kind === "select") {
				expect(row).toHaveLength(1);
				expect(control.options.length).toBeLessThanOrEqual(UI_LIMITS.options);
			}
		}
	}
}

function visibleChannels(...ids: string[]) {
	return new Map(ids.map((id) => [id, channel({ canMentionEveryone: true }, id).caller]));
}

function setup(options: { check?: ChannelCheck } = {}) {
	const store = new ScheduleStore({ logger: silentLogger });
	const posts = new ChannelPosts();
	const posted: ChannelPost[] = [];
	const attendancePosts: AttendanceMessage[] = [];
	const attendanceEdits: AttendanceMessage[] = [];
	const attendance = new AttendanceStore({ logger: silentLogger });
	const clock = { now: NOW };
	const poster = {
		visibleChannels: vi.fn(async (_ref: string) => visibleChannels(CHANNEL, OTHER_CHANNEL)),
		check: vi.fn(
			async (_id: string, _post: ChannelPost): Promise<ChannelCheck> =>
				options.check ?? { ok: true, name: "general" },
		),
		post: vi.fn(async (_id: string, post: ChannelPost) => {
			posted.push(post);
			return {
				url: `https://discord.com/channels/1/2/${posted.length}`,
				messageId: String(posted.length),
			};
		}),
		postAttendance: vi.fn(async (_id: string, message: AttendanceMessage) => {
			attendancePosts.push(message);
			return {
				url: `https://discord.com/channels/1/2/9${attendancePosts.length}`,
				messageId: `9${attendancePosts.length}`,
			};
		}),
		editAttendance: vi.fn(async (_id: string, _message: string, message: AttendanceMessage) => {
			attendanceEdits.push(message);
		}),
		postDoorbell: vi.fn(async () => ({
			url: "https://discord.com/channels/1/2/9",
			messageId: "9",
		})),
		editDoorbell: vi.fn(async () => {}),
	};
	posts.use(poster);
	const info = vi.fn();
	const logger = { ...silentLogger, info };
	logger.child = () => logger;
	const feature = createSchedulesFeature({
		store,
		posts,
		timezone: AMS,
		stillAllowed: async () => true,
		interpolator: createInterpolator({ timezone: AMS, now: () => clock.now }),
		logger,
		reporter: nullErrorReporter,
		attendance,
		now: () => clock.now,
	});
	const registry = new CommandRegistry({
		capabilities: new CapabilityRegistry([SCHEDULE_CAPABILITY]),
	});
	registry.register(feature);
	const dispatcher = new Dispatcher({
		registry,
		identity: new IdentityService(
			[{ name: "t", tierFor: async (a: PlatformActor) => PEOPLE[a.userId]?.tier ?? null }],
			[{ name: "t", capabilitiesFor: async (a: PlatformActor) => PEOPLE[a.userId]?.holds ?? [] }],
		),
		rateLimiter: new RateLimiter({ capacity: 10_000, refillPerSecond: 0, now: () => 0 }),
		logger,
		reporter: nullErrorReporter,
	});
	const who = (userId: string) =>
		actor({ userId, displayName: userId === IDS.member ? "Ada" : "Sam" });

	/** `/schedule`. */
	const open = async (userId: string = IDS.member) => {
		const result = await dispatcher.dispatch({ actor: who(userId), command: "schedule", args: {} });
		expectFits({ reply: result.reply });
		return result;
	};

	const act = async (
		action: string,
		args: Record<string, string | number>,
		opts: { userId?: string; channels?: Record<string, ResolvedChannel> } = {},
	) => {
		const outcome = await dispatcher.act({
			actor: who(opts.userId ?? IDS.member),
			action,
			args,
			...(opts.channels ? { channels: opts.channels } : {}),
		});
		expectFits(outcome);
		return outcome;
	};

	/** Uses the control labelled `label` (or the select whose placeholder it is). */
	const click = (
		reply: Reply,
		label: string,
		values: string[] = [],
		userId: string = IDS.member,
	) => {
		const control = controlsOf(reply).find(
			(c) =>
				(c.kind === "select" ? c.placeholder : c.label) === label ||
				(c.kind !== "select" && c.label.startsWith(label)),
		);
		if (!control || control.kind === "link") throw new Error(`no control "${label}"`);
		const args = { ...control.call.args } as Record<string, string | number>;
		if (control.kind === "select") args[control.arg] = values.join(", ");
		return act(control.call.action, args, { userId });
	};

	/** Submits a form with these fields (and a picked channel when the form has one). */
	const submit = (
		form: Form,
		fields: Record<string, string>,
		opts: { channel?: ResolvedChannel; userId?: string } = {},
	) => {
		const hasChannel = form.fields.some((f) => f.kind === "channel" && f.name === "channel");
		// Discord sends the prefilled values too, even if the person changed just one field.
		const existing = form.fields.find((f) => f.kind === "channel" && f.name === "channel");
		const picked =
			opts.channel ?? channel({}, existing?.kind === "channel" ? existing.value : undefined);
		const defaults = Object.fromEntries(
			form.fields.flatMap((f) =>
				hasChannel && f.kind === "text" && f.value !== undefined ? [[f.name, f.value]] : [],
			),
		);
		return act(
			form.submit.action,
			{
				...(form.submit.args as Record<string, string>),
				...defaults,
				...fields,
				...(hasChannel ? { channel: picked.id } : {}),
			},
			{
				...(hasChannel ? { channels: { channel: picked } } : {}),
				...(opts.userId ? { userId: opts.userId } : {}),
			},
		);
	};

	const newForm = async (label: string) => formOf(await click((await open()).reply, label));
	const revise = async (draft: Reply, fields: Record<string, string>, ch?: ResolvedChannel) =>
		replyOf(await submit(formOf(await click(draft, "Edit details")), fields, { channel: ch }));
	const setChannel = (draft: Reply, ch: ResolvedChannel = channel()) => revise(draft, {}, ch);

	const draftMessage = async (fields: Record<string, string> = {}, ch = channel()) =>
		submit(
			await newForm("New message"),
			{ when: "wed 19:00", text: "Pizza night tonight!", ...fields },
			{ channel: ch },
		);
	const draftPoll = async (fields: Record<string, string> = {}, ch = channel()) =>
		submit(
			await newForm("New poll"),
			{ when: "wed 19:00", question: "Who's coming?", answers: "Yes\nNo\nMaybe", ...fields },
			{ channel: ch },
		);
	const draftAttendance = async (fields: Record<string, string> = {}, ch = channel()) =>
		submit(
			await newForm("New attendance poll"),
			{ when: "wed 19:00", question: "Who's coming on {{day}}?", ...fields },
			{ channel: ch },
		);
	const preset = async (label: string, fields: Record<string, string> = {}) =>
		replyOf(await submit(await newForm(label), fields));

	const pollOptions = async (draft: Reply) => replyOf(await click(draft, "Poll options"));
	const backToDraft = async (panel: Reply) => replyOf(await click(panel, "← Back to draft"));

	/** Makes and saves a message, returning the schedule's panel. */
	const message = async (fields: Record<string, string> = {}, ch: ResolvedChannel = channel()) =>
		click(replyOf(await draftMessage(fields, ch)), "Save");

	/** A stored schedule's panel. */
	const panel = async (id: string, userId: string = IDS.member) =>
		act(ACTIONS.open, { id }, { userId });

	/** One check by the background runner at the clock's time, as `start()` does. */
	const tick = async () => {
		const stop = feature.start?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		stop?.();
	};

	return {
		store,
		attendance,
		attendancePosts,
		attendanceEdits,
		draftAttendance,
		poster,
		posted,
		clock,
		tick,
		feature,
		dispatcher,
		info,
		open,
		act,
		click,
		submit,
		newForm,
		revise,
		setChannel,
		preset,
		pollOptions,
		backToDraft,
		draftMessage,
		draftPoll,
		message,
		panel,
	};
}

/** The reply an action replaced its message with. */
function replyOf(outcome: ActionOutcome): Reply {
	if (outcome.kind !== "update") {
		throw new Error(`expected an update, got ${JSON.stringify(outcome)}`);
	}
	return outcome.reply;
}

function formOf(outcome: ActionOutcome): Form {
	if (outcome.kind !== "form") throw new Error(`expected a form, got ${JSON.stringify(outcome)}`);
	return outcome.form;
}

const labels = (reply: Reply) =>
	controlsOf(reply).map((c) => (c.kind === "select" ? `[${c.placeholder}]` : c.label));

const button = (reply: Reply, label: string) =>
	controlsOf(reply).find((c) => c.kind === "button" && c.label.startsWith(label)) as
		| Extract<Control, { kind: "button" }>
		| undefined;

const selectOf = (reply: Reply, placeholder: string) =>
	controlsOf(reply).find((c) => c.kind === "select" && c.placeholder === placeholder) as
		| Extract<Control, { kind: "select" }>
		| undefined;

/** Adds a schedule straight to the store. */
function add(store: ScheduleStore, over: Partial<Omit<Schedule, "id">> = {}): Schedule {
	return store.add({
		name: "Pizza",
		channelId: CHANNEL,
		channelName: "general",
		post: { kind: "message", text: "Pizza night tonight!" },
		start: "2026-10-14T19:00",
		recurrence: { kind: "once" },
		paused: false,
		createdBy: { ref: `discord:${IDS.member}`, name: "Ada" },
		createdAt: NOW.toISOString(),
		lastRunAt: null,
		...over,
	});
}

describe("pollHours", () => {
	it("reads poll durations with the shared duration parser, in whole hours", () => {
		expect(pollHours("1 hour")).toBe(1);
		expect(pollHours("3 days")).toBe(72);
		expect(pollHours("2 weeks")).toBe(336);
		expect(pollHours("90m")).toBeUndefined();
		expect(pollHours("soon")).toBeUndefined();
	});
});

describe("parseAnswers", () => {
	it("takes one per line, trimmed, without blanks or repeats", () => {
		expect(parseAnswers(" Yes \n\nNo\nYes\n")).toEqual(["Yes", "No"]);
		expect(() => parseAnswers("Yes")).toThrow(/2 to 10/);
		expect(() => parseAnswers(`Yes\n${"x".repeat(56)}`)).toThrow(/at most 55/);
	});
});

describe("who may schedule", () => {
	it("allows friends and members with a grant and refuses guests and ungranted admins", async () => {
		const { open, act } = setup();
		expect((await open()).reply.embeds?.[0]?.title).toBe("Scheduled posts");
		expect((await open(IDS.friend)).reply.embeds?.[0]?.title).toBe("Scheduled posts");
		for (const userId of [IDS.admin, IDS.guest]) {
			expect((await open(userId)).reply.text).toBe(MESSAGES.deniedTier);
			expect(await act(ACTIONS.home, {}, { userId })).toEqual({
				kind: "refused",
				reply: { text: MESSAGES.deniedTier, private: true },
			});
		}
	});

	it("is one command with no options, and every action but voting needs the same access", () => {
		const { feature } = setup();
		expect(feature.commands).toEqual([
			expect.objectContaining({ name: "schedule", private: true, access: expect.anything() }),
		]);
		expect(feature.commands?.[0]).not.toHaveProperty("subcommands");
		expect(feature.commands?.[0]?.options).toBeUndefined();
		for (const action of feature.actions ?? []) {
			expect(action.access).toEqual(
				action.name === ATTEND_ACTION
					? { minTier: "guest", restriction: "attendance" }
					: { minTier: "friend", capability: "schedule-posts" },
			);
		}
		expect((feature.actions ?? []).map((a) => a.name).sort()).toEqual(
			[...Object.values(ACTIONS), ATTEND_ACTION].sort(),
		);
	});

	it("registers the capability with a description for admins", () => {
		expect(SCHEDULE_CAPABILITY).toEqual({
			name: "schedule-posts",
			description: "Schedule messages and polls in channels they can post in",
		});
	});
});

describe("the list", () => {
	it("filters before counting, sorting and paging, including when a page is refreshed", async () => {
		const { open, store, act, poster } = setup();
		poster.visibleChannels.mockImplementation(async (ref) =>
			visibleChannels(ref === `discord:${IDS.member}` ? CHANNEL : OTHER_CHANNEL),
		);
		for (let i = 0; i < PAGE_SIZE; i++) add(store);
		const before = (await open()).reply;
		const hidden = add(store, {
			name: "Secret first line",
			channelId: OTHER_CHANNEL,
			channelName: "staff",
			paused: true,
			createdBy: { ref: `discord:${OTHER_MEMBER}`, name: "Sam" },
		});
		expect((await open()).reply).toEqual(before);
		expect(replyOf(await act(ACTIONS.home, { page: 1 }))).toEqual(before);
		const theirs = (await open(OTHER_MEMBER)).reply;
		expect(said(theirs.embeds?.[0])).toContain("**1** scheduled · **1** yours · **1** paused");
		expect(selectOf(theirs, "Choose a schedule…")?.options.map((o) => o.value)).toEqual([
			hidden.id,
		]);
		expect(poster.visibleChannels).toHaveBeenCalledTimes(4);
	});

	it("offers new schedules and both attendance presets on an empty list", async () => {
		const { open } = setup();
		const { reply } = await open();
		expect(reply.private).toBe(true);
		expect(said(reply.embeds?.[0])).toContain("No schedules to show");
		expect(labels(reply)).toEqual([
			"New message",
			"New poll",
			"New attendance poll",
			"Weeknight (Mon→Wed)",
			"Weekend (Fri→Sun)",
		]);
		expect(button(reply, "New message")?.style).toBe("primary");
	});

	it("counts them, and lists soonest first with paused and finished ones last", async () => {
		const { open, store } = setup();
		add(store, { name: "Later", start: "2026-10-20T19:00" });
		add(store, { name: "Paused", paused: true });
		add(store, {
			name: "Theirs",
			start: "2026-10-13T19:00",
			createdBy: { ref: `discord:${OTHER_MEMBER}`, name: "Sam" },
		});
		add(store, { name: "Finished", start: "2026-10-12T09:00", lastRunAt: NOW.toISOString() });
		add(store, {
			name: "Soonest",
			start: "2026-10-12T19:00",
			recurrence: { kind: "monthly", everyMonths: 2 },
		});
		const { reply } = await open();
		expect(said(reply.embeds?.[0])).toContain("**5** scheduled · **4** yours · **1** paused");
		expect(said(reply.embeds?.[0])).toContain(`Times are in ${AMS}.`);
		const list = selectOf(reply, "Choose a schedule…");
		expect(list?.options.map((o) => o.label)).toEqual([
			"💬 Soonest",
			"💬 Theirs",
			"💬 Later",
			"💬 Paused",
			"💬 Finished",
		]);
		expect(list?.options.map((o) => o.description)).toEqual([
			"#general · next Mon 12 Oct 19:00 · every 2 months on the 12th",
			"#general · next Tue 13 Oct 19:00 · once · by Sam",
			"#general · next Tue 20 Oct 19:00 · once",
			"#general · paused · once",
			"#general · finished · once",
		]);
		expect(labels(reply)).toEqual([
			"[Choose a schedule…]",
			"New message",
			"New poll",
			"New attendance poll",
			"Weeknight (Mon→Wed)",
			"Weekend (Fri→Sun)",
		]);
	});

	it("pages past 25, with Previous and Next", async () => {
		const { open, click, store } = setup();
		for (let i = 0; i < 30; i++)
			add(store, {
				name: `Post ${i}`,
				start: `2026-10-${String(13 + (i % 15)).padStart(2, "0")}T19:00`,
			});
		const first = (await open()).reply;
		expect(selectOf(first, "Choose a schedule…")?.options).toHaveLength(PAGE_SIZE);
		expect(said(first.embeds?.[0])).toContain("Page 1 of 2.");
		expect(button(first, "‹ Previous")?.disabled).toBe(true);
		expect(button(first, "Next ›")?.disabled).toBeUndefined();
		const second = replyOf(await click(first, "Next ›"));
		expect(selectOf(second, "Choose a schedule…")?.options).toHaveLength(5);
		expect(said(second.embeds?.[0])).toContain("Page 2 of 2.");
		expect(button(second, "Next ›")?.disabled).toBe(true);
		// A page that's gone (schedules deleted since) shows the last one.
		expect(said(replyOf(await click(second, "Next ›")).embeds?.[0])).toContain("Page 2 of 2.");
	});

	it("shows names people chose as plain text, not formatting", async () => {
		const { panel, store } = setup();
		const { id } = add(store, { name: "**@everyone** [x](https://e.x)" });
		expect(said(replyOf(await panel(id)).embeds?.[0])).toContain(
			"\\*\\*@everyone\\*\\* \\[x\\](https://e.x)",
		);
	});

	it("includes the last delivery outcome in the list (#303)", async () => {
		const { open, store } = setup();
		add(store, {
			name: "Posted",
			start: "2026-10-13T19:00",
			lastOutcome: { at: "2026-10-06T17:00:00.000Z", result: "posted" },
		});
		add(store, {
			name: "Skipped",
			start: "2026-10-14T19:00",
			lastOutcome: { at: "2026-10-07T17:00:00.000Z", result: "skipped", reason: "too_late" },
		});
		add(store, {
			name: "Failed",
			start: "2026-10-15T19:00",
			lastOutcome: { at: "2026-10-08T17:00:00.000Z", result: "failed", reason: "error" },
		});
		const list = selectOf((await open()).reply, "Choose a schedule…");
		expect(list?.options.map((o) => [o.label, o.description])).toEqual([
			["💬 Posted", "#general · next Tue 13 Oct 19:00 · posted · once"],
			["💬 Skipped", "#general · next Wed 14 Oct 19:00 · skipped · once"],
			["💬 Failed", "#general · next Thu 15 Oct 19:00 · failed · once"],
		]);
	});
});

describe("making a message", () => {
	it("opens a single explained form straight from New message", async () => {
		const { newForm } = setup();
		const form = await newForm("New message");
		expect(form.fields.map((f) => f.name)).toEqual(["channel", "text", "when"]);
		expect(form.fields.every((f) => f.description)).toBe(true);
		expect(form.fields[2]?.description).toContain(AMS);
	});

	it("shows a draft with the time it understood and the post filled in, and saves nothing yet", async () => {
		const { draftMessage, store } = setup();
		const reply = replyOf(await draftMessage({ text: "Pizza on {{day}} {{date}} ({{unknown}})" }));
		expect(reply.text).toBe("Pizza on Wednesday 14 October 2026 ({{unknown}})");
		const summary = said(reply.embeds?.[0]);
		expect(summary).toContain("New message");
		expect(summary).toContain("Nothing is saved until you press **Save**.");
		expect(summary).toContain("Would post once on **Wed 14 Oct 2026, 19:00** in #general");
		expect(summary).not.toContain("{{date}}");
		expect(summary).toContain("with dates filled in");
		expect(labels(reply)).toEqual(["Edit details", "Mention someone…", "Rename", "Save", "Cancel"]);
		expect(button(reply, "Save")?.disabled).toBeUndefined();
		expect(store.all()).toEqual([]);
	});

	it("saves on Save, keeps tokens in the store, and shows the schedule", async () => {
		const { message, store, info } = setup();
		const reply = replyOf(await message({ text: "On {{date}}" }));
		expect(store.all()).toHaveLength(1);
		expect(store.all()[0]).toMatchObject({
			name: "On {{date}}",
			channelId: CHANNEL,
			channelName: "general",
			post: { kind: "message", text: "On {{date}}" },
			start: "2026-10-14T19:00",
			recurrence: { kind: "once" },
			createdBy: { ref: `discord:${IDS.member}`, name: "Ada" },
		});
		expect(said(reply.embeds?.[0])).toContain("✅ **Saved.**");
		expect(reply.text).toBe("On 14 October 2026");
		// Title is filled like the body so it doesn't look like a second, different message (#242).
		expect(reply.embeds?.[0]?.title).toBe("💬 On 14 October 2026");
		expect(info).toHaveBeenCalledWith(
			expect.objectContaining({ event: "schedule.created", kind: "message", recurrence: "once" }),
			"scheduled a post",
		);
	});

	it.each<[string, Record<string, string>, ResolvedChannel | undefined, string]>([
		[
			"a time it can't read",
			{ when: "someday" },
			undefined,
			"**Post when**: I couldn't understand it.",
		],
		["a time that's passed", { when: "today 9:00" }, undefined, "09:00, which has already passed"],
		["an empty message", { text: "   " }, undefined, SCHEDULE_MESSAGES.emptyMessage],
		["a channel they can't post in", {}, channel({ canPost: false }), SCHEDULE_MESSAGES.cantPost],
	])("explains %s in the draft, and won't save it", async (_, fields, ch, problem) => {
		const { draftMessage, click, store } = setup();
		const reply = replyOf(await draftMessage(fields, ch));
		expect(said(reply.embeds?.[0])).toContain(`⚠️ `);
		expect(said(reply.embeds?.[0])).toContain(problem);
		expect(reply.embeds?.[0]?.accent).toBe("warning");
		expect(button(reply, "Save")?.disabled).toBe(true);
		expect(button(reply, "Fix it")?.style).toBe("primary");
		// Even if the button is used anyway, nothing is saved.
		expect(said(replyOf(await click(reply, "Save")).embeds?.[0])).toContain(problem);
		expect(store.all()).toEqual([]);
	});

	it.each(["visibility", "bot"])(
		"delivers a one-off that becomes due during the %s check on Save",
		async (step) => {
			const ctx = setup();
			const draft = replyOf(await ctx.draftMessage({ when: "10:01" }));
			ctx.clock.now = new Date("2026-10-12T08:00:59.900Z");
			const advance = () => {
				ctx.clock.now = new Date("2026-10-12T08:01:00.100Z");
			};
			if (step === "visibility") {
				ctx.poster.visibleChannels.mockImplementationOnce(async () => {
					advance();
					return visibleChannels(CHANNEL);
				});
			} else {
				ctx.poster.check.mockImplementationOnce(async () => {
					advance();
					return { ok: true, name: "general" };
				});
			}
			const saved = replyOf(await ctx.click(draft, "Save"));
			expect(said(saved.embeds?.[0])).not.toContain("nothing left");
			expect(ctx.store.all()[0]?.start).toBe("2026-10-12T10:01");
			expect(ctx.store.all()[0]?.lastRunAt).toBeNull();
			await ctx.tick();
			await ctx.tick();
			expect(ctx.posted).toHaveLength(1);
			expect(ctx.store.all()).toEqual([]);
		},
	);

	it("does not deliver a historical monthly anchor as a missed post", async () => {
		const ctx = setup();
		ctx.clock.now = new Date("2027-02-10T11:00:00Z");
		await ctx.message({ when: "monthly 31 09:00" });
		expect(ctx.store.all()[0]).toMatchObject({
			start: "2027-01-31T09:00",
			lastRunAt: ctx.clock.now.toISOString(),
		});
		await ctx.tick();
		expect(ctx.store.all()[0]?.lastOutcome).toBeUndefined();
		ctx.clock.now = new Date("2027-02-28T08:00:00Z");
		await ctx.tick();
		expect(ctx.posted).toHaveLength(1);
	});

	it("says why Pixel itself can't post there", async () => {
		const { draftMessage } = setup({ check: { ok: false, problem: "it can't see the channel" } });
		expect(said(replyOf(await draftMessage()).embeds?.[0])).toContain(
			"I can't post there: it can't see the channel.",
		);
	});

	it("refuses a message that tokens would push over 2000 characters", async () => {
		const { draftMessage } = setup();
		const reply = replyOf(await draftMessage({ text: `${"x".repeat(1986)}{{date}}` }));
		expect(said(reply.embeds?.[0])).toMatch(/2000-character limit/);
		expect(button(reply, "Save")?.disabled).toBe(true);
	});

	it("reopens all the submitted fields on Fix it, including an invalid time", async () => {
		const { draftMessage, click, submit, store } = setup();
		const reply = replyOf(await draftMessage({ when: "monthly 33 8am", text: "Hi" }));
		expect(said(reply.embeds?.[0])).toContain(SCHEDULE_MESSAGES.badMonthDay);
		const form = formOf(await click(reply, "Fix it"));
		expect(form.fields).toMatchObject([
			{ name: "channel", value: CHANNEL },
			{ name: "text", value: "Hi" },
			{ name: "when", value: "monthly 33 8am" },
		]);
		const fixed = replyOf(await submit(form, { when: "monthly 31 8am" }));
		expect(button(fixed, "Save")?.disabled).toBeUndefined();
		expect(store.all()).toHaveLength(0);
	});

	it("takes weekly days and a time, with no separate date that can disagree", async () => {
		const { draftMessage, click, revise, store } = setup();
		const reply = replyOf(await draftMessage({ when: "every Wednesday at 7pm" }));
		expect(said(reply.embeds?.[0])).toContain(
			"Would post every Wednesday at **19:00** in #general, next on **Wed 14 Oct**",
		);
		const changed = await revise(reply, { when: "every wed, sat 19:00" });
		expect(said(changed.embeds?.[0])).toContain("every Wednesday and Saturday");
		const once = await revise(changed, { when: "wed 19:00" });
		expect(said(once.embeds?.[0])).toContain("Would post once on **Wed 14 Oct 2026, 19:00**");
		const fortnightly = await revise(once, { when: "every other Wednesday at 7 pm" });
		expect(said(fortnightly.embeds?.[0])).toContain("every other week on Wednesday");
		await click(fortnightly, "Save");
		expect(store.all()[0]?.recurrence).toEqual({ kind: "weekly", everyWeeks: 2, days: ["wed"] });
	});

	it("posts at the end of the named weekday for midnight and refuses ambiguous date shifts", async () => {
		const ctx = setup();
		await ctx.message({ when: "every Wed midnight" });
		expect(ctx.store.all()[0]).toMatchObject({
			start: "2026-10-15T00:00",
			recurrence: { days: ["thu"] },
		});
		for (const when of ["monthly 31 midnight", "every other Wed, Sun midnight"]) {
			const draft = replyOf(await ctx.draftMessage({ when }));
			expect(said(draft.embeds?.[0])).toContain("00:00");
			expect(button(draft, "Save")?.disabled).toBe(true);
		}
	});

	it("derives a weekly Friday 08:00 start from days and time alone", async () => {
		const { draftMessage, click, store } = setup();
		const reply = replyOf(await draftMessage({ when: "every Fri 08:00" }));
		expect(said(reply.embeds?.[0])).toContain(
			"Would post every Friday at **08:00** in #general, next on **Fri 16 Oct**",
		);
		await click(reply, "Save");
		expect(store.all()[0]).toMatchObject({
			start: "2026-10-16T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["fri"] },
		});
	});

	it.each([
		["monthly", { kind: "monthly", everyMonths: 1 }, "monthly on the 14th"],
		["every 2 months", { kind: "monthly", everyMonths: 2 }, "every other month on the 14th"],
	])("repeats %s, and opens an edit on the same choice", async (repeat, recurrence, shown) => {
		const { draftMessage, click, panel, store } = setup();
		const reply = replyOf(await draftMessage({ when: `${repeat} on the 14th at 19:00` }));
		expect(said(reply.embeds?.[0])).toContain(shown);
		await click(reply, "Save");
		const saved = store.all()[0] as Schedule;
		expect(saved.recurrence).toEqual(recurrence);
		const form = formOf(await click(replyOf(await panel(saved.id)), "Edit"));
		expect(form.fields.find((f) => f.name === "when")).toMatchObject({
			value:
				repeat === "monthly"
					? "Monthly on the 14th at 19:00"
					: "Every 2 months on the 14th at 19:00",
		});
	});

	it("refuses a weekday it cannot read without silently switching to once", async () => {
		const { draftMessage } = setup();
		const reply = replyOf(await draftMessage({ when: "every funday at 19:00" }));
		expect(said(reply.embeds?.[0])).toContain(SCHEDULE_MESSAGES.needDays);
		expect(button(reply, "Save")?.disabled).toBe(true);
	});

	it("allows user and role mentions for anyone who can post, refuses @everyone without permission", async () => {
		const { draftMessage } = setup();
		// User mentions work without canMentionEveryone
		const withUser = replyOf(await draftMessage({ text: "Hi <@123456789>" }));
		expect(button(withUser, "Save")?.disabled).toBeUndefined();
		// @everyone without permission is refused
		const withEveryone = replyOf(
			await draftMessage({ text: "Hi @everyone" }, channel({ canMentionEveryone: false })),
		);
		expect(button(withEveryone, "Save")?.disabled).toBe(true);
		expect(said(withEveryone.embeds?.[0])).toContain("can't use @everyone or @here");
		// @everyone with permission works
		const allowed = replyOf(
			await draftMessage({ text: "Hi @everyone" }, channel({ canMentionEveryone: true })),
		);
		expect(button(allowed, "Save")?.disabled).toBeUndefined();
	});

	it("validates mentions even when the channel is changed", async () => {
		const { draftMessage, click, submit } = setup();
		const withEveryone = replyOf(
			await draftMessage({ text: "Hi @everyone" }, channel({ canMentionEveryone: true })),
		);
		expect(button(withEveryone, "Save")?.disabled).toBeUndefined();
		// Move to a channel where they can't mention everyone
		const moved = replyOf(
			await submit(
				formOf(await click(withEveryone, "Edit details")),
				{},
				{
					channel: channel({ canMentionEveryone: false }),
				},
			),
		);
		expect(said(moved.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantMentionEveryone);
		expect(button(moved, "Save")?.disabled).toBe(true);
	});

	it("is renamed with a form, and goes back to the text's start when the name is cleared", async () => {
		const { draftMessage, click, act, store } = setup();
		const reply = replyOf(await draftMessage());
		const form = formOf(await click(reply, "Rename"));
		expect(form.fields).toEqual([expect.objectContaining({ name: "name", required: false })]);
		const named = replyOf(
			await act(form.submit.action, { ...(form.submit.args as object), name: "Pizza" } as never),
		);
		expect(formOf(await click(named, "Rename")).fields[0]).toMatchObject({ value: "Pizza" });
		const cleared = replyOf(await act(form.submit.action, form.submit.args as never));
		expect(formOf(await click(cleared, "Rename")).fields[0]).not.toEqual(
			expect.objectContaining({ value: "Pizza" }),
		);
		await click(named, "Save");
		expect(store.all()[0]?.name).toBe("Pizza night tonight!");
	});

	it("cancels without saving", async () => {
		const { draftMessage, click, store } = setup();
		const reply = replyOf(await click(replyOf(await draftMessage()), "Cancel"));
		expect(said(reply.embeds?.[0])).toContain("Nothing was saved.");
		expect(store.all()).toEqual([]);
	});

	it("says the store is full rather than failing", async () => {
		const { draftMessage, click, store } = setup();
		for (let i = 0; i < MAX_SCHEDULES; i++) add(store);
		const outcome = await click(replyOf(await draftMessage()), "Save");
		expect(outcome).toEqual({
			kind: "refused",
			reply: { text: expect.stringContaining("Delete one first"), private: true },
			problem: true,
		});
	});
});

describe("mentioning someone in a message", () => {
	const PICKED = "100000000000000077";
	const pick = (
		ctx: ReturnType<typeof setup>,
		form: Form,
		user: { id: string; isBot?: boolean } = { id: PICKED },
	) =>
		ctx.dispatcher.act({
			actor: actor({ userId: IDS.member, displayName: "Ada" }),
			action: form.submit.action,
			args: { ...(form.submit.args as Record<string, string>), user: user.id },
			users: {
				user: { id: user.id, displayName: "Bea", handle: "bea", isBot: user.isBot ?? false },
			},
		});

	it("picks a person and adds their mention to the end of the message", async () => {
		const ctx = setup();
		const reply = replyOf(await ctx.draftMessage({ text: "Pizza night!  " }));
		const form = formOf(await ctx.click(reply, "Mention someone…"));
		expect(form.fields.map((f) => [f.kind, f.name])).toEqual([["user", "user"]]);
		const updated = replyOf(await pick(ctx, form));
		expect(updated.text).toBe(`Pizza night! <@${PICKED}>`);
		await ctx.click(updated, "Save");
		expect(ctx.store.all()[0]?.post).toEqual({
			kind: "message",
			text: `Pizza night! <@${PICKED}>`,
		});
	});

	it("is only offered on a message, not a poll", async () => {
		const ctx = setup();
		expect(labels(replyOf(await ctx.draftMessage()))).toContain("Mention someone…");
		expect(labels(replyOf(await ctx.draftPoll()))).not.toContain("Mention someone…");
	});

	it("refuses a bot, and a mention that won't fit", async () => {
		const ctx = setup();
		const form = formOf(await ctx.click(replyOf(await ctx.draftMessage()), "Mention someone…"));
		expect(await pick(ctx, form, { id: PICKED, isBot: true })).toMatchObject({
			kind: "refused",
			reply: { text: expect.stringContaining("can't be a bot") },
		});
		const full = replyOf(await ctx.draftMessage({ text: "x".repeat(MAX_MESSAGE_LENGTH - 5) }));
		expect(await pick(ctx, formOf(await ctx.click(full, "Mention someone…")))).toMatchObject({
			kind: "refused",
			reply: { text: SCHEDULE_MESSAGES.mentionTooLong },
		});
	});

	it("puts the mention on its own when the message is empty", () => {
		expect(withMention("", PICKED)).toBe(`<@${PICKED}>`);
		expect(withMention("Hi\n", PICKED)).toBe(`Hi <@${PICKED}>`);
	});
});

describe("making a poll", () => {
	it("asks for the question, answers, timing, duration and destination together", async () => {
		const form = await setup().newForm("New poll");
		expect(form.fields.map((f) => f.name)).toEqual([
			"channel",
			"question",
			"answers",
			"when",
			"closing",
		]);
		expect(form.fields.every((f) => f.description)).toBe(true);
		expect(form.fields.at(-1)).toMatchObject({ value: "1 day" });
	});

	it("shows the poll, a day and one answer by default, and saves the chosen settings", async () => {
		const { draftPoll, click, pollOptions, backToDraft, store, revise } = setup();
		const reply = replyOf(await draftPoll({ question: "Coming on {{date}}?" }));
		expect(reply.text).toBeUndefined();
		expect(said(reply.embeds?.[1])).toContain("🗳 Coming on 14 October 2026?");
		expect(said(reply.embeds?.[0])).toContain("A poll open for 1 day, one answer each");
		const longer = await revise(reply, { closing: "3 days" });
		const several = replyOf(await click(await pollOptions(longer), "Several answers"));
		expect(labels(several)).toContain("Several answers: on");
		const ready = await backToDraft(several);
		expect(said(ready.embeds?.[0])).toContain("A poll open for 3 days, several answers allowed");
		await click(ready, "Save");
		expect(store.all()[0]?.post).toEqual({
			kind: "poll",
			question: "Coming on {{date}}?",
			answers: ["Yes", "No", "Maybe"],
			durationHours: 72,
			multiple: true,
		});
	});

	it.each<[string, Record<string, string>, ResolvedChannel | undefined, string | RegExp]>([
		["one answer", { answers: "Yes" }, undefined, /2 to 10 different answers/],
		["an empty question", { question: " " }, undefined, SCHEDULE_MESSAGES.emptyQuestion],
		["a channel without polls", {}, channel({ canCreatePolls: false }), SCHEDULE_MESSAGES.cantPoll],
	])("explains %s in the draft", async (_, fields, ch, problem) => {
		const { draftPoll } = setup();
		const reply = replyOf(await draftPoll(fields, ch));
		expect(said(reply.embeds?.[0])).toMatch(problem);
		expect(reply.embeds).toHaveLength(1);
		expect(button(reply, "Save")?.disabled).toBe(true);
	});

	it("only accepts durations for a native poll and supports the full stored range", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftPoll({ closing: "Wednesday at 5pm" }));
		expect(said(draft.embeds?.[0])).toContain("whole number of hours");
		const edit = formOf(await ctx.click(draft, "Fix it"));
		const fixed = replyOf(await ctx.submit(edit, { closing: "32 days" }));
		await ctx.click(fixed, "Save");
		expect(ctx.store.all()[0]?.post).toMatchObject({ durationHours: 768 });
	});

	it("fits every row Discord allows, even weekly", async () => {
		const { draftPoll, pollOptions } = setup();
		const reply = replyOf(await draftPoll({ when: "every Wed at 19:00" }));
		expect(reply.controls?.length).toBeLessThanOrEqual(5);
		expect((await pollOptions(reply)).controls?.length).toBeLessThanOrEqual(5);
	});
});

describe("poll reminders", () => {
	const remindersOf = async (ctx: ReturnType<typeof setup>, reply: Reply) => {
		const options = labels(reply).includes("Poll options")
			? replyOf(await ctx.click(reply, "Poll options"))
			: reply;
		return formOf(await ctx.click(options, "Reminders"));
	};
	const remind = (
		ctx: ReturnType<typeof setup>,
		form: Form,
		fields: Record<string, string>,
		ch?: ResolvedChannel,
	) =>
		ctx.act(
			form.submit.action,
			{
				...(form.submit.args as Record<string, string>),
				...fields,
				...(ch ? { "remind-in": ch.id } : {}),
			},
			ch ? { channels: { "remind-in": ch } } : {},
		);

	it("are off to begin with, and only offered on a poll", async () => {
		const ctx = setup();
		const poll = replyOf(await ctx.draftPoll());
		expect(said(poll.embeds?.[0])).toContain("Reminders: None");
		expect(labels(await ctx.pollOptions(poll))).toContain("Reminders: off");
		expect(labels(replyOf(await ctx.draftMessage()))).not.toContain("Poll options");
		const message = replyOf(await ctx.draftMessage());
		const draft = button(message, "Rename")?.call.args?.draft as string;
		expect(await ctx.act(ACTIONS.reminders, { draft })).toEqual({
			kind: "refused",
			reply: { text: "Reminders only work for polls.", private: true },
			problem: true,
		});
	});

	it("are set on a form, shown on the draft, and saved with the poll", async () => {
		const ctx = setup();
		const form = await remindersOf(ctx, replyOf(await ctx.draftPoll()));
		expect(form.title).toBe("Reminders");
		expect(form.fields.map((f) => [f.kind, f.name, f.required])).toEqual([
			["text", "remind-at", false],
			["channel", "remind-in", false],
		]);
		const set = replyOf(
			await remind(ctx, form, { "remind-at": "6pm" }, channel({}, OTHER_CHANNEL)),
		);
		expect(labels(set)).toContain("Reminders: daily at 18:00");
		const draft = await ctx.backToDraft(set);
		expect(said(draft.embeds?.[0])).toContain(
			`Reminders: Every day at 18:00 (${AMS}) in #general, while the poll is open`,
		);
		const reopened = await remindersOf(ctx, draft);
		expect(reopened.fields).toEqual([
			expect.objectContaining({ name: "remind-at", value: "6pm" }),
			expect.objectContaining({ name: "remind-in", value: OTHER_CHANNEL }),
		]);
		const saved = replyOf(await ctx.click(await ctx.backToDraft(set), "Save"));
		expect(ctx.store.all()[0]?.reminder).toEqual({
			channelId: OTHER_CHANNEL,
			channelName: "general",
			at: "18:00",
		});
		expect(said(saved.embeds?.[0])).toContain("Reminders: Every day at 18:00");
		expect(ctx.info).toHaveBeenCalledWith(
			expect.objectContaining({ event: "schedule.created", reminderChannelId: OTHER_CHANNEL }),
			"scheduled a post",
		);
	});

	it.each<[string, Record<string, string>, ResolvedChannel | undefined, string]>([
		[
			"a time it can't read",
			{ "remind-at": "teatime" },
			channel(),
			"**Remind every day at**: I couldn't understand it.",
		],
		["no channel", { "remind-at": "18:00" }, undefined, SCHEDULE_MESSAGES.noReminderChannel],
		[
			"a channel the person can't post in",
			{ "remind-at": "18:00" },
			channel({ canPost: false }),
			SCHEDULE_MESSAGES.cantRemind,
		],
	])("offer a correction for %s on submission", async (_, fields, ch, problem) => {
		const ctx = setup();
		const form = await remindersOf(ctx, replyOf(await ctx.draftPoll()));
		const invalid = replyOf(await remind(ctx, form, fields, ch));
		expect(invalid.private).toBe(true);
		expect(said(invalid.embeds?.[0])).toContain(problem);
		expect(button(invalid, "Save")?.disabled).toBe(true);
		expect(formOf(await ctx.click(invalid, "Fix it")).title).toBe("Reminders");
	});

	it("say why Pixel itself can't post a reminder there", async () => {
		const ctx = setup();
		const form = await remindersOf(ctx, replyOf(await ctx.draftPoll()));
		ctx.poster.check.mockImplementation(
			async (id: string): Promise<ChannelCheck> =>
				id === OTHER_CHANNEL
					? { ok: false, problem: "it can't see the channel" }
					: { ok: true, name: "general" },
		);
		const invalid = replyOf(
			await remind(ctx, form, { "remind-at": "18:00" }, channel({}, OTHER_CHANNEL)),
		);
		expect(said(invalid.embeds?.[0])).toContain(
			"I can't send reminders there: it can't see the channel.",
		);
		expect(formOf(await ctx.click(invalid, "Fix it")).fields).toMatchObject([
			{ value: "18:00" },
			{ value: OTHER_CHANNEL },
		]);
		ctx.poster.visibleChannels.mockResolvedValue(visibleChannels(CHANNEL));
		const unavailable = replyOf(await ctx.click(invalid, "Fix it"));
		expect(JSON.stringify(unavailable)).not.toContain(OTHER_CHANNEL);
	});

	it("keep an unchanged reminder on an edit, and are turned off by clearing the time", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			post: {
				kind: "poll",
				question: "Q?",
				answers: ["a", "b"],
				durationHours: 24,
				multiple: false,
			},
			reminder: { channelId: OTHER_CHANNEL, channelName: "events", at: "18:00" },
		});
		expect(said(replyOf(await ctx.panel(id)).embeds?.[0])).toContain(
			"Reminders: Every day at 18:00 (Europe/Amsterdam) in #events, while the poll is open",
		);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(replyOf(await ctx.panel(id)), "Edit")), {}),
		);
		expect(labels(await ctx.pollOptions(draft))).toContain("Reminders: daily at 18:00");
		// Even an unchanged destination is checked against the current permissions.
		await ctx.click(draft, "Save");
		expect(ctx.store.get(id)?.reminder).toEqual({
			channelId: OTHER_CHANNEL,
			channelName: "general",
			at: "18:00",
		});
		const again = replyOf(
			await ctx.submit(formOf(await ctx.click(replyOf(await ctx.panel(id)), "Edit")), {}),
		);
		const off = replyOf(await remind(ctx, await remindersOf(ctx, again), {}));
		expect(labels(off)).toContain("Reminders: off");
		await ctx.click(await ctx.backToDraft(off), "Save");
		expect(ctx.store.get(id)?.reminder).toBeUndefined();
	});
});

describe("attendance polls", () => {
	const resultsOf = async (ctx: ReturnType<typeof setup>, reply: Reply) => {
		const options = labels(reply).includes("Poll options")
			? replyOf(await ctx.click(reply, "Poll options"))
			: reply;
		return formOf(await ctx.click(options, "Results"));
	};
	const setResults = (
		ctx: ReturnType<typeof setup>,
		form: Form,
		fields: Record<string, string>,
		ch?: ResolvedChannel,
	) =>
		ctx.act(
			form.submit.action,
			{
				...(form.submit.args as Record<string, string>),
				...fields,
				...(ch ? { "results-in": ch.id } : {}),
			},
			ch ? { channels: { "results-in": ch } } : {},
		);

	it("opens all five explained fields with editable attendance defaults", async () => {
		const form = await setup().newForm("New attendance poll");
		expect(form.title).toBe("New attendance poll");
		expect(form.fields).toMatchObject([
			{ kind: "channel", name: "channel" },
			{ name: "question", value: "Who's coming?" },
			{ name: "answers", value: "Coming\nNot coming" },
			{ name: "when", description: expect.stringContaining("every Fri") },
			{ name: "closing", value: "1 day", description: expect.stringContaining("Wed 17:00") },
		]);
		expect(form.fields.every((f) => f.description)).toBe(true);
	});

	it("renders one Discord modal and restores the channel picker after a permission refusal", async () => {
		const ctx = setup();
		const form = await ctx.newForm("Weeknight");
		const modal = renderForm(form, "test");
		expect(modal.components.map((c) => c.component.type)).toEqual([8, 4, 4, 4, 4]);
		const input = formArgs(form, [
			{
				customId: "channel",
				values: [CHANNEL],
				channel: { id: CHANNEL, name: "general", callerPermissions: null },
			},
			{ customId: "question", value: "Pizza?" },
			{ customId: "answers", value: "Coming\nNot coming" },
			{ customId: "when", value: "every Mon 9am" },
			{ customId: "closing", value: "Wed at 5pm" },
		]);
		if (!input) throw new Error("expected valid form fields");
		const draft = replyOf(
			await ctx.dispatcher.act({
				actor: actor({ userId: IDS.member }),
				action: form.submit.action,
				...input,
			}),
		);
		expect(said(draft.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantPost);
		const fix = formOf(await ctx.click(draft, "Fix it"));
		const rendered = renderForm(fix, "test");
		expect(rendered.components[0]?.component).toMatchObject({
			default_values: [{ id: CHANNEL, type: "channel" }],
		});
		expect(rendered.components[4]?.component).toMatchObject({ value: "Wed at 5pm" });
		const fixed = replyOf(await ctx.submit(fix, {}, { channel: channel({}, OTHER_CHANNEL) }));
		await ctx.click(fixed, "Save");
		expect(ctx.store.all()[0]).toMatchObject({
			channelId: OTHER_CHANNEL,
			reminder: { channelId: OTHER_CHANNEL },
			results: { channelId: OTHER_CHANNEL },
		});
	});

	it("keeps all five values through two corrections, then saves the weekday and time together", async () => {
		const ctx = setup();
		const bad = replyOf(
			await ctx.draftAttendance(
				{
					question: "Pizza on {{date+2}}?",
					answers: "Yes\nNo",
					when: "every Monday 09:00",
					closing: "Wednesday",
				},
				channel({}, OTHER_CHANNEL),
			),
		);
		expect(said(bad.embeds?.[0])).toContain("**Voting closes**");
		expect(button(bad, "Save")?.disabled).toBe(true);
		const fix = formOf(await ctx.click(bad, "Fix it"));
		expect(fix.fields).toMatchObject([
			{ value: OTHER_CHANNEL },
			{ value: "Pizza on {{date+2}}?" },
			{ value: "Yes\nNo" },
			{ value: "every Monday 09:00" },
			{ value: "Wednesday" },
		]);
		const retry = replyOf(await ctx.submit(fix, { closing: "Wednesday 25:00" }));
		expect(button(retry, "Save")?.disabled).toBe(true);
		const good = replyOf(
			await ctx.submit(formOf(await ctx.click(retry, "Fix it")), { closing: "Wednesday at 5 pm" }),
		);
		expect(said(good.embeds?.[0])).toContain(
			"Voting closes **Wed 21 Oct 2026, 17:00** (Europe/Amsterdam)",
		);
		expect(ctx.store.all()).toHaveLength(0);
		const saved = replyOf(await ctx.click(good, "Save"));
		expect(ctx.store.all()[0]).toMatchObject({
			channelId: OTHER_CHANNEL,
			post: {
				kind: "attendance",
				question: "Pizza on {{date+2}}?",
				closeAt: { weekday: "wed", time: "17:00" },
			},
		});
		const edit = formOf(await ctx.click(saved, "Edit"));
		expect(edit.fields.at(-1)).toMatchObject({ name: "closing", value: "Wednesday 17:00" });
		const changed = replyOf(await ctx.submit(edit, { closing: "8 hours" }));
		await ctx.click(changed, "Save");
		expect(ctx.store.all()[0]?.post).toMatchObject({ durationHours: 8 });
		expect(ctx.store.all()[0]?.post).not.toHaveProperty("closeAt");
	});

	it("holds the inputs privately during a lookup outage and retries only the preview", async () => {
		const ctx = setup();
		const form = await ctx.newForm("New attendance poll");
		ctx.poster.visibleChannels.mockRejectedValueOnce(new Error("offline"));
		const pending = replyOf(
			await ctx.submit(form, { question: "Private question", when: "Fri 9am", closing: "Sun 5pm" }),
		);
		expect(pending.private).toBe(true);
		expect(JSON.stringify(pending)).not.toMatch(/Private question|general|offline|Sun 5pm/);
		expect(button(pending, "Save")).toBeUndefined();
		const preview = replyOf(await ctx.click(pending, "Try again"));
		expect(said(preview.embeds?.[1])).toContain("Private question");
		ctx.poster.visibleChannels.mockRejectedValueOnce(new Error("offline"));
		const retry = replyOf(await ctx.click(preview, "Save"));
		expect(button(retry, "Save")).toBeUndefined();
		ctx.poster.visibleChannels.mockResolvedValue(visibleChannels());
		const denied = replyOf(await ctx.click(retry, "Try again"));
		expect(JSON.stringify(denied)).not.toMatch(/Private question|general/);
		expect(ctx.store.all()).toHaveLength(0);
	});

	it("keeps Fix it usable after a failed lookup and offers a refill for optional forms", async () => {
		const ctx = setup();
		const bad = replyOf(await ctx.draftAttendance({ closing: "5pm" }));
		ctx.poster.visibleChannels.mockRejectedValueOnce(new Error("offline"));
		expect(await ctx.click(bad, "Fix it")).toMatchObject({
			kind: "refused",
			reply: { text: SCHEDULE_MESSAGES.lookupFailed, private: true },
		});
		const form = formOf(await ctx.click(bad, "Fix it"));
		expect(form.fields.at(-1)).toMatchObject({ value: "5pm" });
		const good = replyOf(await ctx.submit(form, { closing: "Wed at 5pm" }));
		const results = await resultsOf(ctx, good);
		ctx.poster.visibleChannels.mockRejectedValueOnce(new Error("offline"));
		const held = replyOf(await setResults(ctx, results, { "status-at": "16:00" }, channel()));
		const retry = replyOf(await ctx.click(held, "Try again"));
		expect(said(retry.embeds?.[0])).toContain("16:00");
	});

	it("preserves a new poll and retries verification when the bot permission lookup throws", async () => {
		const ctx = setup();
		ctx.poster.check.mockRejectedValueOnce(new Error("private diagnostic"));
		const pending = replyOf(
			await ctx.draftAttendance({ question: "Special question", closing: "Wed 23:59" }),
		);
		expect(pending.private).toBe(true);
		expect(JSON.stringify(pending)).not.toMatch(/Special question|private diagnostic/);
		const recovered = replyOf(await ctx.click(pending, "Try again"));
		expect(said(recovered.embeds?.[1])).toContain("Special question");
		ctx.poster.check.mockRejectedValueOnce(new Error("offline"));
		const failedSave = replyOf(await ctx.click(recovered, "Save"));
		expect(button(failedSave, "Try again")).toBeDefined();
		expect(ctx.store.all()).toHaveLength(0);
		const verified = replyOf(await ctx.click(failedSave, "Try again"));
		await ctx.click(verified, "Save");
		expect(ctx.store.all()[0]?.post).toMatchObject({
			question: "Special question",
			closeAt: { weekday: "wed", time: "23:59" },
		});
	});

	it("shows all input problems together and only reopens the form while the channel is visible", async () => {
		const ctx = setup();
		const bad = replyOf(
			await ctx.draftAttendance({
				when: "every funday 8am",
				answers: "A".repeat(41),
				closing: "noon",
			}),
		);
		const message = said(bad.embeds?.[0]);
		expect(message).toContain(SCHEDULE_MESSAGES.needDays);
		expect(message).toContain("at most 40 characters");
		expect(message).toContain("**Voting closes**");
		ctx.poster.visibleChannels.mockResolvedValue(visibleChannels());
		const denied = replyOf(await ctx.click(bad, "Fix it"));
		expect(JSON.stringify(denied)).not.toContain("coming");
		expect(ctx.store.all()).toHaveLength(0);
	});

	it.each(["17:00", "Mon and Wed 5pm", "Wed 17:00 extra", "90m", "33 days", "0h 0m"])(
		"refuses an incomplete, ambiguous or unsupported closing value %s",
		async (closing) => {
			const ctx = setup();
			const draft = replyOf(await ctx.draftAttendance({ closing }));
			expect(said(draft.embeds?.[0])).toContain("**Voting closes**");
			expect(button(draft, "Save")?.disabled).toBe(true);
			expect(formOf(await ctx.click(draft, "Fix it")).fields.at(-1)).toMatchObject({
				value: closing,
			});
		},
	);

	it("warns when edited preset totals fall outside the voting window", async () => {
		const ctx = setup();
		const draft = await ctx.preset("Weeknight", { closing: "Wednesday 15:00" });
		expect(said(draft.embeds?.[0])).toContain("Change the time in **Poll options** → **Results**");
	});

	it.each([
		["Wed midnight", "Thu 15 Oct 2026, 00:00", "thu"],
		["Wed 00:00", "Wed 21 Oct 2026, 00:00", "wed"],
		["Sunday at Midnight", "Mon 19 Oct 2026, 00:00", "mon"],
	])("uses the same midnight convention as one-off posts for %s", async (closing, end, weekday) => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance({ when: "Wed 19:00", closing }));
		expect(said(draft.embeds?.[0])).toContain(`Voting closes **${end}**`);
		await ctx.click(draft, "Save");
		expect(ctx.store.all()[0]?.post).toMatchObject({ closeAt: { weekday, time: "00:00" } });
	});

	it("previews the next week when the closing time has already passed on posting day", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance({ when: "Wed 19:00", closing: "Wed 17:00" }));
		expect(said(draft.embeds?.[0])).toContain("Voting closes **Wed 21 Oct 2026, 17:00**");
	});

	it("applies a weeknight preset on the same form with reminders and results in the poll channel", async () => {
		const { newForm, click, submit, store } = setup();
		const form = await newForm("Weeknight");
		expect(form.fields.find((f) => f.name === "when")).toMatchObject({
			value: "Every Monday at 09:00",
		});
		expect(form.fields.find((f) => f.name === "closing")).toMatchObject({
			value: "Wednesday 17:00",
		});
		const draft = replyOf(await submit(form, {}));
		expect(said(draft.embeds?.[0])).toContain("every Monday at **09:00**");
		expect(said(draft.embeds?.[0])).toContain("Reminders: Every day at 12:00");
		await click(draft, "Save");
		expect(store.all()[0]).toMatchObject({
			start: "2026-10-19T09:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["mon"] },
			reminder: { at: "12:00" },
			results: { statusAt: "16:00" },
			post: { kind: "attendance", closeAt: { weekday: "wed", time: "17:00" } },
		});
	});

	it("keeps timing, closing and destination overrides when the channel changes", async () => {
		const ctx = setup();
		let draft = await ctx.preset("Weeknight", { when: "every Tue 10:15", closing: "Thu 17:00" });
		const reminder = formOf(await ctx.click(await ctx.pollOptions(draft), "Reminders"));
		let options = replyOf(
			await ctx.act(
				reminder.submit.action,
				{ ...reminder.submit.args, "remind-at": "13:45", "remind-in": CHANNEL },
				{ channels: { "remind-in": channel() } },
			),
		);
		const results = await resultsOf(ctx, options);
		options = replyOf(
			await setResults(
				ctx,
				results,
				{
					"status-at": "14:00",
					"closed-text": "All done",
				},
				channel({}, OTHER_CHANNEL),
			),
		);
		draft = await ctx.setChannel(await ctx.backToDraft(options));
		await ctx.click(draft, "Save");
		expect(ctx.store.all()[0]).toMatchObject({
			start: "2026-10-13T10:15",
			recurrence: { days: ["tue"] },
			post: { closeAt: { weekday: "thu", time: "17:00" } },
			reminder: { channelId: CHANNEL, at: "13:45" },
			results: { channelId: OTHER_CHANNEL, statusAt: "14:00", closedText: "All done" },
		});
	});

	it("keeps cleared preset options off when choosing a channel later", async () => {
		const ctx = setup();
		const draft = await ctx.preset("Weekend");
		const reminder = formOf(await ctx.click(await ctx.pollOptions(draft), "Reminders"));
		let options = replyOf(await ctx.submit(reminder, {}));
		options = replyOf(await setResults(ctx, await resultsOf(ctx, options), {}));
		await ctx.click(await ctx.setChannel(await ctx.backToDraft(options)), "Save");
		const [schedule] = ctx.store.all();
		expect(schedule).toBeDefined();
		expect(schedule?.reminder).toBeUndefined();
		expect(schedule?.results).toBeUndefined();
	});

	it("keeps preset totals edits and follows the post channel until explicitly overridden", async () => {
		const ctx = setup();
		let draft = await ctx.preset("Weekend");
		const options = replyOf(
			await setResults(ctx, await resultsOf(ctx, draft), { "status-at": "14:30" }, channel()),
		);
		draft = await ctx.setChannel(await ctx.backToDraft(options));
		draft = await ctx.setChannel(draft, channel({}, OTHER_CHANNEL));
		await ctx.click(draft, "Save");
		expect(ctx.store.all()[0]).toMatchObject({
			reminder: { channelId: OTHER_CHANNEL },
			results: { channelId: OTHER_CHANNEL, statusAt: "14:30" },
		});
	});

	it("keeps preset destinations linked when Discord resubmits the prefilled channel", async () => {
		const ctx = setup();
		const draft = await ctx.preset("Weeknight");
		const reminder = formOf(await ctx.click(await ctx.pollOptions(draft), "Reminders"));
		let options = replyOf(
			await ctx.act(
				reminder.submit.action,
				{ ...reminder.submit.args, "remind-at": "13:45", "remind-in": CHANNEL },
				{ channels: { "remind-in": channel() } },
			),
		);
		options = replyOf(
			await setResults(
				ctx,
				await resultsOf(ctx, options),
				{ "closed-text": "All done" },
				channel(),
			),
		);
		const moved = await ctx.setChannel(await ctx.backToDraft(options), channel({}, OTHER_CHANNEL));
		await ctx.click(moved, "Save");
		expect(ctx.store.all()[0]).toMatchObject({
			reminder: { channelId: OTHER_CHANNEL, at: "13:45" },
			results: { channelId: OTHER_CHANNEL, closedText: "All done" },
		});
	});

	it.each([
		["Weeknight", "2026-10-19", "2026-10-21"],
		["Weekend", "2026-10-16", "2026-10-18"],
	])("posts both interim and closing totals for %s", async (label, postDay, closeDay) => {
		const ctx = setup();
		const draft = await ctx.preset(label);
		await ctx.click(draft, "Save");
		ctx.clock.now = new Date(`${postDay}T07:00:05Z`);
		await ctx.tick();
		expect(ctx.attendance.all()[0]?.results?.statusAt).toBe(`${closeDay}T14:00:00.000Z`);
		ctx.clock.now = new Date(`${closeDay}T14:00:05Z`);
		await ctx.tick();
		expect(ctx.posted).toEqual([{ kind: "message", text: expect.stringContaining("So far") }]);
		ctx.clock.now = new Date(`${closeDay}T15:00:05Z`);
		await ctx.tick();
		expect(ctx.posted).toHaveLength(2);
		expect(ctx.posted[1]).toMatchObject({
			kind: "message",
			text: expect.stringContaining("poll has closed"),
		});
	});

	it("count the first answer as coming until told otherwise, and show the buttons it will have", async () => {
		const { draftAttendance, pollOptions } = setup();
		const reply = replyOf(await draftAttendance());
		expect(said(reply.embeds?.[0])).toContain(
			"An attendance poll open for 1 day, counting “Coming” as coming",
		);
		expect(said(reply.embeds?.[0])).toContain("Results: None: the totals show on the poll only");
		expect(said(reply.embeds?.[1])).toContain("🙋 Who's coming on Wednesday?");
		expect(said(reply.embeds?.[1])).toContain("• Coming (counts as coming)\n• Not coming");
		const options = await pollOptions(reply);
		const counting = selectOf(options, "Which answers count as coming?");
		expect(counting?.options.map((o) => [o.value, o.selected ?? false])).toEqual([
			["0", true],
			["1", false],
		]);
		expect(labels(options)).toEqual(expect.arrayContaining(["Reminders: off", "Results: off"]));
		expect(labels(reply)).not.toContain("Several answers: off");
	});

	it("save which answers count, how long it's open and where the results go", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance({ answers: "Coming\nMaybe\nNot coming" }));
		const options = await ctx.pollOptions(draft);
		const counting = replyOf(
			await ctx.click(options, "Which answers count as coming?", ["0", "1"]),
		);
		const longer = await ctx.pollOptions(
			await ctx.revise(await ctx.backToDraft(counting), { closing: "8 hours" }),
		);
		expect(said((await ctx.backToDraft(longer)).embeds?.[0])).toContain(
			"counting “Coming” and “Maybe” as coming",
		);
		const form = await resultsOf(ctx, longer);
		expect(form.title).toBe("Results");
		expect(form.fields.map((f) => [f.kind, f.name, f.required])).toEqual([
			["channel", "results-in", false],
			["text", "status-at", false],
			["text", "status-text", false],
			["text", "closed-text", false],
		]);
		const set = replyOf(
			await setResults(ctx, form, { "status-at": "5pm" }, channel({}, OTHER_CHANNEL)),
		);
		expect(labels(set)).toContain("Results: in #events");
		expect(said((await ctx.backToDraft(set)).embeds?.[0])).toContain(
			`Results: In #general: the totals so far at 17:00 (${AMS}) on the day it closes, and when it closes`,
		);
		const reopened = await resultsOf(ctx, set);
		expect(reopened.fields).toEqual([
			expect.objectContaining({ name: "results-in", value: OTHER_CHANNEL }),
			expect.objectContaining({ name: "status-at", value: "5pm" }),
			expect.not.objectContaining({ value: expect.anything() }),
			expect.not.objectContaining({ value: expect.anything() }),
		]);
		const saved = replyOf(await ctx.click(await ctx.backToDraft(set), "Save"));
		expect(said(saved.embeds?.[0])).toContain("Results: In #general: the totals so far at 17:00");
		const [schedule] = ctx.store.all();
		expect(schedule?.post).toEqual({
			kind: "attendance",
			question: "Who's coming on {{day}}?",
			answers: [
				{ label: "Coming", counts: true },
				{ label: "Maybe", counts: true },
				{ label: "Not coming", counts: false },
			],
			durationHours: 8,
		});
		expect(schedule?.results).toEqual({
			channelId: OTHER_CHANNEL,
			channelName: "general",
			statusAt: "17:00",
			statusText: DEFAULT_STATUS_TEXT,
			closedText: DEFAULT_CLOSED_TEXT,
		});
		expect(schedule?.name).toBe("Who's coming on {{day}}?");
	});

	it("keep the creator's own wording, and have no results when the channel is cleared", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance());
		const set = replyOf(
			await setResults(
				ctx,
				await resultsOf(ctx, draft),
				{ "status-text": " {{count}} so far ", "closed-text": "{{count}} came" },
				channel({}, OTHER_CHANNEL),
			),
		);
		expect(said((await ctx.backToDraft(set)).embeds?.[0])).toContain(
			"Results: In #general, when it closes",
		);
		await ctx.click(await ctx.backToDraft(set), "Save");
		expect(ctx.store.all()[0]?.results).toEqual({
			channelId: OTHER_CHANNEL,
			channelName: "general",
			statusText: "{{count}} so far",
			closedText: "{{count}} came",
		});
		const another = replyOf(
			await setResults(
				ctx,
				await resultsOf(ctx, replyOf(await ctx.draftAttendance())),
				{},
				channel({}, OTHER_CHANNEL),
			),
		);
		const off = replyOf(await setResults(ctx, await resultsOf(ctx, another), {}));
		expect(labels(off)).toContain("Results: off");
	});

	it.each<[string, Record<string, string>, ResolvedChannel, string]>([
		[
			"a time it can't read",
			{ "status-at": "teatime" },
			channel(),
			"**Totals so far at**: I couldn't understand it.",
		],
		[
			"a channel the person can't post in",
			{},
			channel({ canPost: false }),
			SCHEDULE_MESSAGES.cantPostResults,
		],
	])("offer a correction for %s when Results is submitted", async (_, fields, ch, problem) => {
		const ctx = setup();
		const form = await resultsOf(ctx, replyOf(await ctx.draftAttendance()));
		const invalid = replyOf(await setResults(ctx, form, fields, ch));
		expect(invalid.private).toBe(true);
		expect(said(invalid.embeds?.[0])).toContain(problem);
		expect(button(invalid, "Save")?.disabled).toBe(true);
		expect(formOf(await ctx.click(invalid, "Fix it")).title).toBe("Results");
	});

	it("say why Pixel itself can't post the results there", async () => {
		const ctx = setup();
		const form = await resultsOf(ctx, replyOf(await ctx.draftAttendance()));
		ctx.poster.check.mockImplementation(
			async (id: string): Promise<ChannelCheck> =>
				id === OTHER_CHANNEL
					? { ok: false, problem: "it can't see the channel" }
					: { ok: true, name: "general" },
		);
		const invalid = replyOf(await setResults(ctx, form, {}, channel({}, OTHER_CHANNEL)));
		expect(said(invalid.embeds?.[0])).toContain(
			"I can't post results there: it can't see the channel.",
		);
	});

	it("checks the submitted results destination again before filling a correction", async () => {
		const ctx = setup();
		const form = await resultsOf(ctx, replyOf(await ctx.draftAttendance()));
		const invalid = replyOf(
			await setResults(
				ctx,
				form,
				{ "status-at": "bad time", "closed-text": "Final total" },
				channel({}, OTHER_CHANNEL),
			),
		);
		const fix = formOf(await ctx.click(invalid, "Fix it"));
		expect(fix.fields).toMatchObject([
			{ value: OTHER_CHANNEL },
			{ value: "bad time" },
			{ name: "status-text" },
			{ value: "Final total" },
		]);
		ctx.poster.visibleChannels.mockResolvedValue(visibleChannels(CHANNEL));
		const denied = replyOf(await ctx.click(invalid, "Fix it"));
		expect(JSON.stringify(denied)).not.toMatch(/Final total|bad time|events/);
	});

	it.each<[string, string, string | RegExp]>([
		["no answers", " \n ", /1 to 5 different answers/],
		["six answers", "a\nb\nc\nd\ne\nf", /1 to 5 different answers/],
		["a long answer", "x".repeat(41), /at most 40 characters/],
	])("explain %s in the draft", async (_, answers, problem) => {
		const { draftAttendance, pollOptions } = setup();
		const reply = replyOf(await draftAttendance({ answers }));
		expect(said(reply.embeds?.[0])).toMatch(problem);
		expect(selectOf(await pollOptions(reply), "Which answers count as coming?")).toBeUndefined();
		expect(button(reply, "Save")?.disabled).toBe(true);
	});

	it("allow a single answer, and don't need the person to be able to make platform polls", async () => {
		const { draftAttendance, click, store } = setup();
		const reply = replyOf(
			await draftAttendance({ answers: "I'm coming" }, channel({ canCreatePolls: false })),
		);
		await click(reply, "Save");
		expect(store.all()[0]?.post).toEqual(
			expect.objectContaining({ answers: [{ label: "I'm coming", counts: true }] }),
		);
	});

	it("let the creator pick each answer's button colour", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance({ answers: "Coming\nMaybe\nNot coming" }));
		const form = formOf(await ctx.click(await ctx.pollOptions(draft), "Colours: all grey"));
		expect(form.title).toBe("Button colours");
		expect(
			form.fields.map((f) => [
				f.kind,
				f.name,
				f.label,
				f.kind === "radio" ? f.options.map((o) => [o.value, o.selected ?? false]) : [],
			]),
		).toEqual(
			["Coming", "Maybe", "Not coming"].map((label, i) => [
				"radio",
				`colour-${i}`,
				label,
				[
					["grey", true],
					["blue", false],
					["green", false],
					["red", false],
				],
			]),
		);
		const set = replyOf(
			await ctx.act(form.submit.action, {
				...(form.submit.args as Record<string, string>),
				"colour-0": "green",
				"colour-1": "blue",
				"colour-2": "red",
			}),
		);
		expect(labels(set)).toContain("Colours: green, blue, red");
		expect(said((await ctx.backToDraft(set)).embeds?.[1])).toContain(
			"• Coming (green, counts as coming)\n• Maybe (blue)\n• Not coming (red)",
		);
		const reopened = formOf(await ctx.click(set, "Colours: green, blue, red"));
		expect(
			reopened.fields.map((f) =>
				f.kind === "radio" ? f.options.find((o) => o.selected)?.value : undefined,
			),
		).toEqual(["green", "blue", "red"]);
		await ctx.click(await ctx.backToDraft(set), "Save");
		expect(ctx.store.all()[0]?.post).toEqual(
			expect.objectContaining({
				answers: [
					{ label: "Coming", counts: true, colour: "green" },
					{ label: "Maybe", counts: false, colour: "blue" },
					{ label: "Not coming", counts: false, colour: "red" },
				],
			}),
		);
		ctx.clock.now = new Date("2026-10-14T17:00:10Z");
		await ctx.tick();
		expect(ctx.attendancePosts[0]?.colours).toEqual(["green", "blue", "red"]);
		expect(ctx.attendance.all()[0]?.answers.map((a) => a.colour)).toEqual(["green", "blue", "red"]);
	});

	it("keep a colour when what's sent isn't one, and leave grey answers without one", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance());
		const form = formOf(await ctx.click(await ctx.pollOptions(draft), "Colours: all grey"));
		const set = replyOf(
			await ctx.act(form.submit.action, {
				...(form.submit.args as Record<string, string>),
				"colour-0": "purple",
				"colour-1": "red",
			}),
		);
		expect(labels(set)).toContain("Colours: grey, red");
		await ctx.click(await ctx.backToDraft(set), "Save");
		expect(ctx.store.all()[0]?.post).toEqual(
			expect.objectContaining({
				answers: [
					{ label: "Coming", counts: true },
					{ label: "Not coming", counts: false, colour: "red" },
				],
			}),
		);
	});

	it("refuse choosing what counts, or results, on anything else", async () => {
		const ctx = setup();
		const poll = replyOf(await ctx.draftPoll());
		const draft = button(poll, "Rename")?.call.args?.draft as string;
		for (const [action, args] of [
			[ACTIONS.counting, { draft, counting: "0" }],
			[ACTIONS.results, { draft }],
			[ACTIONS.colours, { draft }],
			[ACTIONS.coloured, { draft, "colour-0": "red" }],
		] as const) {
			const outcome = await ctx.act(action, args);
			expect(outcome.kind).toBe("refused");
		}
		const attendance = replyOf(await ctx.draftAttendance());
		const id = button(attendance, "Rename")?.call.args?.draft as string;
		expect(await ctx.act(ACTIONS.counting, { draft: id, counting: "7, x" })).toEqual(
			expect.objectContaining({ kind: "refused", problem: true }),
		);
	});

	it("post at their time with Pixel's buttons, and anyone may answer", async () => {
		const ctx = setup();
		const draft = replyOf(await ctx.draftAttendance());
		await ctx.click(draft, "Save");
		ctx.clock.now = new Date("2026-10-14T17:00:10Z");
		await ctx.tick();
		expect(ctx.posted).toEqual([]);
		expect(ctx.attendancePosts).toHaveLength(1);
		const [message] = ctx.attendancePosts;
		expect(message?.answers).toEqual(["Coming", "Not coming"]);
		expect(message?.text).toContain("**Who's coming on Wednesday?**");
		const [poll] = ctx.attendance.all();
		expect(poll?.id).toBe(message?.pollId);
		const vote = await ctx.dispatcher.act({
			actor: actor({ userId: IDS.guest, displayName: "Kim" }),
			action: ATTEND_ACTION,
			args: { poll: poll?.id as string, answer: 0 },
		});
		expect(vote).toEqual({
			kind: "update",
			reply: {
				private: true,
				text: "You're down as **Coming**. Press it again to take that back.",
			},
		});
		expect(ctx.attendance.get(poll?.id as string)?.votes).toEqual([
			{ ref: `discord:${IDS.guest}`, name: "Kim", answer: 0 },
		]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(ctx.attendanceEdits.at(-1)?.text).toContain("**Coming**: 1 · Kim");
	});

	it("keep what counts, the colours and the results on an edit", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			post: {
				kind: "attendance",
				question: "Q?",
				answers: [
					{ label: "a", counts: false },
					{ label: "b", counts: true, colour: "green" },
				],
				durationHours: 24,
			},
			results: {
				channelId: OTHER_CHANNEL,
				channelName: "events",
				statusText: "s",
				closedText: "c",
			},
		});
		const shown = replyOf(await ctx.panel(id));
		expect(shown.embeds?.[0]?.title).toBe("🙋 Pizza");
		expect(said(shown.embeds?.[0])).toContain("Results: In #events, when it closes");
		const draft = replyOf(await ctx.submit(formOf(await ctx.click(shown, "Edit")), {}));
		expect(draft.embeds?.[0]?.title).toBe("Changes to Pizza");
		expect(
			formOf(await ctx.click(draft, "Edit details")).fields.find((f) => f.name === "answers"),
		).toEqual(expect.objectContaining({ value: "a\nb" }));
		const options = await ctx.pollOptions(draft);
		expect(
			selectOf(options, "Which answers count as coming?")?.options.find((o) => o.selected)?.value,
		).toBe("1");
		expect(labels(options)).toContain("Results: in #events");
		expect(labels(options)).toContain("Colours: grey, green");
		await ctx.click(draft, "Save");
		expect(ctx.store.get(id)?.post).toEqual(
			expect.objectContaining({
				answers: [
					{ label: "a", counts: false },
					{ label: "b", counts: true, colour: "green" },
				],
			}),
		);
		expect(ctx.store.get(id)?.results).toEqual({
			channelId: OTHER_CHANNEL,
			channelName: "general",
			statusText: "s",
			closedText: "c",
		});
	});
});

describe("a schedule's panel", () => {
	it("shows the owner what it will post next, with Edit, Pause and Delete", async () => {
		const { panel, store } = setup();
		const { id } = add(store, {
			post: { kind: "message", text: "Pizza on {{date}}" },
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["wed"] },
		});
		const reply = replyOf(await panel(id));
		expect(reply.text).toBe("Pizza on 14 October 2026");
		const summary = said(reply.embeds?.[0]);
		expect(summary).toContain(
			"Posts every Wednesday at **19:00** in #general, next on **Wed 14 Oct**",
		);
		expect(summary).toContain("Made by you.");
		expect(summary).toContain("Repeats: Weekly on Wednesday");
		expect(summary).toContain("Wed 21 Oct 2026, 19:00");
		expect(labels(reply)).toEqual(["Edit", "Pause", "Delete", "← All schedules"]);
		expect(button(reply, "Delete")?.style).toBe("danger");
	});

	it("shares a visible preview read-only and rechecks access when opening a stale list", async () => {
		const { panel, open, click, poster, store } = setup();
		const { id } = add(store, { createdBy: { ref: `discord:${OTHER_MEMBER}`, name: "Sam" } });
		const list = (await open()).reply;
		const reply = replyOf(await click(list, "Choose a schedule…", [id]));
		expect(reply.text).toBe("Pizza night tonight!");
		expect(said(reply.embeds?.[0])).toContain("Made by Sam. Only they can change it.");
		expect(labels(reply)).toEqual(["← All schedules"]);
		poster.visibleChannels.mockResolvedValue(visibleChannels());
		const denied = replyOf(await click(list, "Choose a schedule…", [id]));
		expect(denied.private).toBe(true);
		expect(said(denied.embeds?.[0])).toContain(SCHEDULE_MESSAGES.scheduleGone);
		expect(denied).toEqual(replyOf(await panel("absent")));
		expect(JSON.stringify(denied)).not.toMatch(/Pizza|Sam|general/);
		expect(labels(denied)).toEqual(["← All schedules"]);
	});

	it.each(["reminder", "results"])(
		"hides the entire poll if its %s channel is missing",
		async (destination) => {
			const { panel, store, open, poster } = setup();
			const empty = (await open(OTHER_MEMBER)).reply;
			const linked = { channelId: OTHER_CHANNEL, channelName: "restricted" };
			const { id } = add(store, {
				name: "Secret question",
				post: {
					kind: "attendance",
					question: "Secret question?",
					answers: [{ label: "Private answer", counts: true }],
					durationHours: 24,
				},
				...(destination === "reminder"
					? { reminder: { ...linked, at: "15:00" } }
					: { results: { ...linked, statusText: "Internal", closedText: "Classified" } }),
			});
			expect(JSON.stringify(replyOf(await panel(id, OTHER_MEMBER)))).toContain("Private answer");
			poster.visibleChannels.mockResolvedValue(visibleChannels(CHANNEL));
			expect((await open(OTHER_MEMBER)).reply).toEqual(empty);
			expect(await panel(id, OTHER_MEMBER)).toEqual(await panel("absent", OTHER_MEMBER));
			expect(JSON.stringify(replyOf(await panel(id)))).not.toMatch(
				/Secret|Private answer|restricted|general|Ada/,
			);
		},
	);

	it("fails closed on a lookup error and never reuses a previous answer", async () => {
		const { panel, store, open, poster } = setup();
		const { id } = add(store);
		expect(replyOf(await panel(id, OTHER_MEMBER)).text).toBe("Pizza night tonight!");
		poster.visibleChannels.mockRejectedValue(new Error("secret failure"));
		const list = (await open(OTHER_MEMBER)).reply;
		expect(list.private).toBe(true);
		expect(said(list.embeds?.[0])).toContain(SCHEDULE_MESSAGES.lookupFailed);
		expect(JSON.stringify(list)).not.toMatch(/secret failure|Pizza|general|Ada|scheduled ·/);
		expect(await panel(id, OTHER_MEMBER)).toEqual(await panel("absent", OTHER_MEMBER));
	});

	it("checks the latest schedule after waiting for Discord", async () => {
		const { panel, store, poster } = setup();
		const { id } = add(store);
		poster.visibleChannels.mockImplementationOnce(async () => {
			store.update(id, { channelId: OTHER_CHANNEL });
			return visibleChannels(CHANNEL);
		});
		expect(await panel(id, OTHER_MEMBER)).toEqual(await panel("absent", OTHER_MEMBER));
	});

	it("shows a poll as its question and answers", async () => {
		const { panel, store } = setup();
		const { id } = add(store, {
			post: {
				kind: "poll",
				question: "Q {{date}}?",
				answers: ["a", "b"],
				durationHours: 5,
				multiple: false,
			},
			recurrence: { kind: "monthly", everyMonths: 1 },
		});
		const reply = replyOf(await panel(id));
		expect(reply.text).toBeUndefined();
		expect(said(reply.embeds?.[1])).toContain("🗳 Q 14 October 2026?");
		expect(said(reply.embeds?.[1])).toContain("Open for: 5 hours");
		expect(said(reply.embeds?.[0])).toContain("Monthly on the 14th");
	});

	it("goes back to the list, and says so when a schedule has gone", async () => {
		const { panel, click, store } = setup();
		const { id } = add(store);
		const reply = replyOf(await panel(id));
		expect(replyOf(await click(reply, "← All schedules")).embeds?.[0]?.title).toBe(
			"Scheduled posts",
		);
		store.remove(id);
		expect(said(replyOf(await panel(id)).embeds?.[0])).toContain(SCHEDULE_MESSAGES.scheduleGone);
		expect(said(replyOf(await click(reply, "Pause")).embeds?.[0])).toContain(
			SCHEDULE_MESSAGES.scheduleGone,
		);
	});

	it("opens from the list", async () => {
		const { open, click, store } = setup();
		const { id } = add(store);
		const reply = replyOf(await click((await open()).reply, "Choose a schedule…", [id]));
		expect(reply.embeds?.[0]?.title).toBe("💬 Pizza");
	});
});

describe("pausing, resuming and deleting", () => {
	it("lets only the owner find and confirm deletion without revealing an unavailable post", async () => {
		const { open, store, act, click, poster } = setup();
		const { id } = add(store);
		for (let i = 0; i < PAGE_SIZE; i++) add(store);
		const other = add(store, { createdBy: { ref: `discord:${OTHER_MEMBER}`, name: "Sam" } });
		poster.visibleChannels.mockRejectedValue(new Error("offline"));
		const list = (await open()).reply;
		expect(selectOf(list, "Choose a schedule…")).toBeUndefined();
		const choices = replyOf(await click(list, "Delete an unavailable schedule…"));
		const selects = controlsOf(choices).filter((c) => c.kind === "select");
		expect(selects.map((s) => s.options.length)).toEqual([PAGE_SIZE, 1]);
		expect(selects[0]?.options[0]?.description).toContain("Created");
		expect(JSON.stringify(choices)).not.toContain(other.id);
		const confirm = replyOf(await click(choices, "Choose one to delete…", [id]));
		expect(labels(confirm)).toEqual(["Delete schedule", "Cancel"]);
		expect(button(confirm, "Delete schedule")?.style).toBe("danger");
		for (const action of [ACTIONS.delete, ACTIONS.confirmDelete]) {
			expect(await act(action, { id }, { userId: OTHER_MEMBER })).toEqual(
				await act(ACTIONS.open, { id: "absent" }),
			);
		}
		expect(store.get(id)).toBeDefined();
		const result = replyOf(await click(confirm, "Delete schedule"));
		expect(store.get(id)).toBeUndefined();
		expect(store.get(other.id)).toBeDefined();
		for (const reply of [list, choices, confirm, result]) {
			expect(reply.private).toBe(true);
			expect(JSON.stringify(reply)).not.toMatch(/Pizza|general|Sam|Ada|offline|scheduled ·/);
		}
	});

	it("redacts stale owner controls, including a draft moved away from its original channel", async () => {
		const { store, panel, click, submit, poster } = setup();
		const { id } = add(store);
		const detail = replyOf(await panel(id));
		const editing = formOf(await click(detail, "Edit"));
		const draft = replyOf(await submit(editing, {}, { channel: channel({}, OTHER_CHANNEL) }));
		const confirm = replyOf(await click(detail, "Delete"));
		poster.visibleChannels.mockResolvedValue(visibleChannels(OTHER_CHANNEL));
		const denied = replyOf(await panel(id));
		expect(labels(denied)).toEqual(["Delete", "← All schedules"]);
		for (const label of ["Edit", "Pause"])
			expect(replyOf(await click(detail, label))).toEqual(denied);
		for (const label of ["Edit details", "Save", "Cancel"])
			expect(replyOf(await click(draft, label))).toEqual(denied);
		expect(store.get(id)).toMatchObject({ paused: false, channelId: CHANNEL });
		expect(replyOf(await click(confirm, "Cancel"))).toEqual(denied);
		const result = replyOf(await click(confirm, "Delete schedule"));
		expect(JSON.stringify(result)).not.toContain("Pizza");
		expect(store.get(id)).toBeUndefined();
	});

	it("pauses and resumes in place, and a paused one doesn't post", async () => {
		const { panel, click, store, clock, tick, posted, info } = setup();
		const { id } = add(store, { recurrence: { kind: "weekly", everyWeeks: 1, days: ["wed"] } });
		const paused = replyOf(await click(replyOf(await panel(id)), "Pause"));
		expect(said(paused.embeds?.[0])).toContain("⏸ **Paused.** It won't post until you resume it.");
		expect(labels(paused)).toEqual(["Edit", "Resume", "Delete", "← All schedules"]);
		expect(paused.embeds?.[0]?.accent).toBe("neutral");
		expect(store.get(id)?.paused).toBe(true);
		expect(info).toHaveBeenCalledWith({ event: "schedule.paused", id }, "paused a schedule");
		clock.now = new Date("2026-10-14T17:00:30Z");
		await tick();
		expect(posted).toEqual([]);
		// Resumed from now on: the post missed while paused doesn't go out late.
		const resumed = replyOf(await click(paused, "Resume"));
		expect(said(resumed.embeds?.[0])).toContain("▶️ **Resumed.**");
		expect(said(resumed.embeds?.[0])).toContain(
			"Posts every Wednesday at **19:00** in #general, next on **Wed 21 Oct**",
		);
		expect(store.get(id)).toMatchObject({ paused: false, lastRunAt: clock.now.toISOString() });
		await tick();
		expect(posted).toEqual([]);
	});

	it("won't resume a one-off whose time passed while it was paused", async () => {
		const { panel, act, store, clock } = setup();
		const { id } = add(store, { paused: true });
		clock.now = new Date("2026-10-15T08:00:00Z");
		const reply = replyOf(await panel(id));
		expect(said(reply.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantResume);
		expect(labels(reply)).toEqual(["Delete", "← All schedules"]);
		expect(await act(ACTIONS.resume, { id })).toEqual({
			kind: "refused",
			reply: { text: SCHEDULE_MESSAGES.cantResume, private: true },
			problem: true,
		});
	});

	it("says when a one-off has finished", async () => {
		const { panel, store } = setup();
		const { id } = add(store, { lastRunAt: "2026-10-14T17:00:00.000Z" });
		const reply = replyOf(await panel(id));
		expect(said(reply.embeds?.[0])).toContain("It has nothing left to post.");
		expect(labels(reply)).toEqual(["Delete", "← All schedules"]);
	});

	it("asks before deleting, and goes back to the list after", async () => {
		const { panel, click, store, info } = setup();
		const { id } = add(store);
		const confirm = replyOf(await click(replyOf(await panel(id)), "Delete"));
		expect(confirm.embeds?.[0]?.title).toBe("Delete Pizza?");
		expect(labels(confirm)).toEqual(["Delete schedule", "Cancel"]);
		expect(button(confirm, "Delete schedule")?.style).toBe("danger");
		expect(store.get(id)).toBeDefined();
		expect(replyOf(await click(confirm, "Cancel")).embeds?.[0]?.title).toBe("💬 Pizza");
		const gone = replyOf(await click(confirm, "Delete schedule"));
		expect(said(gone.embeds?.[0])).toContain("🗑 Deleted **Pizza**.");
		expect(store.all()).toEqual([]);
		expect(info).toHaveBeenCalledWith({ event: "schedule.deleted", id }, "deleted a schedule");
	});

	it.each([ACTIONS.pause, ACTIONS.resume, ACTIONS.delete, ACTIONS.confirmDelete, ACTIONS.edit])(
		"lets only the owner %s, logging the refusal",
		async (action) => {
			const { act, store, info } = setup();
			const { id } = add(store, { createdBy: { ref: `discord:${OTHER_MEMBER}`, name: "Sam" } });
			expect(await act(action, { id })).toEqual({
				kind: "refused",
				reply: { text: SCHEDULE_MESSAGES.notYours, private: true },
				problem: true,
			});
			expect(store.get(id)).toMatchObject({ paused: false });
			expect(info).toHaveBeenCalledWith(
				expect.objectContaining({
					event: "schedule.edit_refused",
					id,
					user: `discord:${IDS.member}`,
				}),
				expect.any(String),
			);
		},
	);
});

describe("editing", () => {
	async function editDraft(ctx: ReturnType<typeof setup>, id: string) {
		return replyOf(
			await ctx.submit(formOf(await ctx.click(replyOf(await ctx.panel(id)), "Edit")), {}),
		);
	}

	it("opens the draft filled in with what's saved", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["wed", "sat"] },
		});
		const draft = await editDraft(ctx, id);
		expect(draft.embeds?.[0]?.title).toBe("Changes to Pizza");
		expect(said(draft.embeds?.[0])).toContain("every other week on Wednesday and Saturday");
		expect(formOf(await ctx.click(draft, "Edit details")).fields).toMatchObject([
			{ name: "channel", value: CHANNEL },
			{ name: "text", value: "Pizza night tonight!" },
			{ name: "when", value: "Every other Wednesday and Saturday at 19:00" },
		]);
	});

	it("saves new text without retiming, so nothing goes out early or late", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["wed"] },
			lastRunAt: "2026-10-07T17:00:00.000Z",
		});
		const opened = await editDraft(ctx, id);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(opened, "Edit details")), { text: "New text" }),
		);
		// Custom name "Pizza" is kept; an auto-name would refresh from the new text (#242).
		expect(draft.embeds?.[0]?.title).toBe("Changes to Pizza");
		expect(said(draft.embeds?.[0])).toContain("Nothing is saved until you press **Save**.");
		expect(said(draft.embeds?.[0])).toContain("next on **Wed 14 Oct**");
		expect(ctx.store.get(id)?.post).toMatchObject({ text: "Pizza night tonight!" });
		const saved = replyOf(await ctx.click(draft, "Save"));
		expect(said(saved.embeds?.[0])).toContain("✅ **Saved.**");
		expect(ctx.store.get(id)).toMatchObject({
			post: { text: "New text" },
			start: "2026-10-14T19:00",
			lastRunAt: "2026-10-07T17:00:00.000Z",
		});
		expect(ctx.info).toHaveBeenCalledWith(
			expect.objectContaining({ event: "schedule.edited", id }),
			"edited a schedule",
		);
	});

	it("posts on the upcoming Friday after moving an unrun Saturday schedule (#301)", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["sat"] },
		});
		const draft = await ctx.revise(await editDraft(ctx, id), { when: "every Fri 08:00" });
		expect(said(draft.embeds?.[0])).toContain("next on **Fri 16 Oct**");
		const saved = replyOf(await ctx.click(draft, "Save"));
		expect(said(saved.embeds?.[0])).toContain("next on **Fri 16 Oct**");
		ctx.clock.now = new Date("2026-10-16T06:00:10Z");
		await ctx.tick();
		ctx.clock.now = new Date("2026-10-17T06:00:10Z");
		await ctx.tick();
		expect(ctx.posted).toHaveLength(1);
		expect(ctx.store.get(id)?.lastRunAt).toBe("2026-10-16T06:00:00.000Z");
	});

	it("preserves a saved schedule whose days were originally selected out of order", async () => {
		const ctx = setup();
		const original = add(ctx.store, {
			start: "2026-10-10T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["sat", "wed"] },
			lastRunAt: "2026-10-10T06:00:00.000Z",
		});
		const form = formOf(await ctx.click(replyOf(await ctx.panel(original.id)), "Edit"));
		const draft = replyOf(await ctx.submit(form, { text: "Revised" }));
		await ctx.click(draft, "Save");
		expect(ctx.store.get(original.id)).toMatchObject({
			start: original.start,
			recurrence: original.recurrence,
			lastRunAt: original.lastRunAt,
		});
	});

	it("keeps a migrated weekly start when timing is left alone", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["sat"] },
			lastRunAt: "2026-10-17T06:00:00.000Z",
		});
		const draft = await editDraft(ctx, id);
		await ctx.click(draft, "Save");
		expect(ctx.store.get(id)).toMatchObject({
			start: "2026-10-17T08:00",
			recurrence: { kind: "weekly", everyWeeks: 2, days: ["sat"] },
			lastRunAt: "2026-10-17T06:00:00.000Z",
		});
	});

	it("refreshes an auto-name when the text changes, and keeps edit preview matching the saved view (#242)", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			name: "On {{date}}",
			post: { kind: "message", text: "On {{date}}" },
		});
		const opened = await editDraft(ctx, id);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(opened, "Edit details")), { text: "Hello {{date}}" }),
		);
		expect(draft.text).toBe("Hello 14 October 2026");
		expect(draft.embeds?.[0]?.title).toBe("Changes to Hello 14 October 2026");
		const saved = replyOf(await ctx.click(draft, "Save"));
		expect(saved.text).toBe("Hello 14 October 2026");
		expect(saved.embeds?.[0]?.title).toBe("💬 Hello 14 October 2026");
		expect(ctx.store.get(id)).toMatchObject({
			name: "Hello {{date}}",
			post: { text: "Hello {{date}}" },
		});
	});

	it("still treats a pre-strip auto-name with mention markup as auto (#242)", async () => {
		const ctx = setup();
		const picked = "100000000000000077";
		const text = `Pizza <@${picked}>`;
		// Name as cleanName made it before mention stripping landed.
		const { id } = add(ctx.store, { name: text, post: { kind: "message", text } });
		const opened = await editDraft(ctx, id);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(opened, "Edit details")), { text: "Tacos tonight" }),
		);
		await ctx.click(draft, "Save");
		expect(ctx.store.get(id)).toMatchObject({
			name: "Tacos tonight",
			post: { text: "Tacos tonight" },
		});
	});

	it("retimes from now when the time changes, and can move it to another channel", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, { name: "Kept" });
		let draft = await editDraft(ctx, id);
		draft = await ctx.revise(draft, { when: "fri 20:00" });
		draft = await ctx.setChannel(draft, channel({}, OTHER_CHANNEL));
		await ctx.click(draft, "Save");
		expect(ctx.store.get(id)).toMatchObject({
			name: "Kept",
			start: "2026-10-16T20:00",
			channelId: OTHER_CHANNEL,
			lastRunAt: NOW.toISOString(),
		});
	});

	it("rechecks posting rights at Save even when the owner edits only content", async () => {
		const ctx = setup();
		const original = add(ctx.store);
		const draft = await ctx.revise(await editDraft(ctx, original.id), { text: "Revised" });
		expect(button(draft, "Save")?.disabled).toBeUndefined();
		ctx.poster.visibleChannels.mockResolvedValue(
			new Map([[CHANNEL, channel({ canPost: false }).caller]]),
		);
		const refused = replyOf(await ctx.click(draft, "Save"));
		expect(said(refused.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantPost);
		expect(button(refused, "Save")?.disabled).toBe(true);
		expect(ctx.store.get(original.id)).toEqual(original);
	});

	it("checks mentions and poll creation in a prefilled channel", async () => {
		const ctx = setup();
		ctx.poster.visibleChannels.mockResolvedValue(
			new Map([[CHANNEL, channel({ canCreatePolls: false, canMentionEveryone: false }).caller]]),
		);
		const message = add(ctx.store);
		const draft = await ctx.revise(await editDraft(ctx, message.id), { text: "@here Revised" });
		expect(said(draft.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantMentionEveryone);
		expect(button(draft, "Save")?.disabled).toBe(true);
		const poll = add(ctx.store, {
			post: {
				kind: "poll",
				question: "Ready?",
				answers: ["Yes", "No"],
				durationHours: 24,
				multiple: false,
			},
		});
		const edit = await editDraft(ctx, poll.id);
		expect(said(edit.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantPoll);
		expect(button(edit, "Save")?.disabled).toBe(true);
	});

	it.each(["reminder", "results"])(
		"requires current posting rights in an unchanged %s channel",
		async (kind) => {
			const ctx = setup();
			const linked = { channelId: OTHER_CHANNEL, channelName: "events" };
			const { id } = add(ctx.store, {
				post: {
					kind: "attendance",
					question: "Ready?",
					answers: [{ label: "Yes", counts: true }],
					durationHours: 24,
				},
				...(kind === "reminder"
					? { reminder: { ...linked, at: "12:00" } }
					: { results: { ...linked, statusText: "So far", closedText: "Final" } }),
			});
			const visible = visibleChannels(CHANNEL, OTHER_CHANNEL);
			visible.set(OTHER_CHANNEL, channel({ canPost: false }).caller);
			ctx.poster.visibleChannels.mockResolvedValue(visible);
			const edit = await editDraft(ctx, id);
			expect(said(edit.embeds?.[0])).toContain(
				kind === "reminder" ? SCHEDULE_MESSAGES.cantRemind : SCHEDULE_MESSAGES.cantPostResults,
			);
			expect(button(edit, "Save")?.disabled).toBe(true);
			expect(formOf(await ctx.click(edit, "Fix it")).title).toBe(
				kind === "reminder" ? "Reminders" : "Results",
			);
		},
	);

	it("checks the channel again, for what the person may do there now", async () => {
		const ctx = setup();
		const { id } = add(ctx.store);
		const draft = await ctx.setChannel(await editDraft(ctx, id), channel({ canPost: false }));
		expect(said(draft.embeds?.[0])).toContain(SCHEDULE_MESSAGES.cantPost);
		expect(button(draft, "Save")?.disabled).toBe(true);
	});

	it("won't turn a repeat into a one-off whose time has passed", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			start: "2026-10-05T19:00",
			recurrence: { kind: "weekly", everyWeeks: 1, days: ["mon"] },
		});
		const draft = await ctx.revise(await editDraft(ctx, id), { when: "5 oct 2026 19:00" });
		expect(said(draft.embeds?.[0])).toMatch(/already passed|nothing to post/);
		expect(button(draft, "Save")?.disabled).toBe(true);
	});

	it("edits a poll's question, answers and duration", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, {
			post: {
				kind: "poll",
				question: "Q?",
				answers: ["a", "b"],
				durationHours: 24,
				multiple: true,
			},
		});
		const opened = await editDraft(ctx, id);
		expect(formOf(await ctx.click(opened, "Edit details")).fields).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: "question", value: "Q?" }),
				expect.objectContaining({ name: "answers", value: "a\nb" }),
			]),
		);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(opened, "Edit details")), {
				question: "New?",
				closing: "1 week",
				answers: "x\ny\nz",
			}),
		);
		const options = await ctx.pollOptions(draft);
		expect(labels(options)).toContain("Several answers: on");
		await ctx.click(await ctx.backToDraft(options), "Save");
		expect(ctx.store.get(id)?.post).toEqual({
			kind: "poll",
			question: "New?",
			answers: ["x", "y", "z"],
			durationHours: 168,
			multiple: true,
		});
	});

	it("cancels back to the schedule, unchanged", async () => {
		const ctx = setup();
		const { id } = add(ctx.store);
		const opened = await editDraft(ctx, id);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(opened, "Edit details")), { text: "Changed" }),
		);
		const back = replyOf(await ctx.click(draft, "Cancel"));
		expect(said(back.embeds?.[0])).toContain("Nothing was changed.");
		expect(ctx.store.get(id)?.post).toMatchObject({ text: "Pizza night tonight!" });
	});

	it("explains when the schedule was deleted while it was being edited", async () => {
		const ctx = setup();
		const { id } = add(ctx.store);
		const opened = await editDraft(ctx, id);
		ctx.store.remove(id);
		const draft = replyOf(
			await ctx.submit(formOf(await ctx.click(opened, "Edit details")), { text: "x" }),
		);
		expect(said(draft.embeds?.[0])).toContain(SCHEDULE_MESSAGES.scheduleGone);
		expect(said(replyOf(await ctx.click(draft, "Cancel")).embeds?.[0])).toContain(
			"Nothing was saved.",
		);
	});

	it("isn't offered, and refuses, once a schedule has nothing left to post", async () => {
		const ctx = setup();
		const { id } = add(ctx.store, { lastRunAt: "2026-10-14T17:00:00.000Z" });
		expect(await ctx.act(ACTIONS.edit, { id })).toEqual({
			kind: "refused",
			reply: { text: SCHEDULE_MESSAGES.nothingLeft, private: true },
			problem: true,
		});
	});
});

describe("drafts", () => {
	it("belong to the person who started them", async () => {
		const { draftMessage, act } = setup();
		const reply = replyOf(await draftMessage());
		const save = button(reply, "Save");
		const theirs = replyOf(
			await act(ACTIONS.save, save?.call.args as Record<string, string>, { userId: OTHER_MEMBER }),
		);
		expect(said(theirs.embeds?.[0])).toContain(SCHEDULE_MESSAGES.draftGone);
	});

	it("expire after half an hour untouched", async () => {
		const { draftMessage, click, clock, store } = setup();
		const reply = replyOf(await draftMessage());
		clock.now = new Date(NOW.getTime() + 31 * 60_000);
		expect(said(replyOf(await click(reply, "Save")).embeds?.[0])).toContain(
			SCHEDULE_MESSAGES.draftGone,
		);
		expect(store.all()).toEqual([]);
	});

	it("drop the least recently touched one at the cap, not one still being worked on", async () => {
		const { newForm, draftMessage, act } = setup();
		const kept = button(replyOf(await draftMessage()), "Rename")?.call.args as Record<
			string,
			string
		>;
		const idle = (await newForm("New message")).submit.args as Record<string, string>;
		for (let i = 0; i < 98; i++) await newForm("New message");
		// The first draft is touched, so the idle one is now the least recent.
		await act(ACTIONS.renamed, { ...kept, name: "Kept" });
		await newForm("New message");
		expect((await act(ACTIONS.details, kept)).kind).toBe("form");
		expect(said(replyOf(await act(ACTIONS.details, idle)).embeds?.[0])).toContain(
			SCHEDULE_MESSAGES.draftGone,
		);
	});

	it("are saved once, even when Save is clicked twice while Pixel checks the channel", async () => {
		const { draftMessage, click, poster, store } = setup();
		const reply = replyOf(await draftMessage());
		let release: (check: ChannelCheck) => void = () => {};
		poster.check.mockImplementationOnce(
			() => new Promise<ChannelCheck>((resolve) => (release = resolve)),
		);
		const first = click(reply, "Save");
		const second = await click(reply, "Save");
		release({ ok: true, name: "general" });
		expect(said(replyOf(await first).embeds?.[0])).toContain("✅ **Saved.**");
		expect(second).toEqual({
			kind: "refused",
			reply: { text: SCHEDULE_MESSAGES.saving, private: true },
			problem: true,
		});
		expect(store.all()).toHaveLength(1);
	});

	it("are kept to a hundred, dropping the oldest", async () => {
		const { newForm, act } = setup();
		const first = (await newForm("New message")).submit.args as Record<string, string>;
		for (let i = 0; i < 100; i++) await newForm("New message");
		const outcome = replyOf(await act(ACTIONS.details, first));
		expect(said(outcome.embeds?.[0])).toContain(SCHEDULE_MESSAGES.draftGone);
	});
});

describe("the background runner", () => {
	beforeEach(() => vi.useFakeTimers({ now: new Date("2026-10-14T17:00:10Z") }));
	afterEach(() => vi.useRealTimers());

	it("checks straight away and every 30 seconds, and stops when told", async () => {
		const store = new ScheduleStore({ logger: silentLogger });
		const posts = new ChannelPosts();
		const post = vi.fn(async () => ({ url: "https://discord.com/channels/1/2/3", messageId: "3" }));
		posts.use({
			visibleChannels: vi.fn(),
			check: async () => ({ ok: true, name: "g" }),
			post,
			postAttendance: post,
			editAttendance: async () => {},
			postDoorbell: post,
			editDoorbell: async () => {},
		});
		add(store, { start: "2026-10-14T19:01" });
		const feature = createSchedulesFeature({
			store,
			posts,
			timezone: AMS,
			stillAllowed: async () => true,
			interpolator: createInterpolator({ timezone: AMS, now: () => NOW }),
			logger: silentLogger,
			reporter: nullErrorReporter,
		});
		const stop = feature.start?.();
		await vi.advanceTimersByTimeAsync(0);
		expect(post).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(TICK_MS * 2);
		expect(post).toHaveBeenCalledTimes(1);
		stop?.();
		expect(vi.getTimerCount()).toBe(0);
	});
});
