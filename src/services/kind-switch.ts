import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import type { Logger } from "../core/logger.ts";

/**
 * Emergency switches for whole kinds of Home Assistant device: an admin can turn
 * control of, say, every door off at once with `/admin` → Doors → **Switch door control off…**, without a deploy
 * or an edit to the devices file. Reading a device is unaffected.
 *
 * A saved "on" alone may predate a stop that couldn't be written. A clean
 * shutdown leaves a one-use copy of the exact state it can vouch for. The
 * next process consumes that copy before it can accept any door requests.
 */

export type KindSwitchSet = {
	changed: boolean;
	/** False means the write failed and control is off. */
	saved: boolean;
};

const fileSchema = z.strictObject({
	off: z.array(z.string()).max(50),
	changedAt: z.iso.datetime().optional(),
	changedBy: z.string().optional(),
});

const HEADER =
	"# Which kinds of Home Assistant device are switched off (/admin → Doors). Written by Pixel.\n";

function writeState(file: string, state: string): void {
	const temp = `${file}.tmp`;
	writeFileSync(temp, state, { flush: true });
	renameSync(temp, file);
}

export class KindSwitch {
	readonly #file: string | undefined;
	readonly #logger: Logger;
	readonly #switchable: readonly string[];
	readonly #off: Set<string>;
	readonly #generations = new Map<string, AbortController>();
	/** Only a successful enable or a verified handover can authorize the next restart. */
	#resumable: string | undefined;

	constructor(options: {
		file?: string;
		logger: Logger;
		switchable: readonly string[];
		resume?: boolean;
	}) {
		this.#file = options.file;
		this.#logger = options.logger.child({ component: "kind-switch" });
		this.#switchable = options.switchable;
		this.#off = new Set(this.#switchable);
		// Registry tools build the same core but must never consume the bot's handover.
		if (options.resume !== false) this.#load();
	}

	/** Call synchronously just before exit, once Discord has stopped accepting work. */
	shutdown(): void {
		const state = this.#resumable;
		this.#resumable = undefined;
		for (const kind of this.#switchable) this.#stop(kind);
		if (!this.#file || !state) return;
		try {
			writeState(`${this.#file}.resume`, state);
		} catch (error) {
			this.#logger.error(
				{ event: "home.kind_switch_resume_failed", err: error },
				"couldn't save door control for restart, leaving it off",
			);
		}
	}

	isOn(kind: string): boolean {
		return !this.#off.has(kind);
	}

	/** Capture before preparing an action. A stop permanently invalidates this generation. */
	signal(kind: string): AbortSignal {
		if (!this.isOn(kind)) return AbortSignal.abort();
		let generation = this.#generations.get(kind);
		if (!generation) {
			generation = new AbortController();
			this.#generations.set(kind, generation);
		}
		return generation.signal;
	}

	/**
	 * Switches a kind on or off, records who did it in the file, and saves it. Never
	 * throws. The caller logs the change (`home.kind_switched`) with `actorLogFields()`,
	 * since only it knows who the person is.
	 */
	set(kind: string, on: boolean, by: string): KindSwitchSet {
		const wasOn = this.isOn(kind);
		// Invalidate recovery before any I/O. Even a failed stop followed by a
		// graceful shutdown must never endorse the previous enabled file.
		this.#resumable = undefined;
		if (!on) {
			this.#stop(kind);
			return { changed: wasOn, saved: this.#save(this.#off, by) };
		}

		// Prepare the file without exposing an enabled state until the rename succeeds.
		const next = new Set(this.#off);
		next.delete(kind);
		const saved = this.#save(next, by);
		if (saved) this.#off.delete(kind);
		else this.#stop(kind);
		return { changed: wasOn !== this.isOn(kind), saved };
	}

	#stop(kind: string): void {
		this.#off.add(kind);
		this.#generations.get(kind)?.abort();
		this.#generations.delete(kind);
	}

	#load(): void {
		if (!this.#file) return;
		const permit = `${this.#file}.resume`;
		let resume: string | undefined;
		try {
			const snapshot = readFileSync(permit, "utf8");
			unlinkSync(permit);
			resume = snapshot;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#logUnreadable("resume");
		}
		let source: string;
		try {
			source = readFileSync(this.#file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#logUnreadable("unreadable");
			return;
		}
		try {
			const result = fileSchema.safeParse(parse(source));
			if (!result.success) {
				this.#logUnreadable("invalid");
				return;
			}
			for (const kind of result.data.off) this.#off.add(kind);
			if (source === resume) {
				for (const kind of this.#switchable) {
					if (!result.data.off.includes(kind)) this.#off.delete(kind);
				}
				this.#resumable = source;
			} else if (this.#switchable.some((kind) => !result.data.off.includes(kind))) {
				this.#logger.warn(
					{ event: "home.kind_switch_resume_skipped" },
					"no matching clean shutdown, leaving door control off until an admin enables it",
				);
			}
		} catch {
			this.#logUnreadable("invalid");
		}
	}

	#logUnreadable(why: string): void {
		this.#logger.error(
			{ event: "home.kind_switch_unreadable", why, off: this.#switchable },
			"couldn't read the switch file, so those kinds are switched off until an admin switches them on",
		);
	}

	#save(off: ReadonlySet<string>, by: string): boolean {
		if (!this.#file) return false;
		try {
			mkdirSync(dirname(this.#file), { recursive: true });
			const body = stringify({
				off: [...off].sort(),
				changedAt: new Date().toISOString(),
				changedBy: by,
			});
			writeState(this.#file, HEADER + body);
			if (this.#switchable.some((kind) => !off.has(kind))) this.#resumable = HEADER + body;
			return true;
		} catch (error) {
			this.#logger.error(
				{ event: "home.kind_switch_save_failed", err: error },
				"couldn't save the switch, leaving control off",
			);
			return false;
		}
	}
}
