import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import type { Logger } from "../core/logger.ts";

/**
 * Food lists for `/food`, kept in `data/food-wishlist.yaml` (safe to delete to
 * start fresh). Two separate lists in one file:
 * - **Wishlist**: snacks and food members would like the hackerspace to stock
 *   (“I want X”), each with who requested it.
 * - **Out of stock**: things we stock that we ran out of, each with who reported it.
 * Reporting out of stock never reads or writes the wishlist, and vice versa.
 */

export type Comment = {
	/** The comment text (at most 250 characters). */
	readonly text: string;
	/** Who wrote this comment. */
	readonly author: { ref: string; name: string };
	/** When it was added. */
	readonly addedAt: Date;
};

export type WishlistItem = {
	/** Normalized lowercase item name for matching. */
	readonly id: string;
	/** The item name as shown to users. */
	readonly name: string;
	/** People who requested this item, by their platform ref ("discord:<id>") and display name. */
	readonly requesters: readonly { ref: string; name: string }[];
	/** Admin comments on this item (optional). */
	readonly comments?: readonly Comment[];
};

export type OutOfStockItem = {
	/** The item name. */
	readonly name: string;
	/** Who reported it out of stock. */
	readonly reportedBy: { ref: string; name: string };
	/** When it was reported. */
	readonly reportedAt: Date;
};

const requesterSchema = z.strictObject({
	ref: z.string().min(1).max(64),
	name: z.string().max(100),
});

const commentSchema = z.strictObject({
	text: z.string().min(1).max(250),
	author: requesterSchema,
	addedAt: z.iso.datetime(),
});

const wishlistItemSchema = z.strictObject({
	id: z.string().min(1).max(200),
	name: z.string().min(1).max(200),
	requesters: z.array(requesterSchema).min(1).max(100),
	comments: z.array(commentSchema).max(50).optional(),
});

const outOfStockSchema = z.strictObject({
	name: z.string().min(1).max(200),
	reportedBy: requesterSchema,
	reportedAt: z.iso.datetime(),
});

const fileSchema = z.strictObject({
	wishlist: z.array(wishlistItemSchema).max(500).optional(),
	outOfStock: z.array(outOfStockSchema).max(500).optional(),
});

const HEADER =
	"# Food wishlist for the hackerspace. Managed with /food; safe to delete to start fresh.\n";

/** Normalize an item name for matching: lowercase, trim, collapse whitespace. */
export function normalizeItemName(name: string): string {
	return name.toLowerCase().trim().replace(/\s+/g, " ");
}

export class FoodWishlistStore {
	readonly #file: string | undefined;
	readonly #logger: Logger;
	#wishlist: WishlistItem[] = [];
	#outOfStock: OutOfStockItem[] = [];
	/** Why the file can't be used, if it can't. */
	readonly problem: string | undefined;

	constructor(options: { file?: string; logger: Logger }) {
		this.#file = options.file;
		this.#logger = options.logger.child({ component: "food" });
		this.problem = this.#load();
	}

	/** All wishlist items. */
	wishlist(): readonly WishlistItem[] {
		return this.#wishlist;
	}

	/** All out-of-stock items. */
	outOfStock(): readonly OutOfStockItem[] {
		return this.#outOfStock;
	}

	/** Find a wishlist item by normalized name. */
	find(itemName: string): WishlistItem | undefined {
		const normalized = normalizeItemName(itemName);
		return this.#wishlist.find((item) => item.id === normalized);
	}

	/**
	 * Add or merge a request. If the item exists, adds the requester if they haven't
	 * already requested it. Returns the item after the change.
	 */
	request(itemName: string, by: { ref: string; name: string }): WishlistItem {
		this.#writable();
		const normalized = normalizeItemName(itemName);
		if (!normalized) throw new Error("item name cannot be empty");

		const existing = this.find(itemName);
		if (existing) {
			// Already requested by this person?
			if (existing.requesters.some((r) => r.ref === by.ref)) {
				return existing;
			}
			// Add them to the requesters
			const updated: WishlistItem = {
				...existing,
				requesters: [...existing.requesters, by],
			};
			this.#save(
				this.#wishlist.map((item) => (item.id === normalized ? updated : item)),
				this.#outOfStock,
			);
			return updated;
		}

		// New item
		const newItem: WishlistItem = {
			id: normalized,
			name: itemName.trim(),
			requesters: [by],
		};
		this.#save([...this.#wishlist, newItem], this.#outOfStock);
		return newItem;
	}

	/**
	 * Remove a requester from an item. If they're the last requester, removes the item
	 * entirely. Returns whether the item still exists.
	 */
	removeRequest(itemName: string, by: string): { removed: boolean; itemRemains: boolean } {
		this.#writable();
		const existing = this.find(itemName);
		if (!existing) return { removed: false, itemRemains: false };

		const hadRequester = existing.requesters.some((r) => r.ref === by);
		if (!hadRequester) return { removed: false, itemRemains: true };

		const remaining = existing.requesters.filter((r) => r.ref !== by);
		if (remaining.length === 0) {
			// Last requester: remove the item
			this.#save(
				this.#wishlist.filter((item) => item.id !== existing.id),
				this.#outOfStock,
			);
			return { removed: true, itemRemains: false };
		}

		// Update the requesters
		const updated: WishlistItem = { ...existing, requesters: remaining };
		this.#save(
			this.#wishlist.map((item) => (item.id === existing.id ? updated : item)),
			this.#outOfStock,
		);
		return { removed: true, itemRemains: true };
	}

	/**
	 * Remove an item entirely (admin action).
	 */
	removeItem(itemName: string): boolean {
		this.#writable();
		const existing = this.find(itemName);
		if (!existing) return false;

		this.#save(
			this.#wishlist.filter((item) => item.id !== existing.id),
			this.#outOfStock,
		);
		return true;
	}

	/**
	 * Report an item as out of stock. Does not look at or change the wishlist.
	 */
	reportOutOfStock(itemName: string, by: { ref: string; name: string }, now: Date): OutOfStockItem {
		this.#writable();
		const trimmed = itemName.trim();
		if (!trimmed) throw new Error("item name cannot be empty");

		// Check if already reported
		const existing = this.#outOfStock.find(
			(item) => normalizeItemName(item.name) === normalizeItemName(trimmed),
		);
		if (existing) return existing;

		const newItem: OutOfStockItem = {
			name: trimmed,
			reportedBy: by,
			reportedAt: now,
		};
		this.#save(this.#wishlist, [...this.#outOfStock, newItem]);
		return newItem;
	}

	/**
	 * Clear an item from the out-of-stock list.
	 * Access (own report vs admin) is decided by the feature, not here.
	 */
	clearOutOfStock(itemName: string): boolean {
		this.#writable();
		const normalized = normalizeItemName(itemName);
		const existing = this.#outOfStock.find((item) => normalizeItemName(item.name) === normalized);
		if (!existing) return false;

		this.#save(
			this.#wishlist,
			this.#outOfStock.filter((item) => normalizeItemName(item.name) !== normalized),
		);
		return true;
	}

	/**
	 * Empty the entire wishlist (admin action).
	 */
	emptyWishlist(): boolean {
		this.#writable();
		if (this.#wishlist.length === 0) return false;
		this.#save([], this.#outOfStock);
		return true;
	}

	/**
	 * Empty the entire out-of-stock list (admin action).
	 */
	emptyOutOfStock(): boolean {
		this.#writable();
		if (this.#outOfStock.length === 0) return false;
		this.#save(this.#wishlist, []);
		return true;
	}

	/**
	 * Add a comment to a wishlist item (admin action).
	 */
	addComment(
		itemName: string,
		text: string,
		by: { ref: string; name: string },
		now: Date,
	): Comment {
		this.#writable();
		const trimmed = text.trim();
		if (!trimmed) throw new Error("comment text cannot be empty");
		if (trimmed.length > 250) throw new Error("comment text cannot exceed 250 characters");

		const existing = this.find(itemName);
		if (!existing) throw new Error(`item ${itemName} is not on the wishlist`);

		const comment: Comment = {
			text: trimmed,
			author: by,
			addedAt: now,
		};

		const updated: WishlistItem = {
			...existing,
			comments: [...(existing.comments ?? []), comment],
		};

		this.#save(
			this.#wishlist.map((item) => (item.id === existing.id ? updated : item)),
			this.#outOfStock,
		);

		return comment;
	}

	/**
	 * Edit a comment on a wishlist item (admin action).
	 */
	editComment(itemName: string, commentIndex: number, newText: string): boolean {
		this.#writable();
		const trimmed = newText.trim();
		if (!trimmed) throw new Error("comment text cannot be empty");
		if (trimmed.length > 250) throw new Error("comment text cannot exceed 250 characters");

		const existing = this.find(itemName);
		if (!existing?.comments || commentIndex < 0 || commentIndex >= existing.comments.length) {
			return false;
		}

		const updatedComments = [...existing.comments];
		const comment = updatedComments[commentIndex];
		if (!comment) return false;

		updatedComments[commentIndex] = {
			...comment,
			text: trimmed,
		};

		const updated: WishlistItem = {
			...existing,
			comments: updatedComments,
		};

		this.#save(
			this.#wishlist.map((item) => (item.id === existing.id ? updated : item)),
			this.#outOfStock,
		);

		return true;
	}

	/**
	 * Remove a comment from a wishlist item (admin action).
	 */
	removeComment(itemName: string, commentIndex: number): boolean {
		this.#writable();
		const existing = this.find(itemName);
		if (!existing?.comments || commentIndex < 0 || commentIndex >= existing.comments.length) {
			return false;
		}

		const updatedComments = existing.comments.filter((_, i) => i !== commentIndex);

		const updated: WishlistItem = {
			...existing,
			comments: updatedComments.length > 0 ? updatedComments : undefined,
		};

		this.#save(
			this.#wishlist.map((item) => (item.id === existing.id ? updated : item)),
			this.#outOfStock,
		);

		return true;
	}

	#writable(): void {
		if (this.problem) {
			throw new Error(
				"The food wishlist file is invalid, so it can't be changed until an admin fixes it. See the logs.",
			);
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
		const result = fileSchema.safeParse(data ?? {});
		if (!result.success) {
			const where = result.error.issues
				.slice(0, 5)
				.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
				.join("; ");
			return this.#broken(`${this.#file} is invalid: ${where}`);
		}
		this.#wishlist = (result.data.wishlist ?? []).map((item) => ({
			...item,
			comments: item.comments?.map((c) => ({
				...c,
				addedAt: new Date(c.addedAt),
			})),
		}));
		this.#outOfStock = (result.data.outOfStock ?? []).map((item) => ({
			...item,
			reportedAt: new Date(item.reportedAt),
		}));
		return undefined;
	}

	#broken(problem: string): string {
		this.#logger.error(
			{ event: "food.wishlist_unreadable" },
			`${problem}; the wishlist can't be changed until it's fixed`,
		);
		return problem;
	}

	#save(wishlist: WishlistItem[], outOfStock: OutOfStockItem[]): void {
		if (this.#file) {
			try {
				mkdirSync(dirname(this.#file), { recursive: true });
				const temp = `${this.#file}.tmp`;
				const data = {
					...(wishlist.length > 0
						? {
								wishlist: wishlist.map((item) => ({
									...item,
									...(item.comments && item.comments.length > 0
										? {
												comments: item.comments.map((c) => ({
													...c,
													addedAt: c.addedAt.toISOString(),
												})),
											}
										: {}),
								})),
							}
						: {}),
					...(outOfStock.length > 0
						? {
								outOfStock: outOfStock.map((item) => ({
									...item,
									reportedAt: item.reportedAt.toISOString(),
								})),
							}
						: {}),
				};
				writeFileSync(temp, HEADER + stringify(data));
				renameSync(temp, this.#file);
			} catch (error) {
				this.#logger.error(
					{ event: "food.wishlist_save_failed", err: error },
					"couldn't save the food wishlist",
				);
				throw new Error("Couldn't save the food wishlist, so nothing was changed.");
			}
		}
		this.#wishlist = wishlist;
		this.#outOfStock = outOfStock;
	}
}
