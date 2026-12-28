import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { actorRef, type Principal } from "../../../src/core/access.ts";
import type { Args } from "../../../src/core/command.ts";
import { silentLogger } from "../../../src/core/logger.ts";
import type { Reply } from "../../../src/core/reply.ts";
import type { ActionResult, Control } from "../../../src/core/ui.ts";
import { createImHungryFeature, parseOptionalLink } from "../../../src/features/im-hungry/index.ts";
import { ImHungryStore } from "../../../src/services/im-hungry.ts";
import { IDS, plain, principal } from "../../../src/testing/fixtures.ts";

const NOW = new Date("2026-12-28T12:00:00Z");
const alice = principal("member", { userId: IDS.member, displayName: "Alice" });
const bob = principal("friend", { userId: IDS.friend, displayName: "Bob" });
const admin = principal("admin", { userId: IDS.admin, displayName: "Admin" });

function setup(options: { now?: () => Date; file?: string } = {}) {
	const store = new ImHungryStore({
		logger: silentLogger,
		...(options.file ? { file: options.file } : {}),
	});
	const feature = createImHungryFeature({
		store,
		logger: silentLogger,
		now: options.now ?? (() => NOW),
	});
	const command = plain(feature.commands?.[0]);

	const context = (args: Args, who: Principal) => ({
		args,
		users: {},
		channels: {},
		principal: who,
		logger: silentLogger,
		availableCommands: [],
	});

	const run = async (args: Args, who: Principal) =>
		command.handler(context(args, who)) as Promise<Reply>;

	const act = (action: string, args: Args, who: Principal) => {
		const actionHandler = feature.actions?.find((a) => a.name === action);
		if (!actionHandler) throw new Error(`no action ${action}`);
		return actionHandler.handler(context(args, who));
	};

	return { store, feature, run, act };
}

const main = (reply: Reply) => reply.embeds?.[0]?.description ?? "";
const placesSection = (reply: Reply) => reply.embeds?.[1]?.description ?? "";
const controlsOf = (reply: Reply): Control[] => (reply.controls ?? []).flat();
const labels = (reply: Reply) =>
	controlsOf(reply).map((c) => (c.kind === "select" ? `[${c.placeholder}]` : c.label));
const select = (reply: Reply, placeholder: string) => {
	const found = controlsOf(reply).find(
		(c): c is Extract<Control, { kind: "select" }> =>
			c.kind === "select" && c.placeholder === placeholder,
	);
	if (!found) throw new Error(`no select ${placeholder}`);
	return found;
};
const replyOf = (result: ActionResult): Reply => {
	if (!("reply" in result)) throw new Error("Expected reply");
	return result.reply;
};

describe("parseOptionalLink", () => {
	it("accepts empty as undefined", () => {
		expect(parseOptionalLink("")).toBeUndefined();
		expect(parseOptionalLink("  ")).toBeUndefined();
	});

	it("accepts http and https", () => {
		expect(parseOptionalLink("https://maps.example/p")).toBe("https://maps.example/p");
		expect(parseOptionalLink("http://example.com")).toBe("http://example.com");
	});

	it("rejects non-http schemes and garbage", () => {
		expect(() => parseOptionalLink("ftp://x")).toThrow(/http/);
		expect(() => parseOptionalLink("not a url")).toThrow(/valid URL/);
	});
});

describe("/im-hungry", () => {
	it("offers guests a link-free form and checks free text on both paths", async () => {
		const { act, feature, store } = setup();
		const guest = principal("guest", { userId: IDS.guest });
		expect(feature.commands?.[0]?.access).toEqual({ minTier: "guest", restriction: "im-hungry" });
		const result = await act("im-hungry.add-form", {}, guest);
		if (!("form" in result)) throw new Error("expected form");
		expect(result.form.fields.map((f) => f.name)).toEqual(["name", "note"]);
		expect(result.form.submit.action).toBe("im-hungry.suggest");
		for (const action of ["im-hungry.suggest", "im-hungry.suggest-new"]) {
			for (const args of [
				{ name: "https://example.com" },
				{ name: "Cafe", note: "visit example.com" },
			]) {
				expect(main(replyOf(await act(action, args, guest)))).toContain("Only friends");
			}
		}
		expect(store.places()).toHaveLength(0);
		await act("im-hungry.suggest", { name: "Bagels & Beans" }, guest);
		const similar = replyOf(await act("im-hungry.suggest", { name: "Bagels Beans" }, guest));
		expect(JSON.stringify(similar.controls)).toContain("im-hungry.suggest-new");
	});
	it("shows an empty list and member controls", async () => {
		const { run } = setup();
		const reply = await run({}, alice);

		expect(main(reply)).toContain("Good places to eat near the hackerspace");
		expect(main(reply)).toContain("/food");
		expect(placesSection(reply)).toContain("No places yet");
		expect(reply.private).toBe(true);
		expect(labels(reply)).toEqual(["Add a place", "Remove my vote…", "Refresh"]);
	});

	it("adds a place with optional note and link, and auto-votes", async () => {
		const { act, store } = setup();
		const reply = replyOf(
			await act(
				"im-hungry.add",
				{
					name: "Wok to Walk",
					note: "Thai · 5 min",
					link: "https://maps.example/wok",
				},
				alice,
			),
		);

		expect(main(reply)).toContain("Added **Wok to Walk**");
		expect(placesSection(reply)).toContain("Wok to Walk");
		expect(placesSection(reply)).toContain("1 vote");
		expect(placesSection(reply)).toContain("you voted");
		expect(placesSection(reply)).toContain("Thai · 5 min");
		expect(placesSection(reply)).toContain("https://maps.example/wok");
		expect(store.places()).toHaveLength(1);
	});

	it("rejects a bad link on add", async () => {
		const { act } = setup();
		const reply = replyOf(
			await act("im-hungry.add", { name: "Cafe", link: "javascript:alert(1)" }, alice),
		);
		expect(main(reply)).toContain("http:// or https://");
	});

	it("sorts places by votes, then name", async () => {
		const { run, store } = setup();
		store.add("Zebra", { ref: actorRef(alice), name: "Alice" }, NOW);
		store.add("Alpha", { ref: actorRef(bob), name: "Bob" }, NOW);
		store.vote("Zebra", { ref: actorRef(bob), name: "Bob" });

		const reply = await run({}, alice);
		const text = placesSection(reply);
		expect(text.indexOf("Zebra")).toBeLessThan(text.indexOf("Alpha"));
		expect(text).toMatch(/Zebra.*2 votes/s);
	});

	it("lets a member vote from the select", async () => {
		const { act, store } = setup();
		store.add("Pizza Place", { ref: actorRef(bob), name: "Bob" }, NOW);

		const reply = replyOf(await act("im-hungry.vote", { name: "pizza place" }, alice));
		expect(main(reply)).toContain("Voted for **Pizza Place**");
		expect(store.find("Pizza Place")?.voters).toHaveLength(2);
	});

	it("soft-matches punctuation and votes instead of duplicating", async () => {
		const { act, store } = setup();
		store.add("Wok-to-Walk", { ref: actorRef(bob), name: "Bob" }, NOW);

		const reply = replyOf(await act("im-hungry.add", { name: "Wok to Walk" }, alice));
		expect(main(reply)).toContain("already on the list");
		expect(store.places()).toHaveLength(1);
		expect(store.find("Wok-to-Walk")?.voters).toHaveLength(2);
	});

	it("offers similar places before adding a near-duplicate", async () => {
		const { act, store } = setup();
		store.add("Bagels & Beans", { ref: actorRef(bob), name: "Bob" }, NOW);

		const result = await act("im-hungry.add", { name: "Bagels Beans" }, alice);
		const reply = replyOf(result);
		expect(reply.embeds?.[0]?.title).toBe("Similar place on the list");
		expect(main(reply)).toContain("Bagels & Beans");
		expect(store.places()).toHaveLength(1);

		const forced = replyOf(await act("im-hungry.add-new", { name: "Bagels Beans" }, alice));
		expect(main(forced)).toContain("Added **Bagels Beans**");
		expect(store.places()).toHaveLength(2);
	});

	it("clears own votes with confirmation, removing the place when last", async () => {
		const { act, store } = setup();
		store.add("Solo", { ref: actorRef(alice), name: "Alice" }, NOW);
		store.add("Shared", { ref: actorRef(alice), name: "Alice" }, NOW);
		store.vote("Shared", { ref: actorRef(bob), name: "Bob" });

		const pick = replyOf(await act("im-hungry.clear-mine-pick", {}, alice));
		const options = select(pick, "Which votes would you like to remove").options;
		expect(options).toHaveLength(2);

		const keys = options.map((o) => o.value).join(", ");
		const confirm = replyOf(await act("im-hungry.clear-mine", { places: keys }, alice));
		expect(confirm.embeds?.[0]?.title).toBe("Confirm remove vote");
		const yes = controlsOf(confirm).find(
			(c): c is Extract<Control, { kind: "button" }> =>
				c.kind === "button" && c.label === "Yes, remove them",
		);
		expect(yes).toBeDefined();

		const done = replyOf(
			await act("im-hungry.clear-mine-confirm", { places: String(yes?.call.args?.places) }, alice),
		);
		expect(main(done)).toContain("Removed **Solo**");
		expect(main(done)).toContain("Removed your vote for **Shared**");
		expect(store.find("Solo")).toBeUndefined();
		expect(store.find("Shared")?.voters).toEqual([{ ref: actorRef(bob), name: "Bob" }]);
	});

	it("shows admin tools and removes a place", async () => {
		const { run, act, store } = setup();
		store.add("Admin Target", { ref: actorRef(alice), name: "Alice" }, NOW);

		const member = await run({}, alice);
		expect(labels(member)).not.toContain("Admin tools…");

		const adminHome = await run({}, admin);
		expect(labels(adminHome)).toContain("Admin tools…");

		const removed = replyOf(await act("im-hungry.remove-admin", { name: "admin target" }, admin));
		expect(main(removed)).toContain("Removed **Admin Target**");
		expect(store.places()).toHaveLength(0);
	});

	it("empties the list only when the snapshot still matches", async () => {
		const { act, store } = setup();
		store.add("One", { ref: actorRef(alice), name: "Alice" }, NOW);

		const confirm = replyOf(await act("im-hungry.empty-confirm", {}, admin));
		const yes = controlsOf(confirm).find(
			(c): c is Extract<Control, { kind: "button" }> =>
				c.kind === "button" && c.label === "Yes, empty the list",
		);
		expect(yes).toBeDefined();
		const snapshot = String(yes?.call.args?.snapshot ?? "");

		store.unvote("One", actorRef(alice));
		store.add("One", { ref: actorRef(bob), name: "Bob" }, NOW);
		const replaced = replyOf(await act("im-hungry.empty", { snapshot }, admin));
		expect(main(replaced)).toContain("changed");
		expect(store.find("One")?.addedBy.ref).toBe(actorRef(bob));

		store.add("Two", { ref: actorRef(bob), name: "Bob" }, NOW);
		const stale = replyOf(await act("im-hungry.empty", { snapshot }, admin));
		expect(stale.embeds?.[0]?.title).toBe("Empty places list");
		expect(main(stale)).toContain("changed");
		expect(store.places()).toHaveLength(2);

		const again = replyOf(await act("im-hungry.empty-confirm", {}, admin));
		const yes2 = controlsOf(again).find(
			(c): c is Extract<Control, { kind: "button" }> =>
				c.kind === "button" && c.label === "Yes, empty the list",
		);
		const done = replyOf(
			await act("im-hungry.empty", { snapshot: String(yes2?.call.args?.snapshot ?? "") }, admin),
		);
		expect(main(done)).toContain("Emptied the list");
		expect(store.places()).toHaveLength(0);
	});

	it("refuses member admin actions", async () => {
		const { act, store } = setup();
		store.add("Stay", { ref: actorRef(alice), name: "Alice" }, NOW);
		await expect(act("im-hungry.remove-admin", { name: "stay" }, alice)).rejects.toThrow(
			/Only admins/,
		);
		await expect(act("im-hungry.empty", { snapshot: "x" }, alice)).rejects.toThrow(/Only admins/);
		expect(store.places()).toHaveLength(1);
	});

	it("reports when the store file is unusable", async () => {
		const dir = mkdtempSync(join(tmpdir(), "im-hungry-feat-"));
		const file = join(dir, "im-hungry.yaml");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(file, "places: nope\n");
		const { act } = setup({ file });
		await expect(act("im-hungry.add", { name: "Cafe" }, alice)).rejects.toThrow(/unavailable/);
	});

	it("validates add fields", async () => {
		const { act } = setup();
		expect(main(replyOf(await act("im-hungry.add", { name: "  " }, alice)))).toContain(
			"provide a place name",
		);
		expect(main(replyOf(await act("im-hungry.add", { name: "x".repeat(101) }, alice)))).toContain(
			"at most 100",
		);
		expect(
			main(replyOf(await act("im-hungry.add", { name: "Cafe", note: "n".repeat(101) }, alice))),
		).toContain("Notes can be at most");
		expect(
			main(
				replyOf(
					await act(
						"im-hungry.add",
						{ name: "Cafe", link: `https://example.com/${"a".repeat(200)}` },
						alice,
					),
				),
			),
		).toContain("Links can be at most");
	});

	it("opens the add form and home/admin panels", async () => {
		const { act, store } = setup();
		const form = await act("im-hungry.add-form", {}, alice);
		expect("form" in form && form.form.title).toBe("Add a place");

		expect(replyOf(await act("im-hungry.home", {}, alice)).embeds?.[0]?.title).toBe("I'm hungry");

		store.add("Stay", { ref: actorRef(alice), name: "Alice" }, NOW);
		const tools = replyOf(await act("im-hungry.admin-tools", {}, admin));
		expect(tools.embeds?.[0]?.title).toBe("Admin tools");
		expect(main(tools)).toContain("1 place");

		await expect(act("im-hungry.admin-tools", {}, alice)).rejects.toThrow(/Only admins/);
	});

	it("pages through vote and remove-admin lists", async () => {
		const { act, run, store } = setup();
		for (let i = 0; i < 26; i++) {
			store.add(`Place ${String(i).padStart(2, "0")}`, { ref: actorRef(bob), name: "Bob" }, NOW);
		}
		const home = await run({}, alice);
		expect(labels(home)).toContain("More places to vote…");

		const page1 = replyOf(await act("im-hungry.vote-pick", { page: 1 }, alice));
		expect(page1.embeds?.[0]?.title).toBe("Vote for a place");
		expect(main(page1)).toContain("Page 2 of");

		const adminPick = replyOf(await act("im-hungry.remove-admin-pick", { page: 1 }, admin));
		expect(adminPick.embeds?.[0]?.title).toBe("Remove a place");
	});

	it("handles vote edge cases and empty clear/empty panels", async () => {
		const { act, store, run } = setup();
		store.add("Mine", { ref: actorRef(alice), name: "Alice" }, NOW);

		expect(main(replyOf(await act("im-hungry.vote", { name: "" }, alice)))).toContain(
			"choose a place",
		);
		expect(main(replyOf(await act("im-hungry.vote", { name: "gone" }, alice)))).toContain(
			"no longer on the list",
		);
		expect(main(replyOf(await act("im-hungry.vote", { name: "mine" }, alice)))).toContain(
			"already voted",
		);

		const emptyClear = replyOf(await act("im-hungry.clear-mine-pick", {}, bob));
		expect(main(emptyClear)).toContain("haven't voted");

		const emptyVotePick = replyOf(await act("im-hungry.vote-pick", {}, alice));
		expect(main(emptyVotePick)).toMatch(/nothing left to vote|empty/);

		store.remove("Mine");
		const emptyAdmin = replyOf(await act("im-hungry.remove-admin-pick", {}, admin));
		expect(main(emptyAdmin)).toContain("empty");

		const emptyConfirm = replyOf(await act("im-hungry.empty-confirm", {}, admin));
		expect(main(emptyConfirm)).toContain("already empty");

		const emptyHome = await run({}, bob);
		expect(placesSection(emptyHome)).toContain("No places yet");
	});

	it("handles clear-mine confirmation edge cases", async () => {
		const { act, store } = setup();
		store.add("A", { ref: actorRef(alice), name: "Alice" }, NOW);
		store.add("B", { ref: actorRef(alice), name: "Alice" }, NOW);

		expect(main(replyOf(await act("im-hungry.clear-mine", { places: "" }, alice)))).toContain(
			"at least one",
		);
		expect(
			main(replyOf(await act("im-hungry.clear-mine", { places: "notavalidkeyxxxx" }, alice))),
		).toContain("no longer yours");

		expect(
			main(replyOf(await act("im-hungry.clear-mine-confirm", { places: "" }, alice))),
		).toContain("at least one");

		const pick = replyOf(await act("im-hungry.clear-mine-pick", {}, alice));
		const key = select(pick, "Which votes would you like to remove").options[0]?.value ?? "";
		store.unvote("A", actorRef(alice));
		store.unvote("B", actorRef(alice));
		expect(
			main(replyOf(await act("im-hungry.clear-mine-confirm", { places: key }, alice))),
		).toContain("no longer yours");
	});

	it("keeps bulk removal receipts within the combined embed limit and names out of logs", async () => {
		const { act, store } = setup();
		const info = vi.spyOn(silentLogger, "info");
		try {
			for (let i = 0; i < 25; i++) {
				const name = `PrivatePlace${i}`.padEnd(90, "a");
				store.add(name, { ref: actorRef(bob), name: "Bob" }, NOW, { note: "b".repeat(75) });
				await act("im-hungry.vote", { name }, alice);
			}
			const pick = replyOf(await act("im-hungry.clear-mine-pick", {}, alice));
			const places = select(pick, "Which votes would you like to remove")
				.options.map((o) => o.value)
				.join(", ");
			const reply = replyOf(await act("im-hungry.clear-mine-confirm", { places }, alice));
			expect(main(reply)).toContain("Removed 25 votes");
			expect(
				reply.embeds?.reduce(
					(total, e) => total + (e.title?.length ?? 0) + (e.description?.length ?? 0),
					0,
				),
			).toBeLessThanOrEqual(6000);
			expect(info).toHaveBeenCalled();
			expect(JSON.stringify(info.mock.calls)).not.toContain("PrivatePlace");
		} finally {
			info.mockRestore();
		}
	});

	it("pages through complete ranked entries even after voting", async () => {
		const { run, store, act } = setup();
		for (let i = 0; i < 80; i++) {
			store.add(
				`Very Long Place Name Number ${i} With Extra Words`,
				{ ref: actorRef(alice), name: "Alice" },
				NOW,
				{
					note: "A fairly long note about cuisine and walking time near the space",
					link: "https://maps.example/place/with/a/long/path",
				},
			);
		}
		let reply = await run({}, alice);
		const names: string[] = [];
		for (let page = 0; page < 80; page++) {
			const body = placesSection(reply);
			expect(body.length).toBeLessThanOrEqual(4000);
			const lines = body.split("\n");
			for (let i = 0; i < lines.length; i += 3) {
				names.push(lines[i] ?? "");
				expect(lines[i + 1]).toContain("cuisine");
				expect(lines[i + 2]).toContain("maps");
			}
			const next = controlsOf(reply).find((c) => c.kind === "button" && c.label === "Next ›");
			if (next?.kind !== "button" || next.disabled) break;
			reply = replyOf(await act(next.call.action, { page: Number(next.call.args?.page) }, alice));
		}
		expect(names).toHaveLength(80);
		for (const [i, place] of store.ranked().entries()) expect(names[i]).toContain(place.name);
	});

	it("shows similar panel options for places already voted", async () => {
		const { act, store } = setup();
		store.add("Bagels & Beans", { ref: actorRef(alice), name: "Alice" }, NOW);
		const reply = replyOf(await act("im-hungry.add", { name: "Bagels Beans" }, bob));
		expect(reply.embeds?.[0]?.title).toBe("Similar place on the list");
		expect(labels(reply)).toContain("[Vote for a similar place…]");

		const aliceSimilar = replyOf(await act("im-hungry.add", { name: "bagels beans" }, alice));
		expect(labels(aliceSimilar)).toContain("[Remove your vote from a similar place…]");
	});

	it("rejects remove-admin without a name and empty-confirm on an empty list", async () => {
		const { act, store } = setup();
		expect(main(replyOf(await act("im-hungry.remove-admin", { name: "" }, admin)))).toContain(
			"choose a place",
		);
		await expect(act("im-hungry.remove-admin", { name: "missing" }, admin)).rejects.toThrow(
			/not on the list/,
		);

		store.add("Z", { ref: actorRef(alice), name: "Alice" }, NOW);
		store.empty();
		expect(main(replyOf(await act("im-hungry.empty-confirm", {}, admin)))).toContain(
			"already empty",
		);
	});
});
