import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Job = {
	environment?: string | { name: string };
	steps: { run?: string; uses?: string; with?: Record<string, unknown> }[];
};

const { jobs } = parse(readFileSync(".github/workflows/release.yml", "utf8")) as {
	jobs: Record<string, Job> & { "prod-cd": Job };
};
const prod = jobs["prod-cd"];

describe("Release workflow", () => {
	it("gates deployment and registration on one prod approval and one Azure login", () => {
		const protectedJobs = Object.entries(jobs).filter(([, { environment }]) =>
			typeof environment === "string" ? environment === "prod" : environment?.name === "prod",
		);
		expect(protectedJobs.map(([id]) => id)).toEqual(["prod-cd"]);
		expect(prod).toMatchObject({
			needs: ["bump", "publish"],
			permissions: { contents: "read", "id-token": "write" },
		});
		expect(prod.steps.filter((step) => step.uses?.startsWith("azure/login@"))).toHaveLength(1);
	});

	it("registers the release commit's commands only after a successful rollout", () => {
		const { steps } = prod;
		const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
		expect(checkout?.with).toEqual({
			ref: `\${{ needs.bump.outputs.sha }}`,
			"persist-credentials": false,
		});
		const roll = steps.findIndex((step) => step.run?.includes("az containerapp update"));
		const register = steps.findIndex((step) => step.run?.includes("just register-ci prod"));
		expect(roll).toBeGreaterThanOrEqual(0);
		expect(register).toBeGreaterThan(roll);
		expect(steps[roll]).not.toHaveProperty("continue-on-error");
		expect(steps[register]).not.toHaveProperty("if");
		expect(steps[register]?.run).toContain("az keyvault secret show");
	});
});
