import { TIER_LABELS } from "../../core/access.ts";
import { type CapabilityRegistry, eligible } from "../../core/capabilities.ts";
import type { Feature } from "../../core/feature.ts";
import { describeRestrictions } from "../../core/restrictions.ts";

export function createWhoamiFeature(registry: Pick<CapabilityRegistry, "get">): Feature {
	return {
		name: "whoami",
		commands: [
			{
				name: "whoami",
				description: "See what Pixel knows about you",
				access: { minTier: "guest" },
				private: true,
				handler: async ({ principal, availableCommands }) => ({
					embeds: [
						{
							title: principal.displayName,
							fields: [
								{ name: "Access level", value: TIER_LABELS[principal.tier] },
								{ name: `${capitalize(principal.platform)} ID`, value: principal.userId },
								{
									name: "Commands",
									value:
										availableCommands
											.map((c) => `/${c.name}`)
											.sort()
											.join(" · ") || "None",
								},
								{
									name: "Active capabilities",
									value:
										principal.capabilities
											.filter((name) => eligible(registry.get(name), principal.tier))
											.join(", ") || "None",
								},
								...(principal.restrictions?.length
									? [{ name: "Restrictions", value: describeRestrictions(principal.restrictions) }]
									: []),
							],
						},
					],
				}),
			},
		],
	};
}

function capitalize(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}
