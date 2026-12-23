import { describe, expect, it } from "vitest";
import {
	clipToot,
	neutralizeMentions,
	tootFromAnnouncement,
} from "../../../src/adapters/mastodon/toots.ts";
import type {
	BotStatusAnnouncement,
	ReleaseAnnouncement,
	SpaceStatusAnnouncement,
} from "../../../src/core/announcement.ts";

const kinds = new Set(["space.status"] as const);
const visibility = "public" as const;

const open: SpaceStatusAnnouncement = {
	kind: "space.status",
	state: "open",
	at: new Date("2026-10-11T18:00:00Z"),
	openedAt: null,
	text: "🟢 Pixelbar is now open",
};

const closed: SpaceStatusAnnouncement = {
	kind: "space.status",
	state: "closed",
	at: new Date("2026-10-11T22:00:00Z"),
	openedAt: new Date("2026-10-11T18:00:00Z"),
	text: "🔴 Pixelbar is now closed after being open for 4h 0m",
};

const released: ReleaseAnnouncement = {
	kind: "release",
	version: "0.27.1",
	build: {
		version: "0.27.1",
		commit: "abc1234",
		branch: "main",
		env: "prod",
		runtime: "cloud",
	},
	notes: "### Fixed\n- something",
	at: new Date("2026-10-11T22:00:00Z"),
	text: "Pixel 0.27.1 is out.",
};

const botUp: BotStatusAnnouncement = {
	kind: "bot.status",
	phase: "up",
	build: {
		version: "0.6.0",
		commit: "abc1234",
		branch: "main",
		env: "prod",
		runtime: "cloud",
	},
	startedAt: new Date("2026-10-11T17:00:00Z"),
	at: new Date("2026-10-11T17:00:00Z"),
	checks: [],
	text: "🟢 Pixel 0.6.0 abc1234 is online",
};

describe("tootFromAnnouncement", () => {
	it("toots space.status with the portable text", () => {
		expect(tootFromAnnouncement(open, { kinds, visibility })).toEqual({
			status: "🟢 Pixelbar is now open",
			visibility: "public",
		});
		expect(tootFromAnnouncement(closed, { kinds, visibility })).toEqual({
			status: "🔴 Pixelbar is now closed after being open for 4h 0m",
			visibility: "public",
		});
	});

	it("uses unlisted when configured", () => {
		expect(tootFromAnnouncement(open, { kinds, visibility: "unlisted" })?.visibility).toBe(
			"unlisted",
		);
	});

	it("skips kinds that are not routed", () => {
		expect(tootFromAnnouncement(released, { kinds, visibility })).toBeUndefined();
		expect(tootFromAnnouncement(botUp, { kinds, visibility })).toBeUndefined();
	});

	it("toots release from the portable text", () => {
		const toot = tootFromAnnouncement(released, {
			kinds: new Set(["release"]),
			visibility,
		});
		expect(toot?.status).toBe("Pixel 0.27.1 is out.");
	});

	it("toots bot.status from the portable text", () => {
		expect(
			tootFromAnnouncement(botUp, { kinds: new Set(["bot.status"]), visibility })?.status,
		).toBe("🟢 Pixel 0.6.0 abc1234 is online");
	});

	it("breaks @handles so they cannot mention anyone", () => {
		const announcement: SpaceStatusAnnouncement = {
			...open,
			text: "Ask @alice@example.social or <@100000000000000010>",
		};
		const status = tootFromAnnouncement(announcement, { kinds, visibility })?.status;
		expect(status).toContain("@\u200balice@\u200bexample.social");
		expect(status).toContain("[mention]");
		expect(status).not.toContain("@alice");
		expect(status).not.toContain("<@");
	});

	it("clips to Mastodon's 500-character default", () => {
		const announcement: SpaceStatusAnnouncement = {
			...open,
			text: "🟢 ".repeat(300),
		};
		const status = tootFromAnnouncement(announcement, { kinds, visibility })?.status ?? "";
		expect([...status].length).toBe(500);
		expect(status.endsWith("…")).toBe(true);
	});

	it("skips an empty status", () => {
		expect(tootFromAnnouncement({ ...open, text: "" }, { kinds, visibility })).toBeUndefined();
	});
});

describe("neutralizeMentions", () => {
	it("leaves text without @ unchanged", () => {
		expect(neutralizeMentions("Pixelbar is open")).toBe("Pixelbar is open");
	});
});

describe("clipToot", () => {
	it("returns the text when it already fits", () => {
		expect(clipToot("hello", 10)).toBe("hello");
	});

	it("is just an ellipsis when the limit is 1", () => {
		expect(clipToot("hello", 1)).toBe("…");
	});
});
