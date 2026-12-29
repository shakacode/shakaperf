# shaka-perf twin-servers

Docker-based A/B performance testing infrastructure. Runs two identical servers side-by-side — a **control** (baseline branch) and an **experiment** (your branch) — so you can measure the performance impact of your changes.

> **First time?** See [SETUP-twin-servers.md](./SETUP-twin-servers.md) for step-by-step instructions on adding twin-servers to your project.

## Usage

The fast path: one command detects whether the Docker images are stale (mtime
of any non-`.dockerignore`d file in the build context vs the image's creation
time), rebuilds if needed, starts containers, then starts servers.

```bash
cd your-app

# Detect changes → rebuild if needed → start containers → start servers
shaka-perf servers

# Visit:
#   Control:    http://localhost:3020
#   Experiment: http://localhost:3030
```

Need finer-grained control? Each step is a subcommand:

```bash
shaka-perf servers build              # Build both Docker images
shaka-perf servers start-containers   # Start containers
shaka-perf servers start-servers      # Start servers via Overmind
```

### Iterating on Changes

Docker volumes are bind-mounted to host directories, so you can sync changes
without rebuilding images: stop servers (Ctrl+C on Overmind), run
`sync-changes experiment`, any app build step through `run-cmd`, then
`start-servers` again. See [Syncing Changes](#syncing-changes) for what sync
does and does not do.

## Architecture

### Control vs Experiment

- **Control:** Built from the baseline branch (typically `main`). This is your reference point.
- **Experiment:** Built from your current branch. This is what you're measuring.

Both run in **production mode** from the same Dockerfile; the only difference
is the `PERF_EXPERIMENT` environment variable. How to write that Dockerfile,
the Procfile, and the compose file is in
[SETUP-twin-servers.md](./SETUP-twin-servers.md).

### Ports

| Service           | Host | Container |
|-------------------|------|-----------|
| Control server    | 3020 | 3000      |
| Experiment server | 3030 | 3000      |

The host ports above are the defaults assigned in the generated
`abtests.config.ts`:

1. **`SHAKAPERF_CONTROL_PORT` / `SHAKAPERF_EXPERIMENT_PORT`** — pin an exact
   pair (e.g. in CI). Both must be set; a lone one is ignored.
2. **`CONDUCTOR_PORT`** (exported per workspace by
   [Conductor.build](https://conductor.build)) — the first of [10 consecutive
   ports the workspace owns exclusively](https://docs.conductor.build/tips/conductor-env);
   the template takes control = base, experiment = base + 1, so concurrent
   agents in separate workspaces never collide. This lives in the template, not
   in shaka-perf: the config is plain TypeScript, so any other per-machine
   override is a one-liner you write there yourself.
3. **Otherwise `assignPortsAutomatically`** — start from the preferred pair
   (3020 / 3030), shift both up together (preserving the gap) until a free pair
   is found, then remember it per project in `~/.shaka-perf/ports.json` so it
   stays stable across runs.

### Side checkouts

`experimentDir` and `controlDir` are side checkouts. If `experimentDir` points to another checkout, Docker images build from that checkout and the matching control checkout, while the Procfile, optional `composeFile`, compose project name, image names, and host volume namespace stay tied to the local project directory running the command.

## CLI Reference

### Default (`servers` with no subcommand)

```bash
shaka-perf servers
```

Orchestrates a full session:
1. For each image (experiment and control), detects whether it's stale —
   any non-`.dockerignore`d file in its build context has `mtime` newer than
   the image's `.Created` timestamp — or missing entirely. Experiment is
   checked against `dockerBuildDir`; control against the equivalent path
   inside `controlDir`.
2. If one side is stale, that target is rebuilt. If both are stale, both
   are rebuilt. Containers are stopped first, then restarted on the fresh
   image.
3. If nothing is stale: starts containers only if they're not already
   running.
4. Starts servers via Overmind (blocks until Ctrl+C).

If `controlDir` doesn't exist yet (you haven't cloned the baseline branch),
the mtime check for control is skipped — `build` will prompt you to clone
when it runs.

### Build

```bash
shaka-perf servers build                          # Build both images in parallel
shaka-perf servers build --target experiment      # Build only one
shaka-perf servers build --no-cache               # Build without Docker layer cache
shaka-perf servers prune-cache                    # Prune only this project's build cache
shaka-perf servers prune-cache --images           # Also remove control/experiment images
```

Twin-server builds use an auto-created `docker-container` Buildx builder named
from the project slug. Control and experiment share that cache with each other,
but not with other projects. `prune-cache` clears the isolated builder cache
without touching other Docker build caches or the project's tagged images.
Add `--images` to also remove the configured control and experiment images.
Image removal is not forced; stop containers that still reference the images
before retrying.

### Checking Out Branches

```bash
# Put the experiment on a branch and control on its merge base with origin/main
shaka-perf servers checkout feature-x

# Move one side on its own (branch, origin/<branch>, or commit)
shaka-perf servers checkout control main
shaka-perf servers checkout experiment feature-x
```

Each checkout fetches, switches, and fast-forwards to upstream; it refuses to
pull when the local branch and its upstream have diverged. After the default
checkout, rebuild both images (`shaka-perf servers build`), then run
`shaka-perf servers start-containers` and `shaka-perf servers start-servers`.
After moving only one side, you can limit the build to that side with
`build --target control` or `build --target experiment` before restarting.

### Syncing Changes

```bash
shaka-perf servers sync-changes experiment
shaka-perf servers sync-changes control
```

`sync-changes` copies changed worktree files (staged, unstaged, and untracked)
into the container over the bind mount; it runs no build and restarts nothing.
App build steps go through `run-cmd`, e.g.
`shaka-perf servers run-cmd experiment "bundle exec rake assets:precompile"`.
Three traps make a run measure code you did not mean to measure, often as a
clean "no difference":

- `start-containers` clears synced files; sync again after it.
- Reverting a synced file to `HEAD` makes it no longer a changed file, so the
  container keeps the undone edit. To start clean, run `start-containers` and
  `start-servers`, then sync and build again.
- A committed change is not a worktree change. After committing, rebuild the
  experiment image with `servers build --target experiment`, then rerun
  `start-containers` and `start-servers` before measuring.

To confirm the experiment served your change, grep the built output inside the
container (`shaka-perf servers run-cmd experiment "grep -rl '<string>' <build-output-dir>"`),
or check that a bundle's name or size differs between
`control_network_activity.txt` and `experiment_network_activity.txt` in the
test's artifacts.

Manual sync, running-menu auto-sync, and `copy-changes-to-ssh` always leave
`audit-results/`, `compare-results/`, and `compare-bisect-results/` on the host
by default. These defaults ship with the `shaka-perf` CLI, so they also apply
when the CLI is installed in another project. Override either list in
`abtests.config.ts`:

```ts
twinServers: {
  // ...
  copyIgnore: {
    folders: [
      'audit-results',
      'compare-results',
      'compare-bisect-results',
      'tmp/traces',
    ],
    files: ['debug.log'],
  },
},
```

Paths use gitignore pattern syntax and are relative to the Git repository root.
Supplying `folders` or `files` replaces that corresponding default list.

### Everything else

`start-containers`, `stop-containers`, `run-cmd`, `run-cmd-parallel`,
`get-config`, `copy-changes-to-ssh`, `forward-ports`, `customize-docker-compose`,
and `say` do what `shaka-perf servers --help` says; each subcommand's `--help`
lists its arguments and flags.
