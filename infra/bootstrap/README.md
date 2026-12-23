# Terraform bootstrap (#8)

One-time foundation: remote state in Azure Storage, and GitHub Actions identities that can log in to Azure without a client secret.

This stack is applied **by hand**, from a laptop, by someone with **Owner** on the Pixel subscription. CD (#10) does not apply it.

Do not put secrets in `*.tfvars` or in state. The subscription ID is not a secret.

## What it creates

Bootstrap creates these resources in the Pixel subscription in West Europe.

| Resource | Name |
| --- | --- |
| Resource groups | `pixel-bootstrap`, `pixel-dev`, `pixel-prod` |
| Storage account | `pixelbartfstate` (no shared keys, versioning, 14-day soft delete, GRS) |
| Blob containers | `bootstrap`, `dev`, `prod` |
| Deployment identities | `pixel-github-dev`, `pixel-github-prod` |
| Plan identities | `pixel-github-dev-plan`, `pixel-github-prod-plan` |

Deployment identities keep Contributor on their own resource group and lose state access. The env stacks may grant them access to the Discord token for registration. Plan identities have Reader on their own group and Storage Blob Data Contributor on their own state container for locking. Never set `github_register_principal_id` to a plan identity. See the [permissions matrix](../../docs/infra.md#terraform-permissions).

`pixel-dev` and `pixel-prod` stay as the env resource groups. #9 deploys *into* `pixel-dev`; it does not recreate them.

## Before you apply

1. Install [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) and [Terraform](https://developer.hashicorp.com/terraform/install) 1.11 or later.
2. Sign in as the bootstrap owner and confirm the active subscription matches `subscription_id`.
3. With the GitHub admin, [protect all four environments and main](../../docs/runbook.md#terraform-plan-migration) before creating or expanding federation. Use issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange` and subject `repo:OWNER@OWNER_ID/REPO@REPO_ID:environment:NAME`. Check the immutable IDs privately against GitHub.

## Existing installations

Check the remote bootstrap state privately before applying. If a plan identity already exists outside Terraform, import it and its matching resources by Azure resource ID. For the existing prod planner, confirm the following addresses. Never import an object twice. If already tracked at another address, reconcile the address first.

- `azurerm_user_assigned_identity.github["prod-plan"]`
- `azurerm_federated_identity_credential.github["prod-plan"]`
- `azurerm_role_assignment.github_plan_env["prod"]` for the group Reader grant

The existing state Reader assignment cannot lock. Once protected, create the scoped Contributor grant through `github_plan_state` and retire the redundant Reader assignment with its owner. Check that the only obsolete bootstrap grants removed are `github_state["dev"]` and `github_state["prod"]` on the deployment principals. Stop if the plan would replace deployment identities, state storage or any unrelated resources. Keep all import IDs and plan output private.

## Apply

From the repository root (needs Azure CLI, signed in as Owner or Contributor plus a role that can write role assignments):

```sh
just tf-validate
cd infra/bootstrap
terraform init -backend-config=backend.azurerm.example.hcl
terraform plan
terraform apply
```

The first apply on a new subscription has a chicken-and-egg: the storage account does not exist yet. Apply once with `-backend=false` (local state), then:

```sh
terraform init -migrate-state -force-copy -backend-config=backend.azurerm.example.hcl
```

Later applies use the remote backend. Defaults match Pixel. Override with `terraform.tfvars` (gitignored) only if the storage account name is taken.

`terraform apply` prints `tenant_id` and `github_client_ids`. Keep that output. Do not commit `terraform.tfstate` or `tfplan`.

## GitHub variables (not secrets)

Set `ARM_CLIENT_ID` from `github_client_ids` keyed by the exact GitHub environment name. Use `tenant_id` for `ARM_TENANT_ID` and `subscription_id` for `ARM_SUBSCRIPTION_ID`. Never create a client secret. Only deployment principals appear in `github_principal_ids`.

PRs run without Azure. Follow [activation, verification and rollback](../../docs/runbook.md#terraform-plan-migration) before setting the repository variable `TF_PLANS_ENABLED`. The two plan environments are independent of Deploy dev and Release. No GitHub workflow applies Terraform.

## Recover

- **Lost local state before migration:** do not apply again blindly. Import the resource groups and storage account, or rebuild this stack in an empty subscription only if nothing else exists.
- **Lost remote state:** the storage account has versioning and 14-day blob soft delete. Restore the previous `terraform.tfstate` blob.
- **Revoke GitHub’s Azure access:** delete the federated credential or the user-assigned identity. Workflows fail closed; there is no leftover password.

## What this is not

- Not the Container App, volume, Key Vault, or Tailscale sidecar (`infra/envs/dev`, #9 / #43).
- Not the Container App image rollout (`just deploy dev` for `dev`; [Release](../../.github/workflows/release.yml) after Environment `prod` approval for `pixel-prod`).
- Not Postgres. Pixel’s state is files on a volume.
