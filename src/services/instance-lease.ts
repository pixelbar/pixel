import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, rmdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "../core/logger.ts";

// ADR 0027. mkdir, never replace, expire or steal. A paused process may resume
// with an operation in flight. Only the owner's exit hook can let another in.
const POLL_MS = 1000;
const PULSE_MS = 5000;
const WAIT_LIMIT_MS = 120_000;

export class InstanceLease {
	readonly #dir: string;
	readonly #id = randomUUID();
	readonly #marker: string;
	readonly #logger: Logger;
	readonly #lost: () => void;
	#started = false;
	#held = false;
	#waitingReady = false;
	#timer?: NodeJS.Timeout;

	constructor(dataDir: string, logger: Logger, lost: () => void) {
		this.#dir = join(dataDir, "instance.lock");
		this.#marker = join(this.#dir, this.#id);
		this.#logger = logger;
		this.#lost = lost;
	}

	get waitingReady(): boolean {
		return this.#waitingReady;
	}

	/** A moving marker proves there's a live owner for Azure to retire.
	 * Time only affects the probe. It can never grant ownership. */
	async acquire(signal: AbortSignal): Promise<boolean> {
		if (this.#started) throw new Error("Instance already started");
		this.#started = true;
		const started = performance.now();
		let previous: { id: string; mtime: number } | undefined;
		let movedAt = -Infinity;
		while (!signal.aborted) {
			try {
				mkdirSync(this.#dir);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
			const now = performance.now();
			if (now - started > WAIT_LIMIT_MS) {
				this.#waitingReady = false;
				throw new Error("Instance lock still held. See the runbook before recovery.");
			}
			try {
				const entries = readdirSync(this.#dir);
				const id = entries[0];
				if (entries.length === 1 && id && /^[0-9a-f-]{36}$/.test(id)) {
					const mtime = statSync(join(this.#dir, id)).mtimeMs;
					if (previous?.id !== id) {
						this.#logger.info(
							{ event: "instance.waiting" },
							"waiting for the previous Pixel to exit",
						);
						movedAt = -Infinity;
					} else if (previous.mtime !== mtime) {
						movedAt = now;
					}
					previous = { id, mtime };
					this.#waitingReady = now - movedAt < 3 * PULSE_MS;
				} else {
					this.#waitingReady = false;
				}
			} catch (error) {
				this.#waitingReady = false;
				// The owner may have released between mkdir and stat.
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
			await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
		}
		this.#waitingReady = false;
		if (signal.aborted) return false;
		try {
			mkdirSync(this.#marker);
		} catch (error) {
			// Only an empty directory can be removed. Never clean up recursively.
			rmdirSync(this.#dir);
			throw error;
		}
		this.#held = true;
		this.#logger.info(
			{ event: "instance.claimed", instance: this.#id },
			"exclusive instance lock acquired",
		);
		this.#timer = setInterval(() => this.#verify(true), PULSE_MS);
		return this.holds();
	}

	holds(): boolean {
		return this.#verify(false);
	}

	#verify(pulse: boolean): boolean {
		if (!this.#held) return false;
		try {
			const entries = readdirSync(this.#dir);
			if (entries.length !== 1 || entries[0] !== this.#id) throw new Error("Unexpected lock owner");
			if (pulse) {
				const now = new Date();
				utimesSync(this.#marker, now, now);
			}
			return true;
		} catch (error) {
			clearInterval(this.#timer);
			this.#held = false;
			this.#logger.error(
				{ event: "instance.lost", err: error },
				"cannot verify ownership, stopping immediately",
			);
			this.#lost();
			return false;
		}
	}

	/** Synchronous and last, at process exit. Never remove another worker's marker. */
	release(): void {
		clearInterval(this.#timer);
		if (!this.#held) return;
		this.#held = false;
		try {
			rmdirSync(this.#marker);
			rmdirSync(this.#dir);
		} catch (error) {
			this.#logger.error(
				{ event: "instance.release_failed", err: error },
				"check the instance lock before restarting",
			);
		}
	}
}
