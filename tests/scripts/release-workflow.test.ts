import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Job = {
	environment?: string | { name: string };
	steps: { run?: string; uses?: string; with?: Record<string, unknown> }[];
};

describe.each([
	{ workflow: "release", target: "prod", job: "prod-cd", source: "bump" },
	{ workflow: "deploy-dev", target: "dev", job: "deploy", source: "resolve" },
])("$workflow workflow", ({ workflow, target, job, source }) => {
	const { jobs } = parse(readFileSync(`.github/workflows/${workflow}.yml`, "utf8")) as {
		jobs: Record<string, Job>;
	};
	const deploy = jobs[job];
	if (!deploy) throw new Error(`Missing ${job} job`);

	it("gates deployment and registration on one approval and one Azure login", () => {
		const protectedJobs = Object.entries(jobs).filter(([, { environment }]) =>
			typeof environment === "string" ? environment === target : environment?.name === target,
		);
		expect(protectedJobs.map(([id]) => id)).toEqual([job]);
		expect(deploy).toMatchObject({
			needs: [source, "publish"],
			permissions: { contents: "read", "id-token": "write" },
		});
		expect(deploy.steps.filter((step) => step.uses?.startsWith("azure/login@"))).toHaveLength(1);
	});

	it("registers the deployed commit's commands only after a successful rollout", () => {
		const { steps } = deploy;
		const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
		expect(checkout?.with).toEqual({
			ref: `\${{ needs.${source}.outputs.sha }}`,
			"persist-credentials": false,
		});
		const roll = steps.findIndex((step) => step.run?.includes("az containerapp update"));
		const register = steps.findIndex((step) => step.run?.includes(`just register-ci ${target}`));
		expect(roll).toBeGreaterThanOrEqual(0);
		expect(register).toBeGreaterThan(roll);
		expect(steps[roll]).not.toHaveProperty("continue-on-error");
		expect(steps[roll]?.run).toContain(`if [ "\${running}" != "\${IMAGE}" ]`);
		expect(steps[register]).not.toHaveProperty("if");
		expect(steps[register]?.run).toContain("az keyvault secret show");
	});

	if (target === "dev") {
		it("keeps source maps tied to the rollout even if registration fails", () => {
			const roll = deploy.steps.find((step) => step.run?.includes("az containerapp update"));
			expect(roll).toMatchObject({ id: "roll" });
			expect(deploy).toMatchObject({ outputs: { rollout: `\${{ steps.roll.outcome }}` } });
			expect(jobs["sentry-release"]).toMatchObject({
				needs: ["resolve", "deploy"],
				if: `\${{ !cancelled() && needs.deploy.outputs.rollout == 'success' }}`,
			});
		});
	}
});
