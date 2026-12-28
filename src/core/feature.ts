import type { CommandDefinition } from "./command.ts";
import type { ActionDefinition } from "./ui.ts";

/** Stops background work started by a feature. */
export type Stop = () => void | Promise<void>;

/** One tick at a time. Stop closes admission immediately and drains the current tick. */
export function startTicks(
	everyMs: number,
	tick: () => Promise<void>,
	active?: () => boolean,
): Stop {
	let pending: Promise<void> | undefined;
	const run = () => {
		if (pending || (active && !active())) return;
		pending = tick().finally(() => {
			pending = undefined;
		});
	};
	run();
	const timer = setInterval(run, everyMs);
	timer.unref();
	return () => {
		clearInterval(timer);
		return pending;
	};
}

/**
 * A unit of functionality. Dependencies are injected by the feature's factory
 * function, so features never reach for globals.
 */
export type Feature = {
	name: string;
	commands?: readonly CommandDefinition[];
	/** What this feature's buttons, select menus and forms run. See `core/ui.ts`. */
	actions?: readonly ActionDefinition[];
	/**
	 * Starts background work (e.g. watching the space and announcing changes).
	 * Called once, when the platform adapters are ready. Returns a function that
	 * stops the work again.
	 */
	start?: (active?: () => boolean) => Stop;
};

/** Starts every feature's background work; the returned function stops it all. */
export function startFeatures(features: readonly Feature[], active?: () => boolean): Stop {
	const stops = features.flatMap((feature) => (feature.start ? [feature.start(active)] : []));
	return async () => {
		await Promise.all(stops.map((stop) => stop()));
	};
}
