# 0018. A workflow deploys a branch or pull request to dev

* Status: accepted
* Date: 2026-10-24

## Context

ADR 0010 made `just deploy dev` on a laptop the only way onto Azure `dev`, after a first pass that rolled every pull request onto it fought local testing: there is one replica, and each push replaced what someone was testing. Since then, putting a branch on the Pixel Dev bot has needed a laptop with Docker, `gh` with `write:packages`, `az` on the subscription and a `.env.dev`, which shuts out reviewers and anyone away from the Mini. Bootstrap already gives GitHub Environment `dev` an OIDC identity (`pixel-github-dev`) with Contributor on `pixel-dev`, unused for CD.

## Decision

- **A `Deploy dev` workflow** ([`.github/workflows/deploy-dev.yml`](../../.github/workflows/deploy-dev.yml)), `workflow_dispatch` only, takes a pull request number, branch or SHA (empty: the branch it was run from). `just deploy-remote dev <ref>` starts it from `main`'s definition. Pushes and pull requests never start it, so ADR 0010's reason for not deploying PRs still holds: nothing replaces the dev bot unless a person asks.
- It does what a Release does, for dev and without a version: `just check` on that commit, GHCR `:<sha>` and `:dev` (never `:main` or `:vX.Y.Z`), the no-secrets image check, `az containerapp update` on `pixel-dev` with min=max=1 in Environment `dev` (refusing unless the app has `PIXEL_ENV=dev`), dev slash commands, and a Sentry release in environment `dev`. No changelog cut, tag or GitHub Release. No Terraform apply.
- **Only this repository's branches.** A pull request from a fork is refused: its code would run with the Pixel Dev token. A maintainer who has read it can push it here first.
- **One Environment `dev` approval** covers deployment and registration. The `deploy` job uses one Azure login and checks the configured image and replica settings before registering commands from the same commit. As in [ADR 0014](0014-release-registers-commands.md), `github_register_principal_id` in `infra/envs/dev` gives `pixel-github-dev` Key Vault Secrets User on `discord-token` only, and the job reads the app ID, guild and token reference from the running `pixel-dev`.
- Runs share one concurrency group and queue, never cancel.
- `just deploy dev` stays, for a working tree that isn't pushed.

This **supersedes** the "CI does not roll PRs onto `dev`" clause of ADR 0010. Everything else in it stands.

## Consequences

- A maintainer applies `infra/envs/dev` once with `github_register_principal_id` set (`az identity show -g pixel-bootstrap -n pixel-github-dev --query principalId -o tsv`). Until then registration fails after the image has rolled. Use `just register dev` from the deployed commit to retry registration alone. Rerunning the job requires a new approval and repeats deployment.
- Review the resolved commit before approving. Code from that commit runs with the Pixel Dev token during registration and can act as the bot in the test guild.
- A deploy replaces whatever `pixel-dev` runs, including a laptop `just deploy dev`. Say so in the team chat before running one.
- `:dev` and `:<sha>` may be overwritten by a later build of the same SHA, as with `just deploy dev`.
