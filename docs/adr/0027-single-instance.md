# 0027. One Discord connection and one worker per environment

* Status: proposed
* Date: 2026-12-23
* Issue: [#11](https://github.com/pixelbar/pixel/issues/11)

## Why the replica count is insufficient

[Single revision mode](https://learn.microsoft.com/en-us/azure/container-apps/revisions#zero-downtime-deployment) keeps the previous revision running until its replacement passes the probes. Both would connect out to Discord even with no ingress. In October, two clients tried to acknowledge the same interaction and the retiring run posted a late offline status.

Keeping both connections and checking a shared ID on each interaction leaves a race. Two copies of the event can arrive on opposite sides of a change of owner. A timer that eventually stops the old worker also leaves time for two scheduled posts or two role writers. Failing open on a storage error makes both problems worse.

## Decision

Keep one replica per revision and stop the old **worker** before starting its successor. Containers can overlap. Among cooperating processes on the same Azure Files share, at most one can connect to Discord or run jobs.

1. Validate configuration and access files. Create `PIXEL_DATA_DIR/instance.lock` with a single, exclusive directory creation. Only the successful creator makes a random UUID subdirectory, verifies it and builds the worker. Loading the core after acquisition picks up the last writes from the previous process.
2. A contender polls once per second without opening a gateway or running jobs. The owner touches its marker every five seconds. Seeing that same marker advance lets the contender pass Azure's `/readyz` for 15 seconds from each change. This lets Azure retire the owner. `/servingz` stays 503 until the worker is accepting interactions. `/healthz` only checks the process.
3. On [SIGTERM](https://learn.microsoft.com/en-us/azure/container-apps/application-lifecycle-management#shutdown), refuse new interactions, cancel unsent device actions and stop timers and queue intake before saying goodbye. Give the status edit five seconds and pending work up to 15 seconds in parallel. Disconnect and flush within the 30-second platform grace period. Release the marker and then its empty parent synchronously on process exit. Only then can another process claim the directory.
4. An uncertain owner exits immediately without a goodbye or a reclaim. A contender gives up after two minutes. Time never grants ownership. A killed process or failed removal can leave a stale lock and silence the bot until [operator recovery](../runbook.md#single-instance-handover). A restored backup can do the same.

## Trade-offs

A full Container App stop before every update would keep Pixel offline while Azure provisions the replacement and would miss other revision changes and restarts. The lock lets that provisioning happen while the previous worker still serves. It costs a share lookup on admission and a pause for shutdown, acquisition, login and publisher setup. The waiter can pass the rollout probe before login succeeds. Check `instance.serving` and roll back if startup fails.

The lock relies on exclusive directory creation and a common, intact share. Never remove the lock under a live process. A laptop or older build can bypass it. Use a full stop across that boundary. A database is outside [Pixel's design](0003-no-database.md).

A process can die between a remote side effect and recording the result. A schedule or queue event can then be delivered again. Never replay a physical request automatically. Check the actual outcome before acting again.

## Verification

The shared-directory test in `tests/worker.test.ts` runs the real dispatcher, scheduler, role sync and queue reader with fake integrations. It holds a post in flight during shutdown, verifies the successor reads its completion and checks status order and a single doorbell accept. Separate tests cover failed claims, lost ownership, rollback and physical actions.

On 2026-12-23 we tested the built image `8283543` on Azure dev. Stopping the previous unguarded version, confirming zero replicas, changing the image and starting the app took 56.589 seconds from shutdown to service, including operator and control plane time.

We then rolled the same image three times with distinct revision suffixes. These are application timestamps in UTC. The pause runs from the old worker's `shutdown` until the new worker's `instance.serving`.

| Revision suffix | Shutdown | Disconnected | Claimed | Serving | Pause |
| --- | --- | --- | --- | --- | --- |
| handover-170837 | 17:10:02.177 | 17:10:02.670 | 17:10:26.762 | 17:10:28.717 | 26.540 s |
| handover-171053 | 17:12:09.196 | 17:12:09.768 | 17:12:13.725 | 17:12:16.135 | 6.939 s |
| handover-171236 | 17:13:56.151 | 17:13:56.704 | 17:14:25.647 | 17:14:27.855 | 31.704 s |

Each successor waited, claimed after disconnect and then connected to Discord. Most of the pause was between disconnect and claim. The logs showed no lost locks or duplicate acknowledgement errors. There were no live commands during the rolls and role sync was off in dev. The single-reply and role-write checks used fake integrations. Repeat with someone issuing `/ping` in the test guild to verify the user experience.

A pause of this size is acceptable for planned dev updates given the risk of duplicate physical actions. Commands during the gap can time out. Pick a quiet window away from expected arrivals, doorbell calls and scheduled posts. These measurements do not bound future pauses.
