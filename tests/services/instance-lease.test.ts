import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "../../src/core/logger.ts";
import { InstanceLease } from "../../src/services/instance-lease.ts";

describe("exclusive instance lock", () => {
	let dir: string;
	let lock: string;
	let lost: () => void;
	const instance = () => new InstanceLease(dir, silentLogger, () => lost());
	const signal = new AbortController().signal;
	beforeEach(() => {
		vi.useFakeTimers();
		dir = mkdtempSync(join(tmpdir(), "pixel-lease-"));
		lock = join(dir, "instance.lock");
		lost = vi.fn();
	});
	afterEach(() => {
		vi.useRealTimers();
		rmSync(dir, { recursive: true, force: true });
	});

	it("only lets the waiter advertise readiness after observing progress, and claim after exit", async () => {
		const a = instance(),
			b = instance();
		expect(await a.acquire(signal)).toBe(true);
		const next = b.acquire(signal);
		expect(b.holds()).toBe(false);
		expect(b.waitingReady).toBe(false);
		await vi.advanceTimersByTimeAsync(6000);
		expect(b.waitingReady).toBe(true);
		await expect(b.acquire(signal)).rejects.toThrow("already started");
		expect(b.holds()).toBe(false);
		expect(a.holds()).toBe(true);
		a.release();
		await vi.advanceTimersByTimeAsync(1000);
		expect(await next).toBe(true);
		expect(b.waitingReady).toBe(false);
		a.release();
		expect(b.holds()).toBe(true);
		b.release();
	});

	it("can roll back by cancelling the waiter without disturbing the live owner", async () => {
		const a = instance(),
			b = instance(),
			stop = new AbortController();
		await a.acquire(signal);
		const waiting = b.acquire(stop.signal);
		await vi.advanceTimersByTimeAsync(6000);
		stop.abort();
		await vi.advanceTimersByTimeAsync(1000);
		expect(await waiting).toBe(false);
		b.release();
		expect(a.holds()).toBe(true);
		expect(b.waitingReady).toBe(false);
	});

	it("a failed claim or unreadable lock never starts a worker", async () => {
		writeFileSync(lock, "broken");
		const a = instance();
		await expect(a.acquire(signal)).rejects.toThrow();
		expect(a.holds()).toBe(false);
		expect(a.waitingReady).toBe(false);
		const b = new InstanceLease(join(dir, "missing"), silentLogger, lost);
		await expect(b.acquire(signal)).rejects.toThrow();
		expect(b.holds()).toBe(false);
	});

	it("a stale or incomplete claim never expires into ownership", async () => {
		mkdirSync(lock);
		const b = instance();
		const waiting = expect(b.acquire(signal)).rejects.toThrow("still held");
		await vi.advanceTimersByTimeAsync(122_000);
		await waiting;
		expect(b.waitingReady).toBe(false);
		expect(b.holds()).toBe(false);
	});

	it("fails closed on a missing marker even with no incoming commands", async () => {
		const a = instance();
		await a.acquire(signal);
		renameSync(lock, join(dir, "moved"));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(lost).toHaveBeenCalledOnce();
		expect(a.holds()).toBe(false);
		expect(readdirSync(dir)).toEqual(["moved"]);
	});

	it("cannot release another process's marker", async () => {
		const a = instance();
		await a.acquire(signal);
		renameSync(lock, join(dir, "moved"));
		const b = instance();
		await b.acquire(signal);
		a.release();
		expect(b.holds()).toBe(true);
		mkdirSync(join(lock, "unexpected"));
		expect(b.holds()).toBe(false);
		expect(lost).toHaveBeenCalledOnce();
	});
});
