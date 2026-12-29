import { expect, it } from "vitest";
import { rows, tiers } from "../../docs/.vitepress/theme/access-matrix.ts";
import { TIERS } from "../../src/core/access.ts";
import { CAPABILITIES } from "../../src/features/capabilities.ts";

it("keeps the docs matrix in step with every registered capability", () => {
	expect(tiers.map((tier) => tier.toLowerCase())).toEqual(TIERS);
	const grants = rows.filter(([, key]) => key && !key.startsWith("/"));
	expect(grants.map(([, key]) => key).sort()).toEqual(CAPABILITIES.map((c) => c.name).sort());
	for (const { name, minTier, dormant } of CAPABILITIES) {
		const row = grants.find(([, key]) => key === name);
		expect(row?.[3]?.toLowerCase(), name).toBe(dormant ? undefined : (minTier ?? "friend"));
		expect(row?.[4], name).toBe(dormant ? null : "Admin");
	}
});
