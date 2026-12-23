locals {
  # Keep the existing deployment identities and their OIDC subjects intact.
  github_environments = setunion(local.environments, toset([for env in local.environments : "${env}-plan"]))
}

resource "azurerm_user_assigned_identity" "github" {
  for_each = local.github_environments

  name                = "${var.prefix}-github-${each.key}"
  resource_group_name = azurerm_resource_group.bootstrap.name
  location            = azurerm_resource_group.bootstrap.location
  tags                = merge(local.tags, { env = trimsuffix(each.key, "-plan") }, endswith(each.key, "-plan") ? { access = "plan" } : {})
}

resource "azurerm_federated_identity_credential" "github" {
  for_each = local.github_environments

  name                      = "github-environment-${each.key}"
  user_assigned_identity_id = azurerm_user_assigned_identity.github[each.key].id
  issuer                    = "https://token.actions.githubusercontent.com"
  audience                  = ["api://AzureADTokenExchange"]
  # GitHub immutable OIDC: repo:OWNER@OWNER_ID/REPO@REPO_ID:environment:ENV
  subject = "repo:${split("/", var.github_repository)[0]}@${var.github_owner_id}/${split("/", var.github_repository)[1]}@${var.github_repository_id}:environment:${each.key}"
}

# The identity that applies this stack must be able to read and write blobs
# after shared keys are off (Owner on the subscription is not enough on the data plane).
resource "azurerm_role_assignment" "state_applyer" {
  scope                = azurerm_storage_account.tfstate.id
  role_definition_name = "Storage Blob Data Owner"
  principal_id         = data.azurerm_client_config.current.object_id
}

# Terraform leases the state blob even for a plan. Never grant this to
# the identities used for deployments and command registration.
resource "azurerm_role_assignment" "github_plan_state" {
  for_each = local.environments

  scope                = "${azurerm_storage_account.tfstate.id}/blobServices/default/containers/${each.key}"
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.github["${each.key}-plan"].principal_id
  # The identity exists before Entra has replicated it.
  skip_service_principal_aad_check = true
  depends_on                       = [azurerm_storage_container.state]
}

resource "azurerm_role_assignment" "github_env" {
  for_each = local.environments

  scope                            = azurerm_resource_group.env[each.key].id
  role_definition_name             = "Contributor"
  principal_id                     = azurerm_user_assigned_identity.github[each.key].principal_id
  skip_service_principal_aad_check = true
}

resource "azurerm_role_assignment" "github_plan_env" {
  for_each = local.environments

  scope                            = azurerm_resource_group.env[each.key].id
  role_definition_name             = "Reader"
  principal_id                     = azurerm_user_assigned_identity.github["${each.key}-plan"].principal_id
  skip_service_principal_aad_check = true
}

# Adopt the existing prod planner without replacing its identity or trust.
moved {
  from = azurerm_user_assigned_identity.github_prod_plan
  to   = azurerm_user_assigned_identity.github["prod-plan"]
}

moved {
  from = azurerm_federated_identity_credential.github_prod_plan
  to   = azurerm_federated_identity_credential.github["prod-plan"]
}

moved {
  from = azurerm_role_assignment.github_prod_plan_env
  to   = azurerm_role_assignment.github_plan_env["prod"]
}

moved {
  from = azurerm_role_assignment.github_prod_plan_state
  to   = azurerm_role_assignment.github_plan_state["prod"]
}
