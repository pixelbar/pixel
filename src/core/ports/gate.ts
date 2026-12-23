import type { Principal } from "../access.ts";

/**
 * Opens the parking gate, for someone who has just been given a spot. Who may open it
 * is decided before this is called (the dispatcher, and a booking); an implementation
 * only makes the call. It must fail closed: a time limit, no retries and no queueing,
 * because a late opening must never happen.
 */
export type Gate = {
	/** Snapshot the emergency switch before a booking or gate action begins. */
	operationSignal?: () => AbortSignal;
	open(request: { principal: Principal; spot: string; signal?: AbortSignal }): Promise<GateResult>;
};

export type GateResult =
	| { opened: true }
	/**
	 * `not-connected`: Pixel can't open the gate at all right now (not set up, or not
	 * logged in). `off`: door control is disabled.
	 * `cancelled`: stopped before sending. `unconfirmed`: may have opened.
	 * `failed`: busy, preparation failed or OpenR refused.
	 */
	| { opened: false; reason: "not-connected" | "off" | "cancelled" | "unconfirmed" | "failed" };

/** Until the gate's API is connected: never opens anything. */
export const notConnectedGate: Gate = {
	open: async () => ({ opened: false, reason: "not-connected" }),
};
