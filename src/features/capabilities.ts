import type { CapabilityDefinition } from "../core/capabilities.ts";
import { homeCapabilities } from "../core/home-access.ts";
import { HOME_KINDS } from "../core/home-kinds/index.ts";
import { DOORBELL_CAPABILITY } from "./doorbell/index.ts";
import { FOOD_CAPABILITY } from "./food/index.ts";
import { IM_HUNGRY_CAPABILITY } from "./im-hungry/index.ts";
import { OPENR_CAPABILITY } from "./openr/index.ts";
import { PARKING_CAPABILITY } from "./parking/index.ts";
import { SCHEDULE_CAPABILITY } from "./schedules/index.ts";
import { SPACESTATE_CAPABILITY } from "./spacestate/index.ts";

/**
 * Every capability that exists. Admins can only grant names listed here, and a
 * command that requires a name that isn't listed stops Pixel from starting.
 *
 * Home Assistant brings `ha-admin` (control any device) and one per kind of device
 * that can be controlled (`ha-lights`, `ha-switches`, `ha-doors`). The per-kind ones
 * come from the kinds themselves, so a new kind brings its capability with it. Add
 * other features' capabilities to the list:
 *
 *   { name: "workshop-laser", description: "Use the laser cutter" }
 */
export const CAPABILITIES: readonly CapabilityDefinition[] = [
	...homeCapabilities(HOME_KINDS),
	SCHEDULE_CAPABILITY,
	SPACESTATE_CAPABILITY,
	PARKING_CAPABILITY,
	OPENR_CAPABILITY,
	FOOD_CAPABILITY,
	IM_HUNGRY_CAPABILITY,
	DOORBELL_CAPABILITY,
];
