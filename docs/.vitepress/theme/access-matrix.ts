export const tiers = ["Guest", "Friend", "Member", "Admin"] as const;
export const rows = [
	// Feature, capability, previous minimum, first eligible tier, first automatic tier
	["Suggest places and vote", "/im-hungry", "Member + grant", "Guest", "Guest"],
	["Add a link", "/im-hungry", "Member + grant", "Friend", "Friend"],
	["Wishlist and stock", "/food", "Member + grant", "Friend", "Friend"],
	["Moderate both lists", "", "Admin + grant", "Admin", "Admin"],
	["Fishbot", "/fishbot", "Everyone", "Guest", "Guest"],
	["Send feedback", "/feedback", "Everyone", "Guest", "Guest"],
	["Vote on attendance", "", "Everyone", "Guest", "Guest"],
	["Schedule posts and polls", "schedule-posts", "Member + grant", "Friend", "Admin"],
	["Answer the doorbell", "doorbell", "Friend + grant", "Friend", "Admin"],
	["Control lights", "ha-lights", "Friend + grant", "Friend", "Admin"],
	["Control switches", "ha-switches", "Friend + grant", "Member", "Admin"],
	["Lock or unlock doors", "ha-doors", "Member + grant", "Member", "Admin"],
	["Open building doors", "openr", "Member + grant", "Member", "Admin"],
	["Parking and gate", "parking", "Member + grant", "Member", "Admin"],
	["All listed devices", "ha-admin", "Friend + grant", "Admin", "Admin"],
	["Set space status", "spacestate", "Offline", null, null],
] as const;
