import { createHash } from "node:crypto";
import { actorLogFields, actorRef, type Principal } from "../../core/access.ts";
import type { CommandOption, PlainCommand } from "../../core/command.ts";
import { UserFacingError } from "../../core/errors.ts";
import type { Feature } from "../../core/feature.ts";
import { escapeMarkdown } from "../../core/format.ts";
import type { Logger } from "../../core/logger.ts";
import type { ErrorReporter } from "../../core/ports/error-reporter.ts";
import type { Embed, Reply } from "../../core/reply.ts";
import type {
	ActionContext,
	ActionDefinition,
	ActionResult,
	ChoiceOption,
	Control,
	ControlRow,
	Form,
} from "../../core/ui.ts";
import { UI_LIMITS } from "../../core/ui.ts";
import type { ImHungryStore, Place } from "../../services/im-hungry.ts";
import { findSimilar, findSoftMatch } from "./similar.ts";

const ACCESS = { restriction: "im-hungry", minTier: "guest" } as const;

/** Places on one page of a select (Discord shows at most 25). */
export const PAGE_SIZE = UI_LIMITS.options;

/**
 * Discord select values are at most 100 characters. Place names are capped to
 * that so every entry can appear in a vote/remove menu (the value is the
 * normalized id).
 */
const MAX_PLACE_NAME = 100;
const MAX_NOTE = 100;
const MAX_LINK = 200;

const ACTIONS = {
	home: "im-hungry.home",
	addForm: "im-hungry.add-form",
	add: "im-hungry.add",
	suggest: "im-hungry.suggest",
	suggestNew: "im-hungry.suggest-new",
	/** Add the typed name even when something similar is already on the list. */
	addNew: "im-hungry.add-new",
	vote: "im-hungry.vote",
	votePick: "im-hungry.vote-pick",
	clearMinePick: "im-hungry.clear-mine-pick",
	clearMine: "im-hungry.clear-mine",
	clearMineConfirm: "im-hungry.clear-mine-confirm",
	removeAdminPick: "im-hungry.remove-admin-pick",
	removeAdmin: "im-hungry.remove-admin",
	adminTools: "im-hungry.admin-tools",
	emptyConfirm: "im-hungry.empty-confirm",
	empty: "im-hungry.empty",
} as const;

const CLEAR_KEY_LEN = 16;
const PICK_KEY = /^[A-Za-z0-9_-]{16}$/;

export type ImHungryDeps = {
	store: ImHungryStore;
	logger: Logger;
	reporter?: Pick<ErrorReporter, "count">;
	now?: () => Date;
};

const button = (
	label: string,
	action: string,
	args: Record<string, string | number> = {},
	style: "primary" | "secondary" | "success" | "danger" = "secondary",
	disabled = false,
): Control => ({
	kind: "button",
	label,
	style,
	call: { action, args },
	...(disabled ? { disabled: true } : {}),
});

// Truncating the ranked list hid notes and links. Keep each place together
// and reserve room for the notice and titles in the 6,000-character reply.
function placePages(places: readonly Place[], viewerRef: string): string[] {
	if (!places.length) return ["No places yet. Add somewhere good to eat near the space."];
	const pages: string[] = [];
	let page = "";
	for (const place of places) {
		const votes = place.voters.length;
		const you = place.voters.some((v) => v.ref === viewerRef) ? " · you voted" : "";
		const head = `• **${escapeMarkdown(place.name)}** · ${votes} vote${votes === 1 ? "" : "s"}${you}`;
		const lines = [head];
		if (place.note) lines.push(`  ${escapeMarkdown(place.note)}`);
		if (place.link) lines.push(`  ${escapeMarkdown(place.link)}`);
		const entry = lines.join("\n");
		if (page.length + 1 + entry.length > 4000) {
			pages.push(page);
			page = "";
		}
		page += (page ? "\n" : "") + entry;
	}
	pages.push(page);
	return pages;
}

function placeOption(place: Place, description?: string): ChoiceOption {
	return {
		label: place.name.slice(0, 100),
		value: place.id,
		...(description ? { description: description.slice(0, 100) } : {}),
	};
}

/** Options Discord can put in a select: value ≤ {@link MAX_PLACE_NAME}. */
function selectable(places: readonly Place[]): Place[] {
	return places.filter((place) => place.id.length <= MAX_PLACE_NAME);
}

function clearKey(id: string): string {
	const digest = createHash("sha256").update(`place\n${id}`, "utf8").digest("base64url");
	return digest.slice(0, CLEAR_KEY_LEN);
}

function parsePickKeys(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	const out: string[] = [];
	for (const part of trimmed.split(", ")) {
		if (PICK_KEY.test(part)) out.push(part);
	}
	return out;
}

function pageSlice<T>(
	items: readonly T[],
	page: number,
): { shown: T[]; current: number; pages: number } {
	const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
	const current = Math.min(Math.max(0, page), pages - 1);
	return {
		shown: items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE),
		current,
		pages,
	};
}

function pagingRow(
	action: string,
	current: number,
	pages: number,
	extra: Record<string, string> = {},
): ControlRow {
	return [
		button("‹ Previous", action, { ...extra, page: current - 1 }, "secondary", current === 0),
		button("Next ›", action, { ...extra, page: current + 1 }, "secondary", current >= pages - 1),
	];
}

/** Accept http(s) links only; empty becomes undefined. */
export function parseOptionalLink(raw: string): string | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed.length > MAX_LINK) {
		throw new UserFacingError(`Links can be at most ${MAX_LINK} characters.`);
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new UserFacingError(
			"That link isn't a valid URL. Use something like https://maps.example/place",
		);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new UserFacingError("Links must start with http:// or https://.");
	}
	return trimmed;
}

const addForm: Form = {
	title: "Add a place",
	submit: { action: ACTIONS.add },
	fields: [
		{
			kind: "text",
			name: "name",
			label: "Place name",
			description: "A restaurant, cafe, takeaway… near the space",
			style: "short",
			maxLength: MAX_PLACE_NAME,
			placeholder: "e.g. Wok to Walk, Bagels & Beans",
			required: true,
		},
		{
			kind: "text",
			name: "note",
			label: "Note (optional)",
			description: "Cuisine, tip, walking time — at most 100 characters",
			style: "short",
			maxLength: MAX_NOTE,
			placeholder: "e.g. Thai · 5 min walk",
			required: false,
		},
		{
			kind: "text",
			name: "link",
			label: "Link (optional)",
			description: "Maps, menu or website (http or https)",
			style: "short",
			maxLength: MAX_LINK,
			placeholder: "https://…",
			required: false,
		},
	],
};

const guestForm: Form = {
	...addForm,
	submit: { action: ACTIONS.suggest },
	fields: addForm.fields.filter((field) => field.name !== "link"),
};

const nameArg: CommandOption = {
	name: "name",
	description: "Place name or id",
	type: "string",
	required: true,
};

const noteArg: CommandOption = {
	name: "note",
	description: "Optional note",
	type: "string",
};

const linkArg: CommandOption = {
	name: "link",
	description: "Optional link",
	type: "string",
};

const placesArg: CommandOption = {
	name: "places",
	description: "Places to clear",
	type: "string",
	required: true,
};

const pageArg: CommandOption = {
	name: "page",
	description: "Which page",
	type: "integer",
};

const snapshotArg: CommandOption = {
	name: "snapshot",
	description: "List snapshot this confirmation was shown for",
	type: "string",
	required: true,
};

export function createImHungryFeature(deps: ImHungryDeps): Feature {
	const now = deps.now ?? (() => new Date());
	const isAdmin = (principal: Principal) => principal.tier === "admin";

	const usable = () => {
		if (deps.store.problem) {
			throw new UserFacingError(
				"The places list is unavailable right now. Ask an admin to look at it.",
			);
		}
	};

	function createPanel(notice: string[], principal: Principal, page = 0): Reply {
		const places = deps.store.ranked();
		const admin = isAdmin(principal);
		const ref = actorRef(principal);
		const votable = selectable(places.filter((place) => !place.voters.some((v) => v.ref === ref)));

		const rankedPages = placePages(places, ref);
		const current = Math.min(Math.max(0, page), rankedPages.length - 1);
		const embeds: Embed[] = [
			{
				title: "I'm hungry",
				description:
					notice.length > 0
						? notice.join("\n")
						: "Good places to eat near the hackerspace. Add one, vote for favourites, and the list rises by votes. This is distinct from `/food`, which is snacks stocked in the space.",
				accent: "brand",
			},
			{
				title:
					rankedPages.length === 1
						? "Places"
						: `Places · Page ${current + 1} of ${rankedPages.length}`,
				description: rankedPages[current] ?? "",
				accent: "neutral",
			},
		];

		const controls: ControlRow[] = [];
		if (votable.length > 0) {
			const { shown, pages } = pageSlice(votable, 0);
			controls.push([
				{
					kind: "select",
					placeholder: "Vote for a place…",
					call: { action: ACTIONS.vote },
					arg: "name",
					options: shown.map((place) =>
						placeOption(
							place,
							`${place.voters.length} vote${place.voters.length === 1 ? "" : "s"}`,
						),
					),
				},
			]);
			if (pages > 1) {
				controls.push([button("More places to vote…", ACTIONS.votePick, { page: 1 })]);
			}
		}

		controls.push([
			button("Add a place", ACTIONS.addForm, {}, "success"),
			button("Remove my vote…", ACTIONS.clearMinePick),
		]);

		if (admin) {
			controls.push([button("Admin tools…", ACTIONS.adminTools)]);
		}

		const navigation =
			rankedPages.length > 1 ? pagingRow(ACTIONS.home, current, rankedPages.length) : [];
		controls.push([...navigation, button("Refresh", ACTIONS.home, { page: current })]);

		return {
			embeds,
			private: true,
			controls,
		};
	}

	async function onPanel(
		principal: Principal,
		work: () => Promise<string[]> | string[],
	): Promise<Reply> {
		try {
			const notice = await work();
			return createPanel(notice, principal);
		} catch (error) {
			if (error instanceof UserFacingError) {
				return createPanel([`⚠️ ${error.message}`], principal);
			}
			throw error;
		}
	}

	// Place names are private form input. Log only the event and actor for list changes.
	function votePlace(principal: Principal, placeId: string, logger: Logger): string {
		usable();
		const place = deps.store.find(placeId);
		if (!place) {
			throw new UserFacingError("That place is no longer on the list.");
		}
		const by = { ref: actorRef(principal), name: principal.displayName };
		const already = place.voters.some((v) => v.ref === by.ref);
		if (already) {
			return `You've already voted for **${escapeMarkdown(place.name)}**.`;
		}
		deps.store.vote(place.name, by);
		logger.info(
			{
				event: "im_hungry.voted",
				...actorLogFields(principal),
			},
			"voted for a place",
		);
		return `✅ Voted for **${escapeMarkdown(place.name)}**.`;
	}

	async function addPlace(
		principal: Principal,
		placeName: string,
		noteRaw: string,
		linkRaw: string,
		logger: Logger,
		forceNew: boolean,
	): Promise<ActionResult> {
		usable();
		const trimmed = placeName.trim();
		// Keep URLs out of guest names and notes as well as the dedicated field.
		if (
			principal.tier === "guest" &&
			(linkRaw.trim() ||
				[trimmed, noteRaw].some((value) =>
					/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|[\p{L}\d-]+\.[\p{L}]{2,}\b)/iu.test(
						value.normalize("NFKC"),
					),
				))
		) {
			return {
				reply: createPanel(
					["Only friends and members can add links. Leave the URL out and try again."],
					principal,
				),
			};
		}
		if (!trimmed) {
			return { reply: createPanel(["⚠️ Please provide a place name."], principal) };
		}
		if (trimmed.length > MAX_PLACE_NAME) {
			return {
				reply: createPanel(
					[`⚠️ Place names can be at most ${MAX_PLACE_NAME} characters.`],
					principal,
				),
			};
		}

		let note: string | undefined;
		const noteTrimmed = noteRaw.trim();
		if (noteTrimmed) {
			if (noteTrimmed.length > MAX_NOTE) {
				return {
					reply: createPanel([`⚠️ Notes can be at most ${MAX_NOTE} characters.`], principal),
				};
			}
			note = noteTrimmed;
		}

		let link: string | undefined;
		try {
			link = parseOptionalLink(linkRaw);
		} catch (error) {
			if (error instanceof UserFacingError) {
				return { reply: createPanel([`⚠️ ${error.message}`], principal) };
			}
			throw error;
		}

		const by = { ref: actorRef(principal), name: principal.displayName };
		const places = deps.store.places();
		const exact = deps.store.find(trimmed);
		const target = exact ?? (forceNew ? undefined : findSoftMatch(trimmed, places));

		if (target) {
			const already = target.voters.some((v) => v.ref === by.ref);
			if (already) {
				return {
					reply: createPanel(
						[`You've already voted for **${escapeMarkdown(target.name)}**.`],
						principal,
					),
				};
			}
			deps.store.vote(target.name, by);
			logger.info(
				{
					event: "im_hungry.voted",
					...actorLogFields(principal),
				},
				"voted for an existing place while adding",
			);
			return {
				reply: createPanel(
					[`✅ Voted for **${escapeMarkdown(target.name)}** (already on the list).`],
					principal,
				),
			};
		}

		if (!forceNew) {
			const similar = findSimilar(trimmed, places);
			if (similar.length > 0) {
				return { reply: similarPanel(principal, trimmed, note ?? "", link ?? "", similar) };
			}
		}

		const place = deps.store.add(trimmed, by, now(), { note, link });
		deps.reporter?.count?.("pixel.community", { event: "place-added", tier: principal.tier });
		logger.info(
			{
				event: "im_hungry.place_added",
				...actorLogFields(principal),
			},
			"added a place to eat",
		);
		return {
			reply: createPanel(
				[`✅ Added **${escapeMarkdown(place.name)}** and recorded your vote.`],
				principal,
			),
		};
	}

	function similarPanel(
		principal: Principal,
		typed: string,
		note: string,
		link: string,
		similar: readonly Place[],
	): Reply {
		const ref = actorRef(principal);
		const votable = selectable(similar.filter((place) => !place.voters.some((v) => v.ref === ref)));
		const mine = selectable(similar.filter((place) => place.voters.some((v) => v.ref === ref)));

		const controls: ControlRow[] = [];
		if (votable.length > 0) {
			controls.push([
				{
					kind: "select",
					placeholder: "Vote for a similar place…",
					call: { action: ACTIONS.vote },
					arg: "name",
					options: votable
						.slice(0, PAGE_SIZE)
						.map((place) =>
							placeOption(
								place,
								`${place.voters.length} vote${place.voters.length === 1 ? "" : "s"}`,
							),
						),
				},
			]);
		}
		const clearableMine = mine.slice(0, PAGE_SIZE);
		if (clearableMine.length > 0) {
			controls.push([
				{
					kind: "select",
					placeholder: "Remove your vote from a similar place…",
					call: { action: ACTIONS.clearMine },
					arg: "places",
					options: clearableMine.map((place) => ({
						label: place.name.slice(0, 100),
						value: clearKey(place.id),
						description: `${place.voters.length} vote${place.voters.length === 1 ? "" : "s"}`,
					})),
				},
			]);
		}
		controls.push([
			principal.tier === "guest"
				? button("Add as new", ACTIONS.suggestNew, { name: typed, note }, "success")
				: button("Add as new", ACTIONS.addNew, { name: typed, note, link }, "success"),
			button("Cancel", ACTIONS.home),
		]);

		const names = similar
			.slice(0, 5)
			.map((place) => `**${escapeMarkdown(place.name)}**`)
			.join(", ");
		const more = similar.length > 5 ? ` and ${similar.length - 5} more` : "";

		return {
			embeds: [
				{
					title: "Similar place on the list",
					description: [
						`**${escapeMarkdown(typed)}** looks like something already listed: ${names}${more}.`,
						"",
						"Vote for an existing place, remove your vote from one you've already chosen, or add what you typed as a new entry.",
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function votePickPanel(principal: Principal, page = 0, notice?: string): Reply {
		const ref = actorRef(principal);
		const votable = selectable(
			deps.store.ranked().filter((place) => !place.voters.some((v) => v.ref === ref)),
		);
		if (votable.length === 0) {
			return createPanel(
				[
					notice ??
						"There's nothing left to vote for — you've voted on every place, or the list is empty.",
				],
				principal,
			);
		}
		const { shown, current, pages } = pageSlice(votable, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "Vote for a place…",
					call: { action: ACTIONS.vote },
					arg: "name",
					options: shown.map((place) =>
						placeOption(
							place,
							`${place.voters.length} vote${place.voters.length === 1 ? "" : "s"}`,
						),
					),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.votePick, current, pages));
		controls.push([button("Back", ACTIONS.home)]);

		return {
			embeds: [
				{
					title: "Vote for a place",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick a place to add your vote.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	type ClearOption = {
		readonly id: string;
		readonly name: string;
		readonly description: string;
	};

	function myVotes(principal: Principal): ClearOption[] {
		const ref = actorRef(principal);
		return selectable(deps.store.ranked())
			.filter((place) => place.voters.some((v) => v.ref === ref))
			.map((place) => ({
				id: place.id,
				name: place.name,
				description:
					place.voters.length === 1
						? "Removes the place (you're the last vote)"
						: `${place.voters.length} votes`,
			}));
	}

	function lookupClearKey(principal: Principal, key: string): ClearOption | undefined {
		const matches = myVotes(principal).filter((place) => clearKey(place.id) === key);
		return matches.length === 1 ? matches[0] : undefined;
	}

	function clearMinePickPanel(principal: Principal, page = 0, notice?: string): Reply {
		const mine = myVotes(principal);
		if (mine.length === 0) {
			return createPanel([notice ?? "You haven't voted for any places yet."], principal);
		}
		const { shown, current, pages } = pageSlice(mine, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "Which votes would you like to remove",
					call: { action: ACTIONS.clearMine },
					arg: "places",
					min: 1,
					max: shown.length,
					options: shown.map((place) => ({
						label: place.name.slice(0, 100),
						value: clearKey(place.id),
						description: place.description.slice(0, 100),
					})),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.clearMinePick, current, pages));
		controls.push([button("Back", ACTIONS.home)]);

		return {
			embeds: [
				{
					title: "Remove my vote",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick one or more places to remove your vote from. If you're the last voter, the place leaves the list. You'll confirm next.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function clearMineConfirmPanel(principal: Principal, rawPlaces: string): Reply {
		const keys = parsePickKeys(rawPlaces);
		if (keys.length === 0) {
			return clearMinePickPanel(principal, 0, "⚠️ Please choose at least one place.");
		}

		const resolved: ClearOption[] = [];
		const missing: string[] = [];
		for (const key of keys) {
			const option = lookupClearKey(principal, key);
			if (option) resolved.push(option);
			else missing.push(key);
		}

		if (resolved.length === 0) {
			return clearMinePickPanel(
				principal,
				0,
				missing.length > 0
					? "⚠️ Those votes are no longer yours to remove."
					: "⚠️ Please choose at least one place.",
			);
		}

		const encoded = resolved.map((place) => clearKey(place.id)).join(", ");
		const lines = resolved.map((place) => `• **${escapeMarkdown(place.name)}**`);

		return {
			embeds: [
				{
					title: "Confirm remove vote",
					description: [
						`Remove your vote from ${resolved.length} place${resolved.length === 1 ? "" : "s"}?`,
						"",
						...lines,
						...(missing.length > 0
							? ["", "Some choices were skipped because they're no longer yours to clear."]
							: []),
					].join("\n"),
					accent: "warning",
				},
			],
			private: true,
			controls: [
				[
					button("Yes, remove them", ACTIONS.clearMineConfirm, { places: encoded }, "danger"),
					button("Cancel", ACTIONS.clearMinePick),
				],
			],
		};
	}

	function removeAdminPickPanel(principal: Principal, page = 0, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can remove places.");
		}
		const all = selectable(deps.store.ranked());
		if (all.length === 0) {
			return adminToolsPanel(principal, notice ?? "The list is empty.");
		}
		const { shown, current, pages } = pageSlice(all, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "Choose a place to remove…",
					call: { action: ACTIONS.removeAdmin },
					arg: "name",
					options: shown.map((place) =>
						placeOption(
							place,
							`${place.voters.length} vote${place.voters.length === 1 ? "" : "s"}`,
						),
					),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.removeAdminPick, current, pages));
		controls.push([button("Back", ACTIONS.adminTools)]);

		return {
			embeds: [
				{
					title: "Remove a place",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick a place to remove from the list for everyone.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "negative",
				},
			],
			private: true,
			controls,
		};
	}

	function adminToolsPanel(principal: Principal, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can use these tools.");
		}

		const count = deps.store.places().length;
		const summary =
			count === 0 ? "The list is empty." : `${count} place${count === 1 ? "" : "s"} on the list.`;

		return {
			embeds: [
				{
					title: "Admin tools",
					description: [
						...(notice ? [notice, ""] : []),
						summary,
						"",
						"Remove a place, or empty the whole list.",
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls: [
				[
					button("Remove a place…", ACTIONS.removeAdminPick, {}, "danger"),
					button("Empty the list…", ACTIONS.emptyConfirm, {}, "danger"),
				],
				[button("Back", ACTIONS.home)],
			],
		};
	}

	function emptyConfirmPanel(principal: Principal, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can empty the list.");
		}

		const places = deps.store.places();
		const count = places.length;
		if (count === 0) {
			return adminToolsPanel(principal, notice ?? "The list is already empty.");
		}

		return {
			embeds: [
				{
					title: "Empty places list",
					description: [
						...(notice ? [notice, ""] : []),
						`This will remove all ${count} place${count === 1 ? "" : "s"}. **This cannot be undone.**`,
					].join("\n"),
					accent: "negative",
				},
			],
			private: true,
			controls: [
				[
					button("Yes, empty the list", ACTIONS.empty, { snapshot: deps.store.revision }, "danger"),
					button("Cancel", ACTIONS.adminTools),
				],
			],
		};
	}

	const command: PlainCommand = {
		name: "im-hungry",
		description: "Places to eat near the hackerspace: list, add and vote",
		access: ACCESS,
		private: true,
		handler: async ({ principal }) => createPanel([], principal),
	};

	const action = (
		name: string,
		options: readonly CommandOption[],
		handler: (ctx: ActionContext) => Promise<ActionResult> | ActionResult,
	): ActionDefinition => ({
		name,
		access: ACCESS,
		options,
		handler: async (ctx) => handler(ctx),
	});

	const adminAction = (...args: Parameters<typeof action>): ActionDefinition => ({
		...action(...args),
		access: { ...ACCESS, minTier: "admin" },
	});
	const actions: ActionDefinition[] = [
		action(ACTIONS.home, [pageArg], (ctx) => ({
			reply: createPanel([], ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		adminAction(ACTIONS.adminTools, [], (ctx) => ({
			reply: adminToolsPanel(ctx.principal),
		})),

		action(ACTIONS.addForm, [], ({ principal }) => ({
			form: principal.tier === "guest" ? guestForm : addForm,
		})),
		...[false, true].flatMap((forceNew) => {
			const submit = (ctx: ActionContext) =>
				addPlace(
					ctx.principal,
					String(ctx.args.name ?? ""),
					String(ctx.args.note ?? ""),
					String(ctx.args.link ?? ""),
					ctx.logger,
					forceNew,
				);
			return [
				action(forceNew ? ACTIONS.suggestNew : ACTIONS.suggest, [nameArg, noteArg], submit),
				{
					...action(forceNew ? ACTIONS.addNew : ACTIONS.add, [nameArg, noteArg, linkArg], submit),
					access: { ...ACCESS, minTier: "friend" as const },
				},
			];
		}),
		action(ACTIONS.vote, [nameArg], async (ctx) => {
			const placeId = String(ctx.args.name || "").trim();
			if (!placeId) {
				return { reply: await onPanel(ctx.principal, () => ["⚠️ Please choose a place."]) };
			}
			return {
				reply: await onPanel(ctx.principal, () => [votePlace(ctx.principal, placeId, ctx.logger)]),
			};
		}),

		action(ACTIONS.votePick, [pageArg], (ctx) => ({
			reply: votePickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.clearMinePick, [pageArg], (ctx) => ({
			reply: clearMinePickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.clearMine, [placesArg], (ctx) => ({
			reply: clearMineConfirmPanel(ctx.principal, String(ctx.args.places || "")),
		})),

		action(ACTIONS.clearMineConfirm, [placesArg], async (ctx) => {
			const keys = parsePickKeys(String(ctx.args.places || "").trim());
			if (keys.length === 0) {
				return {
					reply: clearMinePickPanel(ctx.principal, 0, "⚠️ Please choose at least one place."),
				};
			}

			usable();
			const notices: string[] = [];
			let removed = 0;
			const ref = actorRef(ctx.principal);

			for (const key of keys) {
				const option = lookupClearKey(ctx.principal, key);
				if (!option) {
					notices.push("⚠️ That vote is no longer yours to remove.");
					continue;
				}

				const result = deps.store.unvote(option.id, ref);
				if (!result.removed) {
					notices.push(`⚠️ **${escapeMarkdown(option.name)}** is no longer yours to clear.`);
					continue;
				}
				removed++;
				ctx.logger.info(
					{
						event: result.placeRemains ? "im_hungry.unvoted" : "im_hungry.place_removed",
						...actorLogFields(ctx.principal),
					},
					result.placeRemains
						? "removed their vote from a place"
						: "removed the last vote for a place",
				);
				notices.push(
					result.placeRemains
						? `✅ Removed your vote for **${escapeMarkdown(option.name)}**.`
						: `✅ Removed **${escapeMarkdown(option.name)}** from the list (you were the last vote).`,
				);
			}

			// Long receipts can exceed the combined embed limit after votes have
			// already been saved. Leave 4,000 characters for places plus title space.
			if (notices.join("\n").length > 1900) {
				return {
					reply: createPanel(
						[`Removed ${removed} votes. Skipped ${keys.length - removed}.`],
						ctx.principal,
					),
				};
			}
			return { reply: createPanel(notices, ctx.principal) };
		}),

		adminAction(ACTIONS.removeAdminPick, [pageArg], (ctx) => ({
			reply: removeAdminPickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		adminAction(ACTIONS.removeAdmin, [nameArg], async (ctx) => {
			if (!isAdmin(ctx.principal)) {
				throw new UserFacingError("Only admins can remove places.");
			}

			const placeName = String(ctx.args.name || "").trim();
			if (!placeName) {
				return {
					reply: await onPanel(ctx.principal, () => ["⚠️ Please choose a place."]),
				};
			}

			usable();
			const existing = deps.store.find(placeName);
			if (!existing) {
				throw new UserFacingError(`**${escapeMarkdown(placeName)}** is not on the list.`);
			}

			deps.store.remove(placeName);
			ctx.logger.info(
				{
					event: "im_hungry.place_removed_admin",
					...actorLogFields(ctx.principal),
				},
				"removed a place (admin)",
			);

			return {
				reply: await onPanel(ctx.principal, () => [
					`✅ Removed **${escapeMarkdown(existing.name)}** from the list.`,
				]),
			};
		}),

		adminAction(ACTIONS.emptyConfirm, [], (ctx) => ({
			reply: emptyConfirmPanel(ctx.principal),
		})),

		adminAction(ACTIONS.empty, [snapshotArg], async (ctx) => {
			if (!isAdmin(ctx.principal)) {
				throw new UserFacingError("Only admins can empty the list.");
			}

			usable();
			const snapshot = String(ctx.args.snapshot || "");
			const places = deps.store.places();
			if (snapshot !== deps.store.revision) {
				return {
					reply: emptyConfirmPanel(ctx.principal, "The list changed. Confirm emptying it again."),
				};
			}

			const count = places.length;
			const emptied = deps.store.empty();

			if (!emptied) {
				return { reply: await onPanel(ctx.principal, () => ["The list was already empty."]) };
			}

			ctx.logger.info(
				{
					event: "im_hungry.emptied",
					count,
					...actorLogFields(ctx.principal),
				},
				"emptied the places list (admin)",
			);

			return {
				reply: await onPanel(ctx.principal, () => [
					`✅ Emptied the list (removed ${count} place${count === 1 ? "" : "s"}).`,
				]),
			};
		}),
	];

	return {
		name: "im-hungry",
		commands: [command],
		actions,
	};
}
