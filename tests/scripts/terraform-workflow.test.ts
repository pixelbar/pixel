import { readFileSync } from "node:fs";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

type Job = {
	if: string;
	needs: string[];
	permissions?: Record<string, string>;
	environment?: string;
	strategy?: { matrix: Record<string, string[]> };
	steps: { run?: string; uses?: string; env?: Record<string, string> }[];
};

const workflow = parse(readFileSync(".github/workflows/terraform.yml", "utf8")) as {
	on: Record<string, unknown>;
	permissions: Record<string, string>;
	jobs: Record<"changes" | "validate" | "plan", Job>;
};
const { changes, validate, plan } = workflow.jobs;

// Evaluate the checked-in job guards with GitHub's expression library. Simulate
// a non-cancelled run, even when a dependency failed with a stale true output.
function eligible(
	job: Job,
	{
		event = "push",
		ref = "refs/heads/main",
		repository = "pixelbar/pixel",
		protectedRef = true,
		enabled = "true",
		stack = "true",
		filter = "success",
		validation = "success",
		fork = false,
	} = {},
) {
	const context = {
		github: {
			repository,
			ref,
			ref_protected: protectedRef,
			event_name: event,
			event: { pull_request: { head: { repo: { fork } } } },
		},
		vars: { TF_PLANS_ENABLED: enabled },
		needs: {
			changes: { result: filter, outputs: { stack, terraform: stack } },
			validate: { result: validation },
		},
	};
	const functions = ["always", "cancelled"].map((name) => ({
		name,
		minArgs: 0,
		maxArgs: 0,
		call: () => new data.BooleanData(name === "always"),
	}));
	const tokens = new Lexer(job.if.trim().slice(3, -2)).lex().tokens;
	const expr = new Parser(tokens, Object.keys(context), functions).parse();
	const values = JSON.parse(JSON.stringify(context), data.reviver) as data.Dictionary;
	return (
		new Evaluator(expr, values, new Map(functions.map((f) => [f.name, f])))
			.evaluate()
			.coerceString() === "true"
	);
}

describe("Terraform workflow", () => {
	it("keeps all PR jobs outside Azure and validates without a backend", () => {
		expect(Object.keys(workflow.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
		expect(workflow.on.push).toMatchObject({ branches: ["main"] });
		expect(Object.keys(workflow.jobs).sort()).toEqual(["changes", "plan", "validate"]);
		expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "read" });
		for (const job of [changes, validate]) {
			expect(job.environment).toBeUndefined();
			expect(job.permissions).toBeUndefined();
			expect(JSON.stringify(job.steps)).not.toMatch(/azure\/login|ARM_|secrets\.|terraform plan/);
		}
		expect(validate.steps).toContainEqual(expect.objectContaining({ run: "just tf-validate" }));
		const recipe =
			readFileSync("justfile", "utf8").split("tf-validate:\n")[1]?.split("\n\n")[0] ?? "";
		expect(recipe).toContain("terraform fmt -check");
		for (const root of ["bootstrap", "envs/dev", "envs/prod"]) {
			expect(recipe).toContain(`-chdir=infra/${root} init -backend=false`);
			expect(recipe).toContain(`-chdir=infra/${root} validate`);
		}
	});

	it.each([false, true])("validates a PR without a plan (fork %s)", (fork) => {
		const pr = { event: "pull_request", ref: "refs/pull/42/merge", fork };
		expect(eligible(validate, pr)).toBe(true);
		expect(eligible(plan, pr)).toBe(false);
		expect(eligible(plan, { ...pr, ref: "refs/heads/main" })).toBe(false);
	});

	it.each(["pull_request", "push", "workflow_dispatch"])(
		"never authenticates after filter failure on %s",
		(event) => {
			const failed = { event, filter: "failure" };
			expect(eligible(validate, { ...failed, stack: "" })).toBe(true);
			expect(eligible(plan, failed)).toBe(false);
		},
	);

	it("allows only stack pushes or explicit dispatches on protected main after validation", () => {
		expect(plan.needs).toEqual(["changes", "validate"]);
		expect(eligible(plan)).toBe(true);
		expect(eligible(plan, { stack: "false" })).toBe(false);
		expect(eligible(plan, { stack: "" })).toBe(false);
		const manual = { event: "workflow_dispatch", stack: "" };
		expect(eligible(validate, manual)).toBe(true);
		expect(eligible(plan, manual)).toBe(true);
		for (const event of ["push", "workflow_dispatch"]) {
			for (const deny of [
				{ ref: "refs/heads/topic" },
				{ ref: "refs/tags/main" },
				{ protectedRef: false },
				{ repository: "fork/pixel" },
				{ enabled: "" },
				{ validation: "failure" },
				{ validation: "skipped" },
				{ filter: "cancelled" },
			])
				expect(eligible(plan, { event, ...deny }), JSON.stringify(deny)).toBe(false);
		}
	});

	it("binds OIDC only to fixed plan environments and keeps the locked check private", () => {
		expect(plan.permissions).toEqual({ contents: "read", "id-token": "write" });
		expect(plan.strategy?.matrix).toEqual({ target: ["dev", "prod"] });
		expect(plan.environment).toBe(`\${{ matrix.target }}-plan`);
		const step = plan.steps.at(-1);
		expect(step?.env).toMatchObject({ ARM_USE_OIDC: "true", ARM_USE_CLI: "false" });
		for (const key of ["ARM_CLIENT_ID", "ARM_TENANT_ID", "ARM_SUBSCRIPTION_ID"]) {
			expect(step?.env?.[key]).toBe(`\${{ vars.${key} }}`);
			expect(step?.run).toContain(`${key}:?`);
		}
		expect(step?.run).toMatch(
			/terraform plan .*?-lock-timeout=.*-refresh=false .*terraform\.example\.tfvars .*register_resource_providers=false .*\/dev\/null 2>&1/,
		);
		expect(JSON.stringify(plan.steps)).not.toMatch(
			/-lock=false|terraform apply|-out=|upload-artifact|secrets\.|register-ci/,
		);
	});
});

describe("Terraform bootstrap grants", () => {
	it("keeps plan identities out of deployments and deployment identities out of state", () => {
		const source = readFileSync("infra/bootstrap/identity.tf", "utf8");
		const assignments = [
			...source.matchAll(/resource "azurerm_role_assignment" "(\w+)" \{(.*?)\n\}/gs),
		];
		const grants = Object.fromEntries(
			assignments.map(([, name, body]) => {
				const field = (key: string) => body?.match(new RegExp(`^ +${key} += (.+)$`, "m"))?.[1];
				return [name, [field("role_definition_name"), field("principal_id"), field("scope")]];
			}),
		);
		const group = "azurerm_resource_group.env[each.key].id";
		const deploy = "azurerm_user_assigned_identity.github[each.key].principal_id";
		const planner = `azurerm_user_assigned_identity.github["\${each.key}-plan"].principal_id`;
		expect(grants).toEqual({
			state_applyer: [
				'"Storage Blob Data Owner"',
				"data.azurerm_client_config.current.object_id",
				"azurerm_storage_account.tfstate.id",
			],
			github_env: ['"Contributor"', deploy, group],
			github_plan_env: ['"Reader"', planner, group],
			github_plan_state: [
				'"Storage Blob Data Contributor"',
				planner,
				`"\${azurerm_storage_account.tfstate.id}/blobServices/default/containers/\${each.key}"`,
			],
		});
	});
});
