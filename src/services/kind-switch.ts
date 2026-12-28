import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import type { Logger } from "../core/logger.ts";

/**
 * Emergency switches for whole kinds of Home Assistant device: an admin can turn
 * control of, say, every door off at once with `/admin` → Doors → **Switch door control off…**, without a deploy
 * or an edit to the devices file. Reading a device is unaffected.
 *
 * Restore the last saved setting even after a crash. A stop that fails to
 * save only protects this process, so the caller must alert admins.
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

export class KindSwitch {
	readonly #file: string | undefined;
	readonly #logger: Logger;
	readonly #switchable: readonly string[];
	readonly #off: Set<string>;
	#saveFailed = false;
	#retired = false;

	/** Permanently cancel this process's pending actions without changing the saved setting. */
	retire(): void {
		this.#retired = true;
		for (const generation of this.#generations.values()) generation.abort();
		this.#generations.clear();
	}
	readonly #generations = new Map<string, AbortController>();

	constructor(options: { file?: string; logger: Logger; switchable: readonly string[] }) {
		this.#file = options.file;
		this.#logger = options.logger.child({ component: "kind-switch" });
		this.#switchable = options.switchable;
		this.#off = new Set(this.#switchable);
		this.#load();
	}

	get saveFailed(): boolean {
		return this.#saveFailed;
	}

	isOn(kind: string): boolean {
		return !this.#retired && !this.#off.has(kind);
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
		if (this.#retired) return { changed: false, saved: false };
		const wasOn = this.isOn(kind);
		// Stop before any I/O. Only enable after the file has been replaced.
		if (!on) this.#stop(kind);
		const next = new Set(this.#off);
		if (on) next.delete(kind);
		const saved = this.#save(next, by);
		this.#saveFailed = !saved;
		if (on && saved) this.#off.delete(kind);
		if (on && !saved) this.#stop(kind);
		return { changed: wasOn !== this.isOn(kind), saved };
	}

	#stop(kind: string): void {
		this.#off.add(kind);
		this.#generations.get(kind)?.abort();
		this.#generations.delete(kind);
	}

	#load(): void {
		if (!this.#file) return;
		let source: string;
		try {
			source = readFileSync(this.#file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.#logUnreadable("unreadable");
			return;
		}
		try {
			const result = fileSchema.safeParse(parse(source));
			if (!result.success || result.data.off.some((kind) => !this.#switchable.includes(kind))) {
				this.#logUnreadable("invalid");
				return;
			}
			this.#off.clear();
			for (const kind of result.data.off) this.#off.add(kind);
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
		try {
			if (!this.#file) throw new Error("no switch file configured");
			mkdirSync(dirname(this.#file), { recursive: true });
			const temp = `${this.#file}.tmp`;
			const body = stringify({
				off: [...off].sort(),
				changedAt: new Date().toISOString(),
				changedBy: by,
			});
			writeFileSync(temp, HEADER + body, { flush: true });
			renameSync(temp, this.#file);
			return true;
		} catch (error) {
			this.#logger.error(
				{ event: "home.kind_switch_save_failed", err: error },
				"couldn't save the switch, control is off in memory only. Shut down Pixel and check the saved state before restarting",
			);
			return false;
		}
	}
}
