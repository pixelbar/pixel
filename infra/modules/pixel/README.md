# Pixel environment module

Reusable Terraform for one Pixel environment (Container App, Azure Files volume, Key Vault, optional Tailscale sidecar). Called from `infra/envs/dev` and `infra/envs/prod`.

Infra secret values (`tailscale-auth-key`, `ghcr-pull-token`) may be passed as ephemeral write-only inputs (`write_secrets`); app secrets are referenced only and written by `just secrets-push` (ADR 0017). Values are never stored in state. Max replicas is 1. No database. On **dev**, after first create, apply ignores the Pixel container image (`just deploy-dev` / `az` owns the pin). On **prod** (#12), apply sets `container_image`.

Keep both Container App definitions at **min=max=1** in Single revision mode. The service uses [an exclusive directory on the share](../../../docs/adr/0027-single-instance.md) to cover the revision overlap. Keep the readiness probe on `/readyz`. A waiting replica can pass it before Discord login so Azure can stop the old owner. Probing `/servingz` here would deadlock the rollout.

See [`infra/envs/dev/README.md`](../../envs/dev/README.md) and [ADR 0009](../../../docs/adr/0009-container-apps-dev.md).
