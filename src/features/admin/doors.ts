import { actorLogFields, actorRef } from "../../core/access.ts";
import type { SubcommandDefinition, SubgroupDefinition } from "../../core/command.ts";
import type { Logger } from "../../core/logger.ts";
import type { AccessStore } from "../../core/ports/access-store.ts";
import type { DirectMessenger } from "../../core/ports/direct-message.ts";
import type { ErrorReporter } from "../../core/ports/error-reporter.ts";
import type { KindSwitch } from "../../services/kind-switch.ts";

export const STOP_WARNING =
	"Requests already sent may still take effect. Check the physical doors and gate.";

const SAVE_WARNING =
	"⚠️ I couldn't save the door setting. Door control remains off in memory, but a restart could turn it back on. Shut down Pixel and verify the saved setting before restarting.";

async function alertAdmin(messages: DirectMessenger, id: string, env: string, logger: Logger) {
	try {
		await messages.send(id, `Pixel (${env}) — ${SAVE_WARNING} ${STOP_WARNING}`);
	} catch {
		logger.error(
			{ event: "home.kind_switch_alert_failed", recipient: `discord:${id}` },
			"couldn't deliver a door switch warning to an admin",
		);
	}
}

/** The shared emergency switch for Home Assistant, OpenR and the parking gate. */
export function createDoorsSubgroup(deps: {
	env: string;
	directMessages: DirectMessenger;
	access: { readonly view: Pick<AccessStore["view"], "discord"> };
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
				lines.push(SAVE_WARNING);
				// Don't delay the private reply or other alerts for a slow or closed inbox.
				for (const [id, tier] of deps.access.view.discord) {
					if (tier === "admin") void alertAdmin(deps.directMessages, id, deps.env, logger);
				}
			}
			lines.push(enabled ? "Pixel saved this setting for future restarts." : STOP_WARNING);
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
export function describeDoors(switches: Pick<KindSwitch, "isOn" | "saveFailed">): string {
	if (switches.saveFailed)
		return "⚠️ Door control: **off, unsaved**. Shut down Pixel. A restart could restore an older setting.";
	return switches.isOn("door")
		? "Door control: on"
		: "Door control: **off** (`/admin` → Doors → **Switch door control on**)";
}
