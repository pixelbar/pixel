import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { silentLogger } from "../../src/core/logger.ts";
import { ImHungryStore, normalizePlaceName } from "../../src/services/im-hungry.ts";

describe("normalizePlaceName", () => {
	it("normalizes to lowercase, trims and collapses spaces", () => {
		expect(normalizePlaceName("  Wok   to Walk  ")).toBe("wok to walk");
	});
});

describe("ImHungryStore", () => {
	const NOW = new Date("2026-12-28T12:00:00Z");
	const alice = { ref: "discord:100000000000000001", name: "Alice" };
	const bob = { ref: "discord:100000000000000002", name: "Bob" };
	const charlie = { ref: "discord:100000000000000003", name: "Charlie" };

	function setup(file?: string) {
		return new ImHungryStore({ logger: silentLogger, ...(file ? { file } : {}) });
	}

	it("keeps a full list readable when a place or vote exceeds the load limits", () => {
		const file = join(mkdtempSync(join(tmpdir(), "hungry-")), "places.yaml");
		const voters = Array.from({ length: 200 }, (_, i) => ({ ref: `discord:${i}`, name: "Member" }));
		const places = Array.from({ length: 500 }, (_, i) => ({
			id: String(i),
			name: String(i),
			addedAt: NOW.toISOString(),
			addedBy: alice,
			voters: i === 0 ? [alice, ...voters.slice(1)] : [alice],
		}));
		const original = JSON.stringify({ places });
		writeFileSync(file, original);
		const store = setup(file);
		expect(store.problem).toBeUndefined();
		expect(() => store.add("Extra", bob, NOW)).toThrow(/500 places/);
		expect(() => store.vote("0", bob)).toThrow(/200 votes/);
		expect(store.places()).toHaveLength(500);
		expect(store.find("0")?.voters).toHaveLength(200);
		expect(readFileSync(file, "utf8")).toBe(original);
	});

	describe("add and vote", () => {
		it("adds a place with the adder as the first voter", () => {
			const store = setup();
			const place = store.add("Wok to Walk", alice, NOW, {
				note: "Thai · 5 min",
				link: "https://maps.example/wok",
			});

			expect(place.name).toBe("Wok to Walk");
			expect(place.note).toBe("Thai · 5 min");
			expect(place.link).toBe("https://maps.example/wok");
			expect(place.addedBy).toEqual(alice);
			expect(place.voters).toEqual([alice]);
			expect(store.places()).toHaveLength(1);
		});

		it("rejects a duplicate normalized name", () => {
			const store = setup();
			store.add("Wok to Walk", alice, NOW);
			expect(() => store.add("wok to walk", bob, NOW)).toThrow(/already on the list/);
		});

		it("rejects an empty name", () => {
			const store = setup();
			expect(() => store.add("   ", alice, NOW)).toThrow(/empty/);
		});

		it("adds a vote without duplicating", () => {
			const store = setup();
			store.add("Bagels & Beans", alice, NOW);
			const place = store.vote("bagels & beans", bob);
			expect(place.voters).toEqual([alice, bob]);
			expect(store.vote("Bagels & Beans", bob).voters).toHaveLength(2);
		});

		it("throws when voting for a missing place", () => {
			const store = setup();
			expect(() => store.vote("Nowhere", alice)).toThrow(/not on the list/);
		});
	});

	describe("ranked", () => {
		it("sorts by votes descending, then name", () => {
			const store = setup();
			store.add("Zebra Cafe", alice, NOW);
			store.add("Alpha Bites", bob, NOW);
			store.vote("Zebra Cafe", bob);
			store.vote("Zebra Cafe", charlie);
			store.add("Beta Bowl", charlie, NOW);
			store.vote("Beta Bowl", alice);

			expect(store.ranked().map((p) => p.name)).toEqual(["Zebra Cafe", "Beta Bowl", "Alpha Bites"]);
		});
	});

	describe("unvote and remove", () => {
		it("removes a vote and keeps the place when others remain", () => {
			const store = setup();
			store.add("Sushi Spot", alice, NOW);
			store.vote("Sushi Spot", bob);
			const result = store.unvote("Sushi Spot", alice.ref);
			expect(result).toEqual({ removed: true, placeRemains: true });
			expect(store.find("Sushi Spot")?.voters).toEqual([bob]);
		});

		it("removes the place when the last vote goes", () => {
			const store = setup();
			store.add("Solo Snack", alice, NOW);
			expect(store.unvote("Solo Snack", alice.ref)).toEqual({
				removed: true,
				placeRemains: false,
			});
			expect(store.places()).toHaveLength(0);
		});

		it("no-ops when the person never voted", () => {
			const store = setup();
			store.add("Kept Place", alice, NOW);
			expect(store.unvote("Kept Place", bob.ref)).toEqual({
				removed: false,
				placeRemains: true,
			});
		});

		it("no-ops when the place is missing", () => {
			const store = setup();
			expect(store.unvote("Missing", alice.ref)).toEqual({
				removed: false,
				placeRemains: false,
			});
		});

		it("removes any place as admin", () => {
			const store = setup();
			store.add("Gone", alice, NOW);
			store.vote("Gone", bob);
			expect(store.remove("gone")).toBe(true);
			expect(store.places()).toHaveLength(0);
			expect(store.remove("gone")).toBe(false);
		});

		it("empties the list", () => {
			const store = setup();
			store.add("A", alice, NOW);
			store.add("B", bob, NOW);
			expect(store.empty()).toBe(true);
			expect(store.places()).toHaveLength(0);
			expect(store.empty()).toBe(false);
		});
	});

	describe("persistence", () => {
		it("round-trips through a YAML file", () => {
			const dir = mkdtempSync(join(tmpdir(), "im-hungry-"));
			const file = join(dir, "im-hungry.yaml");
			const store = setup(file);
			store.add("Round Trip", alice, NOW, { note: "pizza", link: "https://example.com" });
			store.vote("Round Trip", bob);

			const reloaded = setup(file);
			expect(reloaded.problem).toBeUndefined();
			const place = reloaded.find("Round Trip");
			expect(place?.note).toBe("pizza");
			expect(place?.link).toBe("https://example.com");
			expect(place?.voters).toHaveLength(2);
			expect(place?.addedAt.toISOString()).toBe(NOW.toISOString());
			expect(readFileSync(file, "utf8")).toContain("safe to delete");
		});

		it("marks an invalid file as unreadable and refuses writes", () => {
			const dir = mkdtempSync(join(tmpdir(), "im-hungry-"));
			const file = join(dir, "im-hungry.yaml");
			writeFileSync(file, "places: not-a-list\n");
			const store = setup(file);
			expect(store.problem).toMatch(/invalid/);
			expect(() => store.add("Nope", alice, NOW)).toThrow(/invalid/);
		});

		it("treats a missing file as empty", () => {
			const dir = mkdtempSync(join(tmpdir(), "im-hungry-"));
			const store = setup(join(dir, "missing.yaml"));
			expect(store.problem).toBeUndefined();
			expect(store.places()).toHaveLength(0);
		});

		it("marks a directory path as unreadable", () => {
			const dir = mkdtempSync(join(tmpdir(), "im-hungry-"));
			const asDir = join(dir, "im-hungry.yaml");
			mkdirSync(asDir);
			const store = setup(asDir);
			expect(store.problem).toMatch(/cannot read .* \(EISDIR\)/);
		});

		it("marks broken YAML syntax as unreadable", () => {
			const dir = mkdtempSync(join(tmpdir(), "im-hungry-"));
			const file = join(dir, "im-hungry.yaml");
			writeFileSync(file, "places: [\n");
			const store = setup(file);
			expect(store.problem).toMatch(/not valid YAML/);
		});

		it("leaves everything as it was when saving fails", () => {
			const dir = mkdtempSync(join(tmpdir(), "im-hungry-"));
			const file = join(dir, "data", "im-hungry.yaml");
			const store = setup(file);
			// A file where the data directory should be, so nothing can be written under it.
			writeFileSync(join(dir, "data"), "");
			expect(() => store.add("Nope", alice, NOW)).toThrow(/Couldn't save/);
			expect(store.places()).toHaveLength(0);
		});
	});
});
