import { actorLogFields, actorRef } from "../../core/access.ts";
import type { SubcommandDefinition, SubgroupDefinition } from "../../core/command.ts";
import type { ErrorReporter } from "../../core/ports/error-reporter.ts";
import type { KindSwitch } from "../../services/kind-switch.ts";

export const STOP_WARNING =
	"Requests already sent may still take effect. Check the physical doors and gate.";

/** The shared emergency switch for Home Assistant, OpenR and the parking gate. */
export function createDoorsSubgroup(deps: {
	switches: Pick<KindSwitch, "set" | "isOn">;
	reporter: Pick<ErrorReporter, "breadcrumb">;
}): SubgroupDefinition {
	const subcommand = (on: boolean): SubcommandDefinition => ({
		name: on ? "on" : "off",
		description: on
			? "Switch door control from Pixel back on"
			: "Switch door control from Pixel off for everyone, at once",
		access: { minTier: "admin" },
		private: true,
		handler: async ({ principal, logger }) => {
			const by = actorRef(principal);
			const { changed, saved } = deps.switches.set("door", on, by);
			const enabled = deps.switches.isOn("door");
			const state = enabled ? "on" : "off";
			// Logged here, on the command's logger, so it names the admin (ID plus names)
			// and carries the command, like every other admin action.
			logger.warn(
				{
					event: "home.kind_switched",
					kind: "door",
					on: enabled,
					requestedOn: on,
					changed,
					saved,
					...actorLogFields(principal),
				},
				saved ? `door control switched ${state}` : "door switch save failed, control is off",
			);
			deps.reporter.breadcrumb("home.kind_switched", `doors ${state}`, {
				user: by,
				saved: String(saved),
			});
			const lines = [
				changed
					? `Door control from Pixel is now **${state}**.`
					: `Door control from Pixel was already **${state}**.`,
			];
			if (!saved) {
				lines.push(
					"⚠️ I couldn't save the switch. Door control remains off. Check the logs and storage before enabling it.",
				);
			}
			lines.push(
				enabled ? "Pixel starts with door control off after every restart." : STOP_WARNING,
			);
			return { text: lines.join("\n"), private: true };
		},
	});
	return {
		name: "doors",
		description: "Switch door control from Pixel on or off (admins only)",
		access: { minTier: "admin" },
		subcommands: [subcommand(false), subcommand(true)],
	};
}

/** The line `/admin` shows for door control. */
export function describeDoors(switches: Pick<KindSwitch, "isOn">): string {
	return switches.isOn("door")
		? "Door control: on"
		: "Door control: **off** (`/admin` → Doors → **Switch door control on**)";
}
