import { createHash } from "node:crypto";
import { actorLogFields, actorRef, type Principal } from "../../core/access.ts";
import type { CapabilityDefinition } from "../../core/capabilities.ts";
import type { ChannelPosts } from "../../core/channel-posts.ts";
import type { CommandOption, PlainCommand } from "../../core/command.ts";
import { UserFacingError } from "../../core/errors.ts";
import type { Feature } from "../../core/feature.ts";
import { escapeMarkdown } from "../../core/format.ts";
import type { Logger } from "../../core/logger.ts";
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
import {
	type FoodWishlistStore,
	normalizeItemName,
	type OutOfStockItem,
	type WishlistItem,
} from "../../services/food-wishlist.ts";
import { findSimilar, findSoftMatch } from "./similar.ts";

export const FOOD_CAPABILITY: CapabilityDefinition = {
	name: "food-wishlist",
	description: "Manage the hackerspace's food wishlist",
};

const ACCESS = { minTier: "member" as const, capability: FOOD_CAPABILITY.name };

/** Items on one page of a select (Discord shows at most 25). */
export const PAGE_SIZE = UI_LIMITS.options;

/**
 * Discord select values are at most 100 characters. Item names are capped to
 * that so every entry can appear in a remove/restock/+1 menu (the value is the
 * normalized id).
 */
const MAX_ITEM_NAME = 100;

const ACTIONS = {
	home: "food.home",
	addForm: "food.add-form",
	add: "food.add",
	/** Add the typed name even when something similar is already on the list. */
	addNew: "food.add-new",
	join: "food.join",
	joinPick: "food.join-pick",
	/** Member undo: wishlist requests and own out-of-stock reports. */
	clearMinePick: "food.clear-mine-pick",
	clearMine: "food.clear-mine",
	clearMineConfirm: "food.clear-mine-confirm",
	removeAdminPick: "food.remove-admin-pick",
	removeAdmin: "food.remove-admin",
	outOfStockPick: "food.out-of-stock-pick",
	outOfStockForm: "food.out-of-stock-form",
	outOfStock: "food.out-of-stock",
	clearStockPick: "food.clear-stock-pick",
	clearStock: "food.clear-stock",
	adminTools: "food.admin-tools",
	adminWishlist: "food.admin-wishlist",
	adminOutOfStock: "food.admin-out-of-stock",
	emptyWishlistConfirm: "food.empty-wishlist-confirm",
	emptyWishlist: "food.empty-wishlist",
	emptyOutOfStockConfirm: "food.empty-out-of-stock-confirm",
	emptyOutOfStock: "food.empty-out-of-stock",
	commentsPick: "food.comments-pick",
	commentsView: "food.comments-view",
	commentsAddForm: "food.comments-add-form",
	commentsAdd: "food.comments-add",
	commentsEditForm: "food.comments-edit-form",
	commentsEdit: "food.comments-edit",
	commentsRemove: "food.comments-remove",
} as const;

/** Select values for the member clear multi-select (comma-safe; see docs/discord-components.md). */
type ClearKind = "wishlist" | "stock";
/** A short key from the picker, optionally bound to a stock report version on confirm. */
type ClearSelection = { readonly key: string; readonly version?: string };

const CLEAR_KEY_LEN = 16;
const PICK_KEY = /^[ws][A-Za-z0-9_-]{16}$/;
const CONFIRM_TOKEN = /^([ws][A-Za-z0-9_-]{16})(?:@(\d+))?$/;

/** Discord embed description, message total, and embed count. */
const EMBED_DESCRIPTION_LIMIT = 4096;
const EMBED_TOTAL_LIMIT = 6000;
const MAX_EMBEDS = 10;

export type FoodDeps = {
	wishlist: FoodWishlistStore;
	poster?: Pick<ChannelPosts, "post">;
	/** Optional channel ID for wishlist adds/removes, out-of-stock reports and empties. Read fresh each alert. */
	alertChannelId?: () => string | undefined;
	logger: Logger;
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

/** Format relative time for comments (e.g. "2 hours ago", "just now"). */
function formatRelativeTime(date: Date, now: Date): string {
	const seconds = Math.floor((now.getTime() - date.getTime()) / 1000);
	if (seconds < 60) return "just now";
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
	const days = Math.floor(hours / 24);
	if (days < 365) {
		if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
		const months = Math.floor(days / 30);
		return `${months} month${months === 1 ? "" : "s"} ago`;
	}
	const years = Math.floor(days / 365);
	return `${years} year${years === 1 ? "" : "s"} ago`;
}

function formatWishlistItems(items: readonly WishlistItem[], showCommentCounts: boolean): string {
	if (items.length === 0) return "No items on the wishlist yet.";

	const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name, "en"));
	const lines: string[] = [];

	for (const item of sorted) {
		const requesters = item.requesters.map((r) => escapeMarkdown(r.name)).join(", ");
		const commentCount = item.comments?.length ?? 0;
		const commentHint =
			showCommentCounts && commentCount > 0
				? ` · 💬 ${commentCount} comment${commentCount === 1 ? "" : "s"}`
				: "";
		lines.push(`• **${escapeMarkdown(item.name)}** (requested by ${requesters})${commentHint}`);
	}

	const maxLength = 4000;
	const joined = lines.join("\n");
	if (joined.length <= maxLength) return joined;

	let result = "";
	let included = 0;
	for (const line of lines) {
		if (result.length + line.length + 1 + 50 > maxLength) break;
		result += (result ? "\n" : "") + line;
		included++;
	}
	return `${result}\n\n…and ${lines.length - included} more.`;
}

function formatOutOfStockItems(
	items: readonly { name: string; reportedBy: { name: string } }[],
): string {
	if (items.length === 0) return "Nothing reported out of stock.";

	const sorted = [...items].sort((a, b) => a.name.localeCompare(b.name, "en"));
	const lines = sorted.map(
		(item) =>
			`• **${escapeMarkdown(item.name)}** (reported by ${escapeMarkdown(item.reportedBy.name)})`,
	);

	const maxLength = 4000;
	const joined = lines.join("\n");
	if (joined.length <= maxLength) return joined;

	let result = "";
	let included = 0;
	for (const line of lines) {
		if (result.length + line.length + 1 + 50 > maxLength) break;
		result += (result ? "\n" : "") + line;
		included++;
	}
	return `${result}\n\n…and ${lines.length - included} more.`;
}

function sortByName<T extends { name: string }>(items: readonly T[]): T[] {
	return [...items].sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** Options Discord can put in a select: value ≤ {@link MAX_ITEM_NAME}. */
function selectableWishlist(items: readonly WishlistItem[]): WishlistItem[] {
	return sortByName(items).filter((item) => item.id.length <= MAX_ITEM_NAME);
}

function selectableOutOfStock(items: readonly OutOfStockItem[]): OutOfStockItem[] {
	return sortByName(items).filter((item) => normalizeItemName(item.name).length <= MAX_ITEM_NAME);
}

function wishlistOption(item: WishlistItem, description?: string): ChoiceOption {
	return {
		label: item.name.slice(0, 100),
		value: item.id,
		...(description ? { description: description.slice(0, 100) } : {}),
	};
}

function outOfStockOption(item: OutOfStockItem): ChoiceOption {
	return {
		label: item.name.slice(0, 100),
		value: normalizeItemName(item.name),
		description: `Reported by ${item.reportedBy.name}`.slice(0, 100),
	};
}

/** Short, comma-free select value that looks the full item id back up. */
function clearKey(kind: ClearKind, id: string): string {
	const digest = createHash("sha256").update(`${kind}\n${id}`, "utf8").digest("base64url");
	return `${kind === "wishlist" ? "w" : "s"}${digest.slice(0, CLEAR_KEY_LEN)}`;
}

function encodeConfirmToken(option: { kind: ClearKind; id: string; version?: string }): string {
	const key = clearKey(option.kind, option.id);
	return option.kind === "stock" && option.version ? `${key}@${option.version}` : key;
}

/** Short hash of the list an empty confirmation was shown for. */
function listSnapshot(kind: "wishlist" | "stock", lines: readonly string[]): string {
	const digest = createHash("sha256")
		.update(`${kind}\n${[...lines].sort().join("\n")}`, "utf8")
		.digest("base64url");
	return digest.slice(0, CLEAR_KEY_LEN);
}

function wishlistSnapshot(items: readonly WishlistItem[]): string {
	return listSnapshot(
		"wishlist",
		items.map((item) => item.id),
	);
}

function outOfStockSnapshot(items: readonly OutOfStockItem[]): string {
	return listSnapshot(
		"stock",
		items.map((item) => `${normalizeItemName(item.name)}@${item.reportedAt.getTime()}`),
	);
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

function parseConfirmTokens(raw: string): ClearSelection[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];
	const out: ClearSelection[] = [];
	for (const part of trimmed.split(", ")) {
		const match = CONFIRM_TOKEN.exec(part);
		if (!match?.[1]) continue;
		const key = match[1];
		const version = match[2];
		if (key.startsWith("s") && version === undefined) continue;
		if (key.startsWith("w") && version !== undefined) continue;
		out.push(version === undefined ? { key } : { key, version });
	}
	return out;
}

function confirmEmbeds(
	count: number,
	lines: readonly string[],
	skipped: boolean,
): Embed[] | undefined {
	const blocks = [
		`Clear ${count} item${count === 1 ? "" : "s"}?`,
		"",
		...lines,
		...(skipped ? ["", "Some choices were skipped because they're no longer yours to clear."] : []),
	];
	const embeds: Embed[] = [];
	let current: string[] = [];
	let currentLen = 0;

	const flush = () => {
		if (current.length === 0) return;
		embeds.push({
			title: embeds.length === 0 ? "🛒 Confirm clear" : "🛒 Confirm clear (continued)",
			description: current.join("\n"),
			accent: "warning",
		});
		current = [];
		currentLen = 0;
	};

	for (const line of blocks) {
		if (line.length > EMBED_DESCRIPTION_LIMIT) return undefined;
		const add = (current.length === 0 ? 0 : 1) + line.length;
		if (current.length > 0 && currentLen + add > EMBED_DESCRIPTION_LIMIT) flush();
		if (embeds.length >= MAX_EMBEDS) return undefined;
		current.push(line);
		currentLen += add;
	}
	flush();

	const total = embeds.reduce(
		(sum, embed) => sum + embed.title.length + (embed.description?.length ?? 0),
		0,
	);
	if (embeds.length === 0 || embeds.length > MAX_EMBEDS || total > EMBED_TOTAL_LIMIT)
		return undefined;
	return embeds;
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

const addForm: Form = {
	title: "Add to wishlist",
	submit: { action: ACTIONS.add },
	fields: [
		{
			kind: "text",
			name: "item",
			label: "Item name",
			description: "What would you like the hackerspace to stock?",
			style: "short",
			maxLength: MAX_ITEM_NAME,
			placeholder: "e.g. Club-Mate, stroopwafels",
			required: true,
		},
	],
};

const outOfStockForm: Form = {
	title: "Report out of stock",
	submit: { action: ACTIONS.outOfStock },
	fields: [
		{
			kind: "text",
			name: "item",
			label: "Item name",
			description:
				"What do we have that's about to run out? Type a name if it isn't on the wishlist.",
			style: "short",
			maxLength: MAX_ITEM_NAME,
			required: true,
		},
	],
};

const itemArg: CommandOption = {
	name: "item",
	description: "Item name or id",
	type: "string",
	required: true,
};

/** One or more clear targets, joined with ", " (multi-select). */
const itemsArg: CommandOption = {
	name: "items",
	description: "Items to clear",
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

export function createFoodFeature(deps: FoodDeps): Feature {
	const now = deps.now ?? (() => new Date());
	const isAdmin = (principal: Principal) => principal.tier === "admin";

	const usable = () => {
		if (deps.wishlist.problem) {
			throw new UserFacingError(
				"The food wishlist is unavailable right now. Ask an admin to look at it.",
			);
		}
	};

	function createPanel(notice: string[], principal: Principal): Reply {
		const wishlist = deps.wishlist.wishlist();
		const outOfStock = deps.wishlist.outOfStock();
		const admin = isAdmin(principal);
		const ref = actorRef(principal);
		const joinable = selectableWishlist(
			wishlist.filter((item) => !item.requesters.some((r) => r.ref === ref)),
		);

		const embeds: Embed[] = [
			{
				title: "🛒 Food",
				description:
					notice.length > 0
						? notice.join("\n")
						: "The wishlist is for food you'd like the hackerspace to stock. Report out of stock for something we have that's about to run out. Admins will buy items from the list. Pick an existing item to +1 it, or add a new name.",
				accent: "brand",
			},
			{
				title: "Wishlist",
				description: formatWishlistItems(wishlist, admin),
				accent: "neutral",
			},
		];

		if (outOfStock.length > 0 || admin) {
			embeds.push({
				title: "Out of Stock",
				description: formatOutOfStockItems(outOfStock),
				accent: outOfStock.length > 0 ? "warning" : "neutral",
			});
		}

		const controls: ControlRow[] = [];
		if (joinable.length > 0) {
			const { shown, pages } = pageSlice(joinable, 0);
			controls.push([
				{
					kind: "select",
					placeholder: "+1 an existing item…",
					call: { action: ACTIONS.join },
					arg: "item",
					options: shown.map((item) =>
						wishlistOption(
							item,
							`${item.requesters.length} request${item.requesters.length === 1 ? "" : "s"}`,
						),
					),
				},
			]);
			if (pages > 1) {
				controls.push([button("More items to +1…", ACTIONS.joinPick, { page: 1 })]);
			}
		}

		controls.push([
			button("Add wishlist item", ACTIONS.addForm, {}, "success"),
			button("Report out of stock", ACTIONS.outOfStockPick, {}, "danger"),
			button("Clear my items…", ACTIONS.clearMinePick),
		]);

		if (admin) {
			controls.push([button("Admin tools…", ACTIONS.adminTools)]);
		}

		controls.push([button("Refresh", ACTIONS.home)]);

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

	/** Join an existing item by id (select value). */
	function joinItem(principal: Principal, itemId: string, logger: Logger): string {
		usable();
		const item = deps.wishlist.find(itemId);
		if (!item) {
			throw new UserFacingError("That item is no longer on the wishlist.");
		}
		const by = { ref: actorRef(principal), name: principal.displayName };
		const already = item.requesters.some((r) => r.ref === by.ref);
		if (already) {
			return `You've already requested **${escapeMarkdown(item.name)}**.`;
		}
		deps.wishlist.request(item.name, by);
		logger.info(
			{
				event: "food.requester_added",
				item: item.name,
				...actorLogFields(principal),
			},
			"joined a wishlist item request",
		);
		return `✅ Added you to the request for **${escapeMarkdown(item.name)}**.`;
	}

	async function addItem(
		principal: Principal,
		itemName: string,
		logger: Logger,
		forceNew: boolean,
	): Promise<ActionResult> {
		usable();
		const trimmed = itemName.trim();
		if (!trimmed) {
			return { reply: createPanel(["⚠️ Please provide an item name."], principal) };
		}
		if (trimmed.length > MAX_ITEM_NAME) {
			return {
				reply: createPanel([`⚠️ Item names can be at most ${MAX_ITEM_NAME} characters.`], principal),
			};
		}

		const by = { ref: actorRef(principal), name: principal.displayName };
		const wishlist = deps.wishlist.wishlist();
		const exact = deps.wishlist.find(trimmed);
		const target = exact ?? (forceNew ? undefined : findSoftMatch(trimmed, wishlist));

		if (target) {
			const already = target.requesters.some((r) => r.ref === by.ref);
			if (already) {
				return {
					reply: createPanel(
						[`You've already requested **${escapeMarkdown(target.name)}**.`],
						principal,
					),
				};
			}
			deps.wishlist.request(target.name, by);
			logger.info(
				{
					event: "food.requester_added",
					item: target.name,
					...actorLogFields(principal),
				},
				"joined a wishlist item request",
			);
			return {
				reply: createPanel(
					[`✅ Added you to the request for **${escapeMarkdown(target.name)}**.`],
					principal,
				),
			};
		}

		if (!forceNew) {
			const similar = findSimilar(trimmed, wishlist);
			if (similar.length > 0) {
				return { reply: similarPanel(principal, trimmed, similar) };
			}
		}

		const item = deps.wishlist.request(trimmed, by);
		logger.info(
			{
				event: "food.item_added",
				...actorLogFields(principal),
			},
			"added an item to the food wishlist",
		);
		const name = escapeMarkdown(item.name);
		const who = escapeMarkdown(principal.displayName);
		const notices = [`✅ Added **${name}** to the wishlist.`];
		const alertChannelId = deps.alertChannelId?.();
		if (deps.poster && alertChannelId) {
			try {
				await deps.poster.post(alertChannelId, {
					kind: "message",
					text: `**${name}** was added to the food wishlist by ${who}.`,
				});
			} catch {
				logger.warn(
					{
						event: "food.add_alert_failed",
						channelId: alertChannelId,
						...actorLogFields(principal),
					},
					"could not post a new food wishlist item",
				);
				notices.push("Pixel couldn't post the channel notification.");
			}
		}
		return {
			reply: createPanel(notices, principal),
		};
	}

	function similarPanel(
		principal: Principal,
		typed: string,
		similar: readonly WishlistItem[],
	): Reply {
		const ref = actorRef(principal);
		const joinable = selectableWishlist(
			similar.filter((item) => !item.requesters.some((r) => r.ref === ref)),
		);
		const mine = selectableWishlist(
			similar.filter((item) => item.requesters.some((r) => r.ref === ref)),
		);

		const controls: ControlRow[] = [];
		if (joinable.length > 0) {
			controls.push([
				{
					kind: "select",
					placeholder: "+1 a similar item…",
					call: { action: ACTIONS.join },
					arg: "item",
					options: joinable
						.slice(0, PAGE_SIZE)
						.map((item) =>
							wishlistOption(
								item,
								`${item.requesters.length} request${item.requesters.length === 1 ? "" : "s"}`,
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
					placeholder: "-1 a similar item you've requested…",
					call: { action: ACTIONS.clearMine },
					arg: "items",
					options: clearableMine.map((item) => ({
						label: item.name.slice(0, 100),
						value: clearKey("wishlist", item.id),
						description: "Wishlist request",
					})),
				},
			]);
		}
		controls.push([
			button("Add as new", ACTIONS.addNew, { item: typed }, "success"),
			button("Cancel", ACTIONS.home),
		]);

		const names = similar
			.slice(0, 5)
			.map((item) => `**${escapeMarkdown(item.name)}**`)
			.join(", ");
		const more = similar.length > 5 ? ` and ${similar.length - 5} more` : "";

		return {
			embeds: [
				{
					title: "🛒 Similar item on the list",
					description: [
						`**${escapeMarkdown(typed)}** looks like something already on the wishlist: ${names}${more}.`,
						"",
						"+1 an existing item, -1 one you've already requested, or add what you typed as a new entry.",
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function joinPickPanel(principal: Principal, page = 0, notice?: string): Reply {
		const ref = actorRef(principal);
		const joinable = selectableWishlist(
			deps.wishlist.wishlist().filter((item) => !item.requesters.some((r) => r.ref === ref)),
		);
		if (joinable.length === 0) {
			return createPanel(
				[
					notice ??
						"There's nothing left to +1 — you've requested every item, or the list is empty.",
				],
				principal,
			);
		}
		const { shown, current, pages } = pageSlice(joinable, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "+1 an existing item…",
					call: { action: ACTIONS.join },
					arg: "item",
					options: shown.map((item) =>
						wishlistOption(
							item,
							`${item.requesters.length} request${item.requesters.length === 1 ? "" : "s"}`,
						),
					),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.joinPick, current, pages));
		controls.push([button("Back", ACTIONS.home)]);

		return {
			embeds: [
				{
					title: "🛒 +1 an existing item",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick an item to add your name to its requesters.",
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
		readonly kind: ClearKind;
		readonly id: string;
		readonly name: string;
		readonly description: string;
		readonly version?: string;
	};

	function myClearOptions(principal: Principal): ClearOption[] {
		const ref = actorRef(principal);
		const wishlist = sortByName(
			deps.wishlist.wishlist().filter((item) => item.requesters.some((r) => r.ref === ref)),
		).map((item) => ({
			kind: "wishlist" as const,
			id: item.id,
			name: item.name,
			description:
				item.requesters.length === 1
					? "Wishlist · removes the item (you're the last)"
					: `Wishlist · ${item.requesters.length} requesters`,
		}));
		const stock = sortByName(
			deps.wishlist.outOfStock().filter((item) => item.reportedBy.ref === ref),
		).map((item) => ({
			kind: "stock" as const,
			id: normalizeItemName(item.name),
			name: item.name,
			description: "Out of stock report",
			version: String(item.reportedAt.getTime()),
		}));
		return [...wishlist, ...stock].sort((a, b) => {
			const byName = a.name.localeCompare(b.name, "en");
			if (byName !== 0) return byName;
			return a.kind.localeCompare(b.kind);
		});
	}

	function lookupClearKey(principal: Principal, key: string): ClearOption | undefined {
		const matches = myClearOptions(principal).filter(
			(item) => clearKey(item.kind, item.id) === key,
		);
		return matches.length === 1 ? matches[0] : undefined;
	}

	function clearMinePickPanel(principal: Principal, page = 0, notice?: string): Reply {
		const mine = myClearOptions(principal);
		if (mine.length === 0) {
			return createPanel(
				[
					notice ??
						"You have nothing to clear — no wishlist requests or out-of-stock reports of your own.",
				],
				principal,
			);
		}
		const { shown, current, pages } = pageSlice(mine, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "What item would you like to clear",
					call: { action: ACTIONS.clearMine },
					arg: "items",
					min: 1,
					max: shown.length,
					options: shown.map((item) => ({
						label: item.name.slice(0, 100),
						value: clearKey(item.kind, item.id),
						description: item.description.slice(0, 100),
					})),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.clearMinePick, current, pages));
		controls.push([button("Back", ACTIONS.home)]);

		return {
			embeds: [
				{
					title: "🛒 Clear my items",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick one or more of your wishlist requests or out-of-stock reports to clear. You'll confirm next.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function resolveClearSelection(
		principal: Principal,
		selection: ClearSelection,
	): { ok: true; option: ClearOption } | { ok: false; label: string } {
		const option = lookupClearKey(principal, selection.key);
		if (!option) return { ok: false, label: "That item" };
		if (option.kind === "stock" && selection.version !== option.version) {
			return { ok: false, label: option.name };
		}
		return { ok: true, option };
	}

	function clearMineConfirmPanel(principal: Principal, rawItems: string): Reply {
		const keys = parsePickKeys(rawItems);
		if (keys.length === 0) {
			return clearMinePickPanel(principal, 0, "⚠️ Please choose at least one item.");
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
					? "⚠️ Those items are no longer yours to clear."
					: "⚠️ Please choose at least one item.",
			);
		}

		const encoded = resolved.map((item) => encodeConfirmToken(item)).join(", ");
		const lines = resolved.map((item) => {
			const kind = item.kind === "wishlist" ? "wishlist request" : "out-of-stock report";
			return `• **${escapeMarkdown(item.name)}** (${kind})`;
		});
		const embeds = confirmEmbeds(resolved.length, lines, missing.length > 0);
		if (!embeds) {
			return clearMinePickPanel(
				principal,
				0,
				"⚠️ That selection is too long to show in full. Please choose fewer items.",
			);
		}

		return {
			embeds,
			private: true,
			controls: [
				[
					button("Yes, clear them", ACTIONS.clearMineConfirm, { items: encoded }, "danger"),
					button("Cancel", ACTIONS.clearMinePick),
				],
			],
		};
	}

	function removeAdminPickPanel(principal: Principal, page = 0, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can remove items.");
		}
		const all = selectableWishlist(deps.wishlist.wishlist());
		if (all.length === 0) {
			return adminWishlistPanel(principal, notice ?? "The wishlist is empty.");
		}
		const { shown, current, pages } = pageSlice(all, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "Choose an item to remove…",
					call: { action: ACTIONS.removeAdmin },
					arg: "item",
					options: shown.map((item) =>
						wishlistOption(
							item,
							`${item.requesters.length} request${item.requesters.length === 1 ? "" : "s"}`,
						),
					),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.removeAdminPick, current, pages));
		controls.push([button("Back", ACTIONS.adminWishlist)]);

		return {
			embeds: [
				{
					title: "🛒 Remove any item",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick an item to remove from the wishlist for everyone.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "negative",
				},
			],
			private: true,
			controls,
		};
	}

	function outOfStockPickPanel(_principal: Principal, page = 0, notice?: string): Reply {
		const all = selectableWishlist(deps.wishlist.wishlist());
		const { shown, current, pages } = pageSlice(all, page);
		const controls: ControlRow[] = [];
		if (shown.length > 0) {
			controls.push([
				{
					kind: "select",
					placeholder: "Choose a wishlist item…",
					call: { action: ACTIONS.outOfStock },
					arg: "item",
					options: shown.map((item) => wishlistOption(item)),
				},
			]);
		}
		if (pages > 1) controls.push(pagingRow(ACTIONS.outOfStockPick, current, pages));
		controls.push([
			button("Something else…", ACTIONS.outOfStockForm, {}, "primary"),
			button("Back", ACTIONS.home),
		]);

		return {
			embeds: [
				{
					title: "🛒 Report out of stock",
					description: [
						...(notice ? [notice, ""] : []),
						all.length > 0
							? "Pick a wishlist item that's about to run out, or type the name of something else we have that's about to run out."
							: "No wishlist items to pick from. Type the name of something we have that's about to run out.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function clearStockPickPanel(principal: Principal, page = 0, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can clear items from out of stock.");
		}
		const all = selectableOutOfStock(deps.wishlist.outOfStock());
		if (all.length === 0) {
			return adminOutOfStockPanel(principal, notice ?? "Nothing is on the out-of-stock list.");
		}
		const { shown, current, pages } = pageSlice(all, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "Choose an item that was restocked…",
					call: { action: ACTIONS.clearStock },
					arg: "item",
					options: shown.map(outOfStockOption),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.clearStockPick, current, pages));
		controls.push([button("Back", ACTIONS.adminOutOfStock)]);

		return {
			embeds: [
				{
					title: "🛒 Clear from out of stock",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick an item that has been restocked.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function adminToolsPanel(principal: Principal): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can use these tools.");
		}

		return {
			embeds: [
				{
					title: "🛒 Admin tools",
					description: "Choose what you want to manage.",
					accent: "brand",
				},
			],
			private: true,
			controls: [
				[
					button("Wishlist…", ACTIONS.adminWishlist, {}, "primary"),
					button("Out of stock…", ACTIONS.adminOutOfStock),
				],
				[button("Back", ACTIONS.home)],
			],
		};
	}

	function adminWishlistPanel(principal: Principal, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can use these tools.");
		}

		const items = deps.wishlist.wishlist();
		const withComments = items.filter((item) => (item.comments?.length ?? 0) > 0).length;
		const summary =
			items.length === 0
				? "The wishlist is empty."
				: `${items.length} item${items.length === 1 ? "" : "s"} on the wishlist${
						withComments > 0
							? ` (${withComments} with comment${withComments === 1 ? "" : "s"})`
							: ""
					}.`;

		return {
			embeds: [
				{
					title: "🛒 Wishlist tools",
					description: [
						...(notice ? [notice, ""] : []),
						summary,
						"",
						"Remove an item, manage comments, or empty the whole list.",
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls: [
				[
					button("Remove an item…", ACTIONS.removeAdminPick, {}, "danger"),
					button("Comments…", ACTIONS.commentsPick),
				],
				[button("Empty the wishlist…", ACTIONS.emptyWishlistConfirm, {}, "danger")],
				[button("Back", ACTIONS.adminTools)],
			],
		};
	}

	function adminOutOfStockPanel(principal: Principal, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can use these tools.");
		}

		const items = deps.wishlist.outOfStock();
		const summary =
			items.length === 0
				? "Nothing is on the out-of-stock list."
				: `${items.length} item${items.length === 1 ? "" : "s"} on the out-of-stock list.`;

		return {
			embeds: [
				{
					title: "🛒 Out of stock tools",
					description: [
						...(notice ? [notice, ""] : []),
						summary,
						"",
						"Clear a restocked item, or empty the whole list.",
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls: [
				[
					button("Clear an item…", ACTIONS.clearStockPick),
					button("Empty the list…", ACTIONS.emptyOutOfStockConfirm, {}, "danger"),
				],
				[button("Back", ACTIONS.adminTools)],
			],
		};
	}

	function emptyWishlistConfirmPanel(principal: Principal, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can empty the wishlist.");
		}

		const items = deps.wishlist.wishlist();
		const count = items.length;
		if (count === 0) {
			return adminWishlistPanel(principal, notice ?? "The wishlist is already empty.");
		}

		return {
			embeds: [
				{
					title: "🛒 Empty wishlist",
					description: [
						...(notice ? [notice, ""] : []),
						`This will remove all ${count} item${count === 1 ? "" : "s"} from the wishlist. **This cannot be undone.**`,
					].join("\n"),
					accent: "negative",
				},
			],
			private: true,
			controls: [
				[
					button(
						"Yes, empty the wishlist",
						ACTIONS.emptyWishlist,
						{ snapshot: wishlistSnapshot(items) },
						"danger",
					),
					button("Cancel", ACTIONS.adminWishlist),
				],
			],
		};
	}

	function emptyOutOfStockConfirmPanel(principal: Principal, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can empty the out-of-stock list.");
		}

		const items = deps.wishlist.outOfStock();
		const count = items.length;
		if (count === 0) {
			return adminOutOfStockPanel(principal, notice ?? "The out-of-stock list is already empty.");
		}

		return {
			embeds: [
				{
					title: "🛒 Empty out-of-stock list",
					description: [
						...(notice ? [notice, ""] : []),
						`This will remove all ${count} item${count === 1 ? "" : "s"} from the out-of-stock list. **This cannot be undone.**`,
					].join("\n"),
					accent: "negative",
				},
			],
			private: true,
			controls: [
				[
					button(
						"Yes, empty out-of-stock",
						ACTIONS.emptyOutOfStock,
						{ snapshot: outOfStockSnapshot(items) },
						"danger",
					),
					button("Cancel", ACTIONS.adminOutOfStock),
				],
			],
		};
	}

	function commentsPickPanel(principal: Principal, page = 0, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can manage comments.");
		}

		const all = selectableWishlist(deps.wishlist.wishlist());
		if (all.length === 0) {
			return adminWishlistPanel(principal, notice ?? "The wishlist is empty.");
		}

		const { shown, current, pages } = pageSlice(all, page);
		const controls: ControlRow[] = [
			[
				{
					kind: "select",
					placeholder: "Choose an item…",
					call: { action: ACTIONS.commentsView },
					arg: "item",
					options: shown.map((item) => {
						const commentCount = item.comments?.length ?? 0;
						return wishlistOption(
							item,
							commentCount > 0
								? `${commentCount} comment${commentCount === 1 ? "" : "s"}`
								: "No comments",
						);
					}),
				},
			],
		];
		if (pages > 1) controls.push(pagingRow(ACTIONS.commentsPick, current, pages));
		controls.push([button("Back", ACTIONS.adminWishlist)]);

		return {
			embeds: [
				{
					title: "🛒 Comments",
					description: [
						...(notice ? [notice, ""] : []),
						"Pick an item to view or manage its comments.",
						...(pages > 1 ? [`Page ${current + 1} of ${pages}.`] : []),
					].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function commentsViewPanel(principal: Principal, itemName: string, notice?: string): Reply {
		if (!isAdmin(principal)) {
			throw new UserFacingError("Only admins can manage comments.");
		}

		usable();
		const item = deps.wishlist.find(itemName);
		if (!item) {
			throw new UserFacingError("That item is no longer on the wishlist.");
		}

		const comments = item.comments ?? [];
		const lines: string[] = [];
		if (comments.length === 0) {
			lines.push("No comments yet.");
		} else {
			comments.forEach((c, i) => {
				const when = formatRelativeTime(c.addedAt, now());
				lines.push(`${i + 1}. "${escapeMarkdown(c.text)}"`);
				lines.push(`   — ${escapeMarkdown(c.author.name)}, ${when}`);
			});
		}

		const controls: ControlRow[] = [
			[button("Add comment", ACTIONS.commentsAddForm, { item: itemName })],
		];

		if (comments.length > 0) {
			// Limit to 25 options (Discord max per select)
			const selectLimit = Math.min(comments.length, 25);
			controls.push([
				{
					kind: "select",
					placeholder: "Edit a comment…",
					call: { action: ACTIONS.commentsEditForm, args: { item: itemName } },
					arg: "index",
					options: comments.slice(0, selectLimit).map((c, i) => ({
						label: `${i + 1}. ${c.text.slice(0, 90)}${c.text.length > 90 ? "…" : ""}`,
						value: String(i),
					})),
				},
			]);
			controls.push([
				{
					kind: "select",
					placeholder: "Remove a comment…",
					call: { action: ACTIONS.commentsRemove, args: { item: itemName } },
					arg: "index",
					options: comments.slice(0, selectLimit).map((c, i) => ({
						label: `${i + 1}. ${c.text.slice(0, 90)}${c.text.length > 90 ? "…" : ""}`,
						value: String(i),
					})),
				},
			]);
			if (comments.length > 25) {
				lines.push(`\n_Showing ${selectLimit} of ${comments.length} comments in selects._`);
			}
		}

		controls.push([button("Back to items", ACTIONS.commentsPick)]);

		return {
			embeds: [
				{
					title: `🛒 Comments on ${item.name}`,
					description: [...(notice ? [notice, ""] : []), ...lines].join("\n"),
					accent: "brand",
				},
			],
			private: true,
			controls,
		};
	}

	function commentsAddForm(itemName: string): Form {
		return {
			title: "Add comment",
			submit: { action: ACTIONS.commentsAdd, args: { item: itemName } },
			fields: [
				{
					kind: "text",
					name: "text",
					label: "Comment",
					description: "At most 250 characters",
					style: "paragraph",
					maxLength: 250,
					required: true,
				},
			],
		};
	}

	function commentsEditForm(itemName: string, index: number, text: string): Form {
		return {
			title: "Edit comment",
			submit: { action: ACTIONS.commentsEdit, args: { item: itemName, index: String(index) } },
			fields: [
				{
					kind: "text",
					name: "text",
					label: "New text",
					description: "At most 250 characters",
					style: "paragraph",
					maxLength: 250,
					required: true,
					value: text,
				},
			],
		};
	}

	const food: PlainCommand = {
		name: "food",
		description: "Manage the hackerspace's food wishlist",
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

	const actions: ActionDefinition[] = [
		action(ACTIONS.home, [], (ctx) => ({
			reply: createPanel([], ctx.principal),
		})),

		action(ACTIONS.adminTools, [], (ctx) => ({
			reply: adminToolsPanel(ctx.principal),
		})),

		action(ACTIONS.adminWishlist, [], (ctx) => ({
			reply: adminWishlistPanel(ctx.principal),
		})),

		action(ACTIONS.adminOutOfStock, [], (ctx) => ({
			reply: adminOutOfStockPanel(ctx.principal),
		})),

		action(ACTIONS.addForm, [], () => ({ form: addForm })),

		action(ACTIONS.add, [itemArg], (ctx) =>
			addItem(ctx.principal, String(ctx.args.item || ""), ctx.logger, false),
		),

		action(ACTIONS.addNew, [itemArg], (ctx) =>
			addItem(ctx.principal, String(ctx.args.item || ""), ctx.logger, true),
		),

		action(ACTIONS.join, [itemArg], async (ctx) => {
			const itemId = String(ctx.args.item || "").trim();
			if (!itemId) {
				return { reply: await onPanel(ctx.principal, () => ["⚠️ Please choose an item."]) };
			}
			return {
				reply: await onPanel(ctx.principal, () => [joinItem(ctx.principal, itemId, ctx.logger)]),
			};
		}),

		action(ACTIONS.joinPick, [pageArg], (ctx) => ({
			reply: joinPickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.clearMinePick, [pageArg], (ctx) => ({
			reply: clearMinePickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.clearMine, [itemsArg], (ctx) => ({
			reply: clearMineConfirmPanel(ctx.principal, String(ctx.args.items || "")),
		})),

		action(ACTIONS.clearMineConfirm, [itemsArg], async (ctx) => {
			const rawItems = String(ctx.args.items || "").trim();
			const parsed = parseConfirmTokens(rawItems);
			if (parsed.length === 0) {
				return {
					reply: clearMinePickPanel(ctx.principal, 0, "⚠️ Please choose at least one item."),
				};
			}

			usable();
			const notices: string[] = [];
			const alerts: string[] = [];
			const who = escapeMarkdown(ctx.principal.displayName);

			for (const selection of parsed) {
				const resolved = resolveClearSelection(ctx.principal, selection);
				if (!resolved.ok) {
					notices.push(`⚠️ **${escapeMarkdown(resolved.label)}** is no longer yours to clear.`);
					continue;
				}

				const { option } = resolved;
				if (option.kind === "wishlist") {
					const result = deps.wishlist.removeRequest(option.id, actorRef(ctx.principal));
					if (!result.removed) {
						notices.push(`⚠️ **${escapeMarkdown(option.name)}** is no longer yours to clear.`);
						continue;
					}
					ctx.logger.info(
						{
							event: result.itemRemains ? "food.requester_removed" : "food.item_removed",
							item: option.name,
							...actorLogFields(ctx.principal),
						},
						result.itemRemains
							? "removed themselves from a wishlist item"
							: "removed the last request for a wishlist item",
					);
					notices.push(
						result.itemRemains
							? `✅ Removed your request for **${escapeMarkdown(option.name)}**.`
							: `✅ Removed **${escapeMarkdown(option.name)}** from the wishlist (you were the last requester).`,
					);
					alerts.push(
						result.itemRemains
							? `**${who}** removed their request for **${escapeMarkdown(option.name)}**.`
							: `**${escapeMarkdown(option.name)}** was removed from the wishlist by ${who}.`,
					);
					continue;
				}

				const cleared = deps.wishlist.clearOutOfStock(option.id);
				if (!cleared) {
					notices.push(
						`⚠️ **${escapeMarkdown(option.name)}** is no longer on the out-of-stock list.`,
					);
					continue;
				}
				ctx.logger.info(
					{
						event: "food.out_of_stock_cleared",
						item: option.name,
						...actorLogFields(ctx.principal),
					},
					"cleared an item from out of stock",
				);
				notices.push(`✅ Cleared **${escapeMarkdown(option.name)}** from the out-of-stock list.`);
				alerts.push(`**${escapeMarkdown(option.name)}** was cleared from out of stock by ${who}.`);
			}

			const alertChannelId = deps.alertChannelId?.();
			if (deps.poster && alertChannelId && alerts.length > 0) {
				let failed = false;
				for (const text of alerts) {
					try {
						await deps.poster.post(alertChannelId, { kind: "message", text });
					} catch {
						failed = true;
						ctx.logger.warn(
							{
								event: "food.clear_alert_failed",
								channelId: alertChannelId,
								...actorLogFields(ctx.principal),
							},
							"could not post a food clear notification",
						);
					}
				}
				if (failed) notices.push("Pixel couldn't post the channel notification.");
			}

			return { reply: await onPanel(ctx.principal, () => notices) };
		}),

		action(ACTIONS.removeAdminPick, [pageArg], (ctx) => ({
			reply: removeAdminPickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.removeAdmin, [itemArg], async (ctx) => {
			if (!isAdmin(ctx.principal)) {
				throw new UserFacingError("Only admins can remove items.");
			}

			const itemName = String(ctx.args.item || "").trim();
			if (!itemName) {
				return {
					reply: await onPanel(ctx.principal, () => ["⚠️ Please choose an item."]),
				};
			}

			usable();
			const existing = deps.wishlist.find(itemName);
			if (!existing) {
				throw new UserFacingError(`**${escapeMarkdown(itemName)}** is not on the wishlist.`);
			}

			deps.wishlist.removeItem(itemName);
			ctx.logger.info(
				{
					event: "food.item_removed_admin",
					item: existing.name,
					...actorLogFields(ctx.principal),
				},
				"removed an item from the food wishlist (admin)",
			);

			const name = escapeMarkdown(existing.name);
			const who = escapeMarkdown(ctx.principal.displayName);
			const notices = [`✅ Removed **${name}** from the wishlist.`];
			const alertChannelId = deps.alertChannelId?.();
			if (deps.poster && alertChannelId) {
				try {
					await deps.poster.post(alertChannelId, {
						kind: "message",
						text: `**${name}** was removed from the wishlist by ${who}.`,
					});
				} catch {
					ctx.logger.warn(
						{
							event: "food.remove_alert_failed",
							channelId: alertChannelId,
							...actorLogFields(ctx.principal),
						},
						"could not post a food remove notification",
					);
					notices.push("Pixel couldn't post the channel notification.");
				}
			}

			return { reply: await onPanel(ctx.principal, () => notices) };
		}),

		action(ACTIONS.outOfStockPick, [pageArg], (ctx) => ({
			reply: outOfStockPickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.outOfStockForm, [], () => ({ form: outOfStockForm })),

		action(ACTIONS.outOfStock, [itemArg], async (ctx) => {
			const itemName = String(ctx.args.item || "").trim();
			if (!itemName) {
				return {
					reply: await onPanel(ctx.principal, () => ["⚠️ Please provide an item name."]),
				};
			}

			usable();
			const by = { ref: actorRef(ctx.principal), name: ctx.principal.displayName };
			// Select values are normalized ids; prefer the wishlist display name when known.
			const fromWishlist = deps.wishlist.find(itemName);
			const reportName = fromWishlist?.name ?? itemName;
			if (!fromWishlist && reportName.length > MAX_ITEM_NAME) {
				return {
					reply: await onPanel(ctx.principal, () => [
						`⚠️ Item names can be at most ${MAX_ITEM_NAME} characters.`,
					]),
				};
			}
			const item = deps.wishlist.reportOutOfStock(reportName, by, now());

			const wasNew =
				item.reportedBy.ref === by.ref && item.reportedAt.getTime() === now().getTime();

			const alertChannelId = deps.alertChannelId?.();
			if (wasNew) {
				ctx.logger.info(
					{
						event: "food.out_of_stock_reported",
						item: item.name,
						...actorLogFields(ctx.principal),
					},
					"reported an item out of stock",
				);

				if (deps.poster && alertChannelId) {
					await deps.poster.post(alertChannelId, {
						kind: "message",
						text: `**${escapeMarkdown(item.name)}** has been reported out of stock by ${escapeMarkdown(by.name)}.`,
					});
				}
			}

			const message = wasNew
				? `✅ Reported **${escapeMarkdown(item.name)}** as out of stock.${
						alertChannelId ? " Admins have been notified." : ""
					}`
				: `**${escapeMarkdown(item.name)}** has already been reported out of stock.`;

			return { reply: await onPanel(ctx.principal, () => [message]) };
		}),

		action(ACTIONS.clearStockPick, [pageArg], (ctx) => ({
			reply: clearStockPickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.clearStock, [itemArg], async (ctx) => {
			if (!isAdmin(ctx.principal)) {
				throw new UserFacingError("Only admins can clear items from out of stock.");
			}

			const itemName = String(ctx.args.item || "").trim();
			if (!itemName) {
				return {
					reply: await onPanel(ctx.principal, () => ["⚠️ Please choose an item."]),
				};
			}

			usable();
			const existing = deps.wishlist
				.outOfStock()
				.find((item) => normalizeItemName(item.name) === normalizeItemName(itemName));
			const cleared = deps.wishlist.clearOutOfStock(itemName);

			if (!cleared || !existing) {
				throw new UserFacingError(
					`**${escapeMarkdown(itemName)}** is not on the out-of-stock list.`,
				);
			}

			ctx.logger.info(
				{
					event: "food.out_of_stock_cleared",
					item: existing.name,
					...actorLogFields(ctx.principal),
				},
				"cleared an item from out of stock (admin)",
			);

			const name = escapeMarkdown(existing.name);
			const who = escapeMarkdown(ctx.principal.displayName);
			const notices = [`✅ Cleared **${name}** from the out-of-stock list.`];
			const alertChannelId = deps.alertChannelId?.();
			if (deps.poster && alertChannelId) {
				try {
					await deps.poster.post(alertChannelId, {
						kind: "message",
						text: `**${name}** was cleared from out of stock by ${who}.`,
					});
				} catch {
					ctx.logger.warn(
						{
							event: "food.clear_alert_failed",
							channelId: alertChannelId,
							...actorLogFields(ctx.principal),
						},
						"could not post a food clear notification",
					);
					notices.push("Pixel couldn't post the channel notification.");
				}
			}

			return { reply: await onPanel(ctx.principal, () => notices) };
		}),

		action(ACTIONS.emptyWishlistConfirm, [], (ctx) => ({
			reply: emptyWishlistConfirmPanel(ctx.principal),
		})),

		action(ACTIONS.emptyWishlist, [snapshotArg], async (ctx) => {
			if (!isAdmin(ctx.principal)) {
				throw new UserFacingError("Only admins can empty the wishlist.");
			}

			usable();
			const snapshot = String(ctx.args.snapshot || "");
			if (snapshot !== wishlistSnapshot(deps.wishlist.wishlist())) {
				return {
					reply: emptyWishlistConfirmPanel(
						ctx.principal,
						"The wishlist changed. Confirm emptying it again.",
					),
				};
			}

			const count = deps.wishlist.wishlist().length;
			const emptied = deps.wishlist.emptyWishlist();

			if (!emptied) {
				return { reply: await onPanel(ctx.principal, () => ["The wishlist was already empty."]) };
			}

			ctx.logger.info(
				{
					event: "food.wishlist_emptied",
					count,
					...actorLogFields(ctx.principal),
				},
				"emptied the wishlist (admin)",
			);

			const who = escapeMarkdown(ctx.principal.displayName);
			const notices = [`✅ Emptied the wishlist (removed ${count} item${count === 1 ? "" : "s"}).`];
			const alertChannelId = deps.alertChannelId?.();
			if (deps.poster && alertChannelId) {
				try {
					await deps.poster.post(alertChannelId, {
						kind: "message",
						text: `The wishlist was emptied by ${who}.`,
					});
				} catch {
					ctx.logger.warn(
						{
							event: "food.empty_alert_failed",
							channelId: alertChannelId,
							...actorLogFields(ctx.principal),
						},
						"could not post a food empty notification",
					);
					notices.push("Pixel couldn't post the channel notification.");
				}
			}

			return { reply: await onPanel(ctx.principal, () => notices) };
		}),

		action(ACTIONS.emptyOutOfStockConfirm, [], (ctx) => ({
			reply: emptyOutOfStockConfirmPanel(ctx.principal),
		})),

		action(ACTIONS.emptyOutOfStock, [snapshotArg], async (ctx) => {
			if (!isAdmin(ctx.principal)) {
				throw new UserFacingError("Only admins can empty the out-of-stock list.");
			}

			usable();
			const snapshot = String(ctx.args.snapshot || "");
			if (snapshot !== outOfStockSnapshot(deps.wishlist.outOfStock())) {
				return {
					reply: emptyOutOfStockConfirmPanel(
						ctx.principal,
						"The out-of-stock list changed. Confirm emptying it again.",
					),
				};
			}

			const count = deps.wishlist.outOfStock().length;
			const emptied = deps.wishlist.emptyOutOfStock();

			if (!emptied) {
				return {
					reply: await onPanel(ctx.principal, () => ["The out-of-stock list was already empty."]),
				};
			}

			ctx.logger.info(
				{
					event: "food.out_of_stock_emptied",
					count,
					...actorLogFields(ctx.principal),
				},
				"emptied the out-of-stock list (admin)",
			);

			const who = escapeMarkdown(ctx.principal.displayName);
			const notices = [
				`✅ Emptied the out-of-stock list (removed ${count} item${count === 1 ? "" : "s"}).`,
			];
			const alertChannelId = deps.alertChannelId?.();
			if (deps.poster && alertChannelId) {
				try {
					await deps.poster.post(alertChannelId, {
						kind: "message",
						text: `The out-of-stock list was emptied by ${who}.`,
					});
				} catch {
					ctx.logger.warn(
						{
							event: "food.empty_alert_failed",
							channelId: alertChannelId,
							...actorLogFields(ctx.principal),
						},
						"could not post a food empty notification",
					);
					notices.push("Pixel couldn't post the channel notification.");
				}
			}

			return { reply: await onPanel(ctx.principal, () => notices) };
		}),

		action(ACTIONS.commentsPick, [pageArg], (ctx) => ({
			reply: commentsPickPanel(ctx.principal, Number(ctx.args.page ?? 0)),
		})),

		action(ACTIONS.commentsView, [itemArg], (ctx) => {
			const itemName = String(ctx.args.item || "").trim();
			if (!itemName) {
				return { reply: commentsPickPanel(ctx.principal, 0, "⚠️ Please choose an item.") };
			}
			return { reply: commentsViewPanel(ctx.principal, itemName) };
		}),

		action(ACTIONS.commentsAddForm, [itemArg], (ctx) => {
			const itemName = String(ctx.args.item || "").trim();
			if (!itemName) {
				throw new UserFacingError("Please choose an item.");
			}
			return { form: commentsAddForm(itemName) };
		}),

		action(
			ACTIONS.commentsAdd,
			[itemArg, { name: "text", description: "Comment text", type: "string", required: true }],
			async (ctx) => {
				if (!isAdmin(ctx.principal)) {
					throw new UserFacingError("Only admins can add comments.");
				}

				const itemName = String(ctx.args.item || "").trim();
				const text = String(ctx.args.text || "").trim();

				if (!itemName) {
					throw new UserFacingError("Please choose an item.");
				}
				if (!text) {
					throw new UserFacingError("Please provide comment text.");
				}

				usable();
				const by = { ref: actorRef(ctx.principal), name: ctx.principal.displayName };

				try {
					deps.wishlist.addComment(itemName, text, by, now());
				} catch (error) {
					throw new UserFacingError(
						error instanceof Error ? error.message : "Couldn't add the comment.",
					);
				}

				ctx.logger.info(
					{
						event: "food.comment_added",
						item: itemName,
						...actorLogFields(ctx.principal),
					},
					"added a comment to a wishlist item (admin)",
				);

				return {
					reply: commentsViewPanel(ctx.principal, itemName, "✅ Comment added."),
				};
			},
		),

		action(
			ACTIONS.commentsEditForm,
			[itemArg, { name: "index", description: "Comment index", type: "string", required: true }],
			(ctx) => {
				const itemName = String(ctx.args.item || "").trim();
				const index = Number.parseInt(String(ctx.args.index || ""), 10);

				if (!itemName || Number.isNaN(index)) {
					throw new UserFacingError("Invalid selection.");
				}

				usable();
				const item = deps.wishlist.find(itemName);
				if (!item?.comments || index < 0 || index >= item.comments.length) {
					throw new UserFacingError("That comment no longer exists.");
				}

				const comment = item.comments[index];
				if (!comment) {
					throw new UserFacingError("That comment no longer exists.");
				}

				return { form: commentsEditForm(itemName, index, comment.text) };
			},
		),

		action(
			ACTIONS.commentsEdit,
			[
				itemArg,
				{ name: "index", description: "Comment index", type: "string", required: true },
				{ name: "text", description: "New text", type: "string", required: true },
			],
			async (ctx) => {
				if (!isAdmin(ctx.principal)) {
					throw new UserFacingError("Only admins can edit comments.");
				}

				const itemName = String(ctx.args.item || "").trim();
				const index = Number.parseInt(String(ctx.args.index || ""), 10);
				const text = String(ctx.args.text || "").trim();

				if (!itemName || Number.isNaN(index)) {
					throw new UserFacingError("Invalid selection.");
				}
				if (!text) {
					throw new UserFacingError("Please provide comment text.");
				}

				usable();

				try {
					const edited = deps.wishlist.editComment(itemName, index, text);
					if (!edited) {
						throw new UserFacingError("That comment no longer exists.");
					}
				} catch (error) {
					throw new UserFacingError(
						error instanceof Error ? error.message : "Couldn't edit the comment.",
					);
				}

				ctx.logger.info(
					{
						event: "food.comment_edited",
						item: itemName,
						...actorLogFields(ctx.principal),
					},
					"edited a comment on a wishlist item (admin)",
				);

				return {
					reply: commentsViewPanel(ctx.principal, itemName, "✅ Comment edited."),
				};
			},
		),

		action(
			ACTIONS.commentsRemove,
			[itemArg, { name: "index", description: "Comment index", type: "string", required: true }],
			async (ctx) => {
				if (!isAdmin(ctx.principal)) {
					throw new UserFacingError("Only admins can remove comments.");
				}

				const itemName = String(ctx.args.item || "").trim();
				const index = Number.parseInt(String(ctx.args.index || ""), 10);

				if (!itemName || Number.isNaN(index)) {
					throw new UserFacingError("Invalid selection.");
				}

				usable();
				const removed = deps.wishlist.removeComment(itemName, index);

				if (!removed) {
					throw new UserFacingError("That comment no longer exists.");
				}

				ctx.logger.info(
					{
						event: "food.comment_removed",
						item: itemName,
						...actorLogFields(ctx.principal),
					},
					"removed a comment from a wishlist item (admin)",
				);

				return {
					reply: commentsViewPanel(ctx.principal, itemName, "✅ Comment removed."),
				};
			},
		),
	];

	return {
		name: "food",
		commands: [food],
		actions,
	};
}
