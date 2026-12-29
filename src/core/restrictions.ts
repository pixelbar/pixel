/** A restriction can only take access away. Administrative recovery stays available. */
export const RESTRICTABLE = ["im-hungry", "food", "fishbot", "attendance", "feedback"] as const;
export type RestrictedFeature = (typeof RESTRICTABLE)[number];
export type Restriction = { feature: RestrictedFeature; until?: string };

export const FEATURE_LABELS: Record<RestrictedFeature, string> = {
	"im-hungry": "Places to eat",
	food: "Food wishlist",
	fishbot: "Fishbot",
	attendance: "Attendance votes",
	feedback: "Feedback",
};

export function activeRestrictions(restrictions: readonly Restriction[] = [], now = Date.now()) {
	return restrictions.filter((r) => r.until === undefined || Date.parse(r.until) > now);
}

export function describeRestrictions(active: readonly Restriction[]) {
	return active
		.map(
			(r) =>
				FEATURE_LABELS[r.feature] +
				(r.until ? ` until <t:${Math.floor(Date.parse(r.until) / 1000)}:f>` : " until lifted"),
		)
		.join("\n");
}
