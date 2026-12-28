import { describe, expect, it } from "vitest";
import {
	findSimilar,
	findSoftMatch,
	similarityScore,
	softenPlaceName,
} from "../../../src/features/im-hungry/similar.ts";
import type { Place } from "../../../src/services/im-hungry.ts";

const place = (name: string, id = name.toLowerCase()): Place => ({
	id,
	name,
	addedBy: { ref: "discord:1", name: "A" },
	addedAt: new Date("2026-01-01T00:00:00Z"),
	voters: [{ ref: "discord:1", name: "A" }],
});

describe("softenPlaceName", () => {
	it("treats separators like spaces", () => {
		expect(softenPlaceName("Wok-to-Walk")).toBe("wok to walk");
		expect(softenPlaceName("Bagels_&_Beans")).toBe("bagels & beans");
		expect(softenPlaceName("  Cafe   Spot  ")).toBe("cafe spot");
	});
});

describe("similarityScore", () => {
	it("scores soft-equal names as 1", () => {
		expect(similarityScore("Wok to Walk", "Wok-to-Walk")).toBe(1);
	});

	it("scores close names high and unrelated low", () => {
		expect(similarityScore("Bagels Beans", "Bagels & Beans")).toBeGreaterThan(0.7);
		expect(similarityScore("Wok", "Pizza Hut")).toBeLessThan(0.5);
	});

	it("returns 0 for empty or oversized names", () => {
		expect(similarityScore("", "x")).toBe(0);
		expect(similarityScore("a".repeat(70), "b".repeat(70))).toBe(0);
	});

	it("scores a short name contained in a longer one", () => {
		expect(similarityScore("cafe", "cafe central")).toBeGreaterThan(0.3);
	});
});

describe("findSimilar", () => {
	it("returns close matches best first and skips exact ids by default", () => {
		const places = [place("Wok to Walk"), place("Wok Walk"), place("Pizza Hut")];
		const found = findSimilar("Wok to Walk", places);
		expect(found.map((p) => p.name)).toEqual(["Wok Walk"]);
		expect(found.map((p) => p.name)).not.toContain("Wok to Walk");
	});

	it("returns nothing for an empty typed name", () => {
		expect(findSimilar("   ", [place("Cafe")])).toEqual([]);
	});

	it("can include the exact id when asked", () => {
		const places = [place("Wok to Walk")];
		expect(findSimilar("wok to walk", places, { excludeExact: false }).map((p) => p.name)).toEqual([
			"Wok to Walk",
		]);
	});
});

describe("findSoftMatch", () => {
	it("joins punctuation-only duplicates", () => {
		const places = [place("Wok-to-Walk", "wok-to-walk")];
		expect(findSoftMatch("Wok to Walk", places)?.name).toBe("Wok-to-Walk");
	});

	it("returns undefined when several soft-match or none do", () => {
		expect(
			findSoftMatch("Wok.to.Walk", [place("Wok-to-Walk"), place("Wok to Walk")]),
		).toBeUndefined();
		expect(findSoftMatch("Nowhere", [place("Cafe")])).toBeUndefined();
		expect(findSoftMatch("   ", [place("Cafe")])).toBeUndefined();
	});
});
