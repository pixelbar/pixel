import { normalizePlaceName, type Place } from "../../services/im-hungry.ts";

/**
 * Soften a name for similarity: turn common separators into spaces, then the
 * same normalize as exact matching. So "Wok-to-Walk" and "Wok to Walk" compare
 * equal.
 */
export function softenPlaceName(name: string): string {
	return normalizePlaceName(name.replace(/[-_./·]+/g, " "));
}

/** Levenshtein distance for short strings (place names). */
function levenshtein(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 0) return b.length;
	if (b.length === 0) return a.length;
	const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	const curr = new Array<number>(b.length + 1);
	for (let i = 1; i <= a.length; i++) {
		curr[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
		}
		for (let j = 0; j <= b.length; j++) prev[j] = curr[j] ?? 0;
	}
	return prev[b.length] ?? 0;
}

/**
 * How alike two place names are, from 0 to 1. Soft-equal names score 1 even when
 * punctuation differs.
 */
export function similarityScore(a: string, b: string): number {
	const sa = softenPlaceName(a);
	const sb = softenPlaceName(b);
	if (!sa || !sb) return 0;
	if (sa === sb) return 1;

	const shorter = sa.length <= sb.length ? sa : sb;
	const longer = sa.length <= sb.length ? sb : sa;
	if (shorter.length >= 4 && longer.includes(shorter)) {
		return shorter.length / longer.length;
	}

	const maxLen = Math.max(sa.length, sb.length);
	if (maxLen === 0 || maxLen > 64) return 0;
	return 1 - levenshtein(sa, sb) / maxLen;
}

export type SimilarOptions = {
	/** Inclusive floor; default 0.72. */
	minScore?: number;
	/** Cap on how many to return; default 10. */
	limit?: number;
	/**
	 * When true (default), skip a place whose normalized id equals the typed
	 * name — those are exact matches, handled separately.
	 */
	excludeExact?: boolean;
};

/**
 * Places that look like `typed`, best first. Soft-equal names (punctuation only)
 * score 1 and come first. Exact normalized matches are left out by default.
 */
export function findSimilar(
	typed: string,
	places: readonly Place[],
	options: SimilarOptions = {},
): Place[] {
	const minScore = options.minScore ?? 0.72;
	const limit = options.limit ?? 10;
	const excludeExact = options.excludeExact ?? true;
	const exact = normalizePlaceName(typed);
	if (!exact) return [];

	return places
		.map((place) => ({ place, score: similarityScore(typed, place.name) }))
		.filter(({ place, score }) => score >= minScore && !(excludeExact && place.id === exact))
		.sort((a, b) => b.score - a.score || a.place.name.localeCompare(b.place.name, "en"))
		.slice(0, limit)
		.map(({ place }) => place);
}

/**
 * The one place that matches after softening punctuation, if there is exactly
 * one. Used so "Wok to Walk" joins "Wok-to-Walk" without a confirm step.
 */
export function findSoftMatch(typed: string, places: readonly Place[]): Place | undefined {
	const soft = softenPlaceName(typed);
	if (!soft) return undefined;
	const matches = places.filter((place) => softenPlaceName(place.name) === soft);
	return matches.length === 1 ? matches[0] : undefined;
}
