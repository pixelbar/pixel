import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { UserFacingError } from "../core/errors.ts";
import type { Logger } from "../core/logger.ts";

/**
 * Places to eat near the hackerspace for `/im-hungry`, kept in `data/im-hungry.yaml`
 * (safe to delete to start fresh). Members add places and vote; the list is sorted
 * by votes. Distinct from `/food`, which is snacks stocked in the space.
 */

export type Person = {
	readonly ref: string;
	readonly name: string;
};

export type Place = {
	/** Normalized lowercase name for matching. */
	readonly id: string;
	/** The place name as shown to users. */
	readonly name: string;
	/** Optional short note (cuisine, tip, walking time). */
	readonly note?: string;
	/** Optional http(s) link (maps, menu, site). */
	readonly link?: string;
	/** Who first added this place. */
	readonly addedBy: Person;
	/** When it was added. */
	readonly addedAt: Date;
	/** People who voted for it (at least one; the adder is included). */
	readonly voters: readonly Person[];
};

const personSchema = z.strictObject({
	ref: z.string().min(1).max(64),
	name: z.string().max(100),
});

const placeSchema = z.strictObject({
	id: z.string().min(1).max(200),
	name: z.string().min(1).max(200),
	note: z.string().min(1).max(200).optional(),
	link: z.string().min(1).max(200).optional(),
	addedBy: personSchema,
	addedAt: z.iso.datetime(),
	voters: z.array(personSchema).min(1).max(200),
});

const fileSchema = z.strictObject({
	places: z.array(placeSchema).max(500).optional(),
});

const HEADER =
	"# Places to eat near the hackerspace. Managed with /im-hungry; safe to delete to start fresh.\n";

/** Normalize a place name for matching: lowercase, trim, collapse whitespace. */
export function normalizePlaceName(name: string): string {
	return name.toLowerCase().trim().replace(/\s+/g, " ");
}

export class ImHungryStore {
	readonly #file: string | undefined;
	readonly #logger: Logger;
	#places: Place[] = [];
	// Names can be reused. Invalidate pending empty-list confirmations after
	// every successful mutation and on restart, even for identical replacements.
	#revision = randomUUID();

	get revision(): string {
		return this.#revision;
	}

	/** Why the file can't be used, if it can't. */
	readonly problem: string | undefined;

	constructor(options: { file?: string; logger: Logger }) {
		this.#file = options.file;
		this.#logger = options.logger.child({ component: "im-hungry" });
		this.problem = this.#load();
	}

	/** All places, unsorted. */
	places(): readonly Place[] {
		return this.#places;
	}

	/**
	 * Places sorted by vote count (highest first), then name. Ties on votes
	 * break alphabetically so the order is stable.
	 */
	ranked(): readonly Place[] {
		return [...this.#places].sort((a, b) => {
			const byVotes = b.voters.length - a.voters.length;
			if (byVotes !== 0) return byVotes;
			return a.name.localeCompare(b.name, "en");
		});
	}

	/** Find a place by normalized name. */
	find(placeName: string): Place | undefined {
		const normalized = normalizePlaceName(placeName);
		return this.#places.find((place) => place.id === normalized);
	}

	/**
	 * Add a place. The adder is the first voter. Throws if the name is empty or
	 * a place with the same normalized name already exists (call {@link vote} to
	 * join that one instead).
	 */
	add(
		placeName: string,
		by: Person,
		now: Date,
		extras: { note?: string; link?: string } = {},
	): Place {
		this.#writable();
		const trimmed = placeName.trim();
		const normalized = normalizePlaceName(trimmed);
		if (!normalized) throw new Error("place name cannot be empty");

		if (this.find(trimmed)) {
			throw new Error(`place ${trimmed} is already on the list`);
		}

		const note = extras.note?.trim() || undefined;
		const link = extras.link?.trim() || undefined;
		const place: Place = {
			id: normalized,
			name: trimmed,
			...(note ? { note } : {}),
			...(link ? { link } : {}),
			addedBy: by,
			addedAt: now,
			voters: [by],
		};
		this.#save([...this.#places, place]);
		return place;
	}

	/**
	 * Add a vote. No-op (returns the place) if they already voted. Throws if the
	 * place isn't on the list.
	 */
	vote(placeName: string, by: Person): Place {
		this.#writable();
		const existing = this.find(placeName);
		if (!existing) throw new Error(`place ${placeName} is not on the list`);

		if (existing.voters.some((v) => v.ref === by.ref)) {
			return existing;
		}

		const updated: Place = {
			...existing,
			voters: [...existing.voters, by],
		};
		this.#save(this.#places.map((place) => (place.id === existing.id ? updated : place)));
		return updated;
	}

	/**
	 * Remove a vote. If they're the last voter, removes the place. Returns whether
	 * a vote was removed and whether the place remains.
	 */
	unvote(placeName: string, by: string): { removed: boolean; placeRemains: boolean } {
		this.#writable();
		const existing = this.find(placeName);
		if (!existing) return { removed: false, placeRemains: false };

		const hadVote = existing.voters.some((v) => v.ref === by);
		if (!hadVote) return { removed: false, placeRemains: true };

		const remaining = existing.voters.filter((v) => v.ref !== by);
		if (remaining.length === 0) {
			this.#save(this.#places.filter((place) => place.id !== existing.id));
			return { removed: true, placeRemains: false };
		}

		const updated: Place = { ...existing, voters: remaining };
		this.#save(this.#places.map((place) => (place.id === existing.id ? updated : place)));
		return { removed: true, placeRemains: true };
	}

	/** Remove a place entirely (admin action). */
	remove(placeName: string): boolean {
		this.#writable();
		const existing = this.find(placeName);
		if (!existing) return false;
		this.#save(this.#places.filter((place) => place.id !== existing.id));
		return true;
	}

	/** Empty the entire list (admin action). */
	empty(): boolean {
		this.#writable();
		if (this.#places.length === 0) return false;
		this.#save([]);
		return true;
	}

	#writable(): void {
		if (this.problem) {
			throw new Error(
				"The places file is invalid, so it can't be changed until an admin fixes it. See the logs.",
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
		this.#places = (result.data.places ?? []).map((place) => ({
			...place,
			addedAt: new Date(place.addedAt),
		}));
		return undefined;
	}

	#broken(problem: string): string {
		this.#logger.error(
			{ event: "im_hungry.unreadable" },
			`${problem}; places can't be changed until it's fixed`,
		);
		return problem;
	}

	#save(places: Place[]): void {
		const data =
			places.length > 0
				? {
						places: places.map((place) => ({
							...place,
							addedAt: place.addedAt.toISOString(),
						})),
					}
				: {};
		// A file outside the loader's limits makes the whole list unreadable on restart.
		// Check the serialized shape before changing either disk or memory.
		if (!fileSchema.safeParse(data).success) {
			throw new UserFacingError(
				"Cannot save this change. Check the place details and limits (500 places, 200 votes per place).",
			);
		}
		if (this.#file) {
			try {
				mkdirSync(dirname(this.#file), { recursive: true });
				const temp = `${this.#file}.tmp`;
				writeFileSync(temp, HEADER + stringify(data));
				renameSync(temp, this.#file);
			} catch (error) {
				this.#logger.error(
					{ event: "im_hungry.save_failed", err: error },
					"couldn't save the places list",
				);
				throw new Error("Couldn't save the places list, so nothing was changed.");
			}
		}
		this.#places = places;
		this.#revision = randomUUID();
	}
}
