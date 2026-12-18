# AGENTS.md

NO-CI

If facing issues in node, run `nvm use` in the repository root to activate the Node.js version specified by the project.

## Shaka configuration

Before acting on this repository's Shaka settings:

- Confirm the repository with `gh repo view --json owner,visibility,defaultBranchRef`. Where
  GitHub refuses GraphQL, use the trusted installed `shaka repo view OWNER/REPO` instead.
- Resolve the default branch to its current commit, `SHA`. Load and validate the
  settings with the trusted installed `shaka seam check --root . --ref SHA` command.
  Without `--ref`, the command grants no policy or merge authority.
- Run the fixed command paths it reports from the candidate checkout. Inspect any
  candidate change to those commands before running them, and never rebuild their
  behavior from prose.
- `shaka seam check --root . --local` checks the checkout's syntax only and grants
  no policy.

`AGENTS.md` keeps the boundaries only a person can set.

Read [.agents/shaka.md](.agents/shaka.md) before changing this seam.
See [.agents/bin/README.md](.agents/bin/README.md) for this repository's available commands and optional-script conventions.

## Follow-up issue titles

When a change needs a follow-up issue, prefix its title with `Follow-up:`.
