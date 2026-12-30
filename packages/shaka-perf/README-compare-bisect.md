# Bisect

`shaka-perf bisect [good-ref] [bad-ref]` repeatedly runs the unified
compare pipeline against candidate experiment commits and reports the first
commit that introduced each regression observed at the bad ref.

The command is designed for local, deterministic investigation after a normal
`compare` run shows a visual, performance, or accessibility regression. It
drives native `git bisect` while adding compare-aware target discovery,
persistence, grouped multi-target verdicts, and category-specific analysis on
top of a stable twin-server setup.

## When to Use It

Use bisect when:

- You have an A/B twin-server setup with control and experiment checkouts.
- A known good ref and known bad ref can bracket the regression.
- The regression is expected to be monotonic: absent at the good ref, present at
  the bad ref, and introduced by one commit in between.
- You want first-bad answers for individual compare targets, not a single
  repository-wide good/bad verdict.

## Basic Flow

Bisect requires clean control and experiment worktrees and an active
twin-server menu. Start the menu with:

```bash
yarn shaka-perf servers
```

When this startup detects a required image rebuild, it stops and recreates the
twin-server containers. Container startup clears their bind-mounted application
state and reruns setup commands, giving bisect a clean environment. If the menu
instead reports that the images are current and reuses already-running
containers, select **Restart containers (resets state)** once before bisect to
guarantee the same clean starting point.

When `twinServers.rebuildCommands` is configured, the menu also shows **Rebuild
experiment in container (rebuildCommands)**. That action is the faster path for
rebuilding experiment application state after source changes: it runs the
commands only in the experiment container and restarts only experiment
processes. It does not recreate either container, so it does not replace the
initial clean-container step above.

Then run bisect from the invocation checkout:

```bash
yarn shaka-perf bisect
```

With no refs, `good-ref` defaults to the configured control checkout's `HEAD`
and `bad-ref` defaults to the configured experiment checkout's `HEAD`. If only
`good-ref` is supplied, only `bad-ref` uses its default. The control checkout
must remain at the resolved good SHA for the whole run.

Explicit refs and optional category narrowing work the same way as `compare`
(`visreg` covers both visual and accessibility regressions):

```bash
yarn shaka-perf bisect <good-ref> <bad-ref> --categories visreg,perf
```

The primary range follows Git first-parent history. A merge commit is one atomic
mainline candidate, so a first-bad merge initially means "introduced to the
mainline here." Complete the primary search first, then optionally investigate
the source side of eligible two-parent merges:

```bash
yarn shaka-perf bisect --resume --investigate-merges
```

You can also pass `--investigate-merges` on the initial command. The primary
result and report are persisted before any child-branch comparisons begin.
Octopus merges remain atomic and are reported as unsupported for source
investigation. Child searches are one level deep; a merge found on the source
branch is reported as `nested-merge`, not recursively investigated.

To iterate without repeating the initial bad-ref comparison, reuse the current
`compare-results/` tree:

```bash
yarn shaka-perf bisect <good-ref> <bad-ref> \
  --categories visreg \
  --reuse-current-results
```

`--reuse-current-results` applies only to bad-ref target discovery. Good-ref
validation, when explicitly enabled, and every Git-selected candidate still rebuild and run
compare normally. The selected categories must already have persisted outcomes in
`compare-results/`; otherwise the command fails with the compare command to run
first.

By default, bisect trusts the control checkout as the good endpoint and lets Git
select the first candidate. To additionally rebuild the experiment at `good-ref`
and compare both sides before the search, opt in with:

```bash
yarn shaka-perf bisect <good-ref> <bad-ref> --validate-good-ref
```

This extra validation can detect control/experiment environment asymmetry, but
it adds another full compare run and is not required for the normal fixed-control
workflow.

The command cannot infer which experiment commit produced a saved
`compare-results/` tree. When reusing results, pass the matching `bad-ref`
explicitly if it differs from the configured experiment checkout's current
`HEAD`. The default refs are resolved from the control and experiment Git
checkouts, not from stale container contents or saved artifacts.

To preview discovery and the next action without starting the search, add
`--dry-run`:

```bash
yarn shaka-perf bisect <good-ref> <bad-ref> \
  --categories visreg \
  --reuse-current-results \
  --dry-run
```

A dry run stops immediately after bad-ref target discovery. It prints every
discovered category, test, viewport, and metric/rule/selector, then shows the
first candidate that native Git would measure next, including its narrowed
categories and exact AB tests, identified by test file plus test name. When
`--validate-good-ref` is also passed, the preview shows that validation as the
next action instead. `summary.json` and
`session.json` record `dryRun: true`, `validateGoodRef`, and the structured
`nextAction`.

`--dry-run` asks `git bisect --no-checkout` for the preview and does not measure
the good ref or any candidate commit. Without
`--reuse-current-results`, it still checks out, rebuilds, and compares the bad
ref so it can discover targets, then restores the original experiment checkout.
Combining both flags is the fast artifact-preview path: it loads the selected
outcomes from `compare-results/` and performs no candidate checkout, rebuild, or
compare run.

## Regenerating a Saved Report

To render the latest bisect report again with the currently installed report
shell, run:

```bash
yarn shaka-perf bisect --report-only
```

Report-only reads `compare-bisect-results/session.json` and
`compare-bisect-results/bisect-report.json`, refreshes the report metadata and
bisect navigation model, and atomically rewrites the JSON sidecar and
`bisect-report.html`. It does not resolve Git refs, discover tests, acquire the
twin-server lease, rebuild or restart the experiment server, or run comparison
engines. Good and bad refs cannot be supplied in report-only mode because the
saved session is authoritative.

The JSON sidecar is required. Current compare-bisect runs write it together
with the HTML report. `--report-only` accepts only the current strict payload;
older report formats are not migrated or interpreted.

Results are written under `compare-bisect-results/`:

```text
compare-bisect-results/
  bisect-report.json
  bisect-report.html
  session.json
  patches/<repair-id>.patch
  bad-ref-tests.json
  summary.json
  decision-log.md
  decision-log.jsonl
  commits/<sha>/compare-results/...
```

- `bisect-report.html` is a portable interactive report built from the bad-ref
  compare cards. Commit-node counters are the visual, performance, and
  accessibility targets whose first-bad SHA is that commit. Selecting a commit,
  unresolved view, or invalid view focuses the matching cards and stage
  sections in the saved HTML; it does not rerun compare.
- `bisect-report.json` is the validated portable payload used to regenerate the
  HTML report. Its renderable artifacts are already stored as data URIs.
- `session.json` is the current strict resumable state recording repository identity,
  compatibility fingerprints, primary and child phases, target observations,
  complete/incomplete attempts, merge queues, rebuild strategy, configured
  repairs, repair application evidence, and failures.
- `patches/` contains immutable copies of configured repair patches. Their
  SHA-256 hashes are stored in `session.json`; resume verifies these copies and
  does not depend on the original source paths.
- `bad-ref-tests.json` is the digest-checked report input used to regenerate the
  HTML report on resume without repeating bad-ref discovery.
- `summary.json` records the final user-facing answer grouped by target status.
- `decision-log.md` is the human-readable trail of the route taken: range setup,
  target discovery, Git candidate choices, target-group splits, fallback decisions,
  and final first-bad conclusions.
- `decision-log.jsonl` contains the same decision trail as structured JSON
  events for tooling or later report rendering.
- `commits/<sha>/` contains the normal compare artifacts for each measured
  candidate commit.

The terminal also prints a compact summary with the status, summary path, target
counts, decision-log path, and first-bad SHA for each found target. During the
run it prints progress messages before server refresh, compare execution,
candidate selection, group splitting, and first-bad conclusions so long-running
perf measurements do not look idle. Git checkout changes reach the experiment
volume through the twin-server menu's normal auto-sync watcher; bisect does not
maintain a second file-copy implementation.

## Configuration

The command reads the same `abtests.config.ts` used by `compare`. Rebuild
commands belong to the twin-server configuration, while container rebuilding
is a bisect policy:

```ts
export default defineConfig({
  // ...
  twinServers: {
    // ...
    rebuildCommands: [
      {
        description: 'Rebuild app assets',
        command: 'yarn build',
      },
    ],
  },
  bisect: {
    rebuildContainer: false,
    repairs: [
      {
        id: 'backport-checkout-test',
        kind: 'test-harness',
        purpose: 'Keep the frozen checkout test runnable on older commits',
        patch: './bisect-repairs/backport-checkout-test.patch',
        appliesTo: { through: 'historical-test-migration' },
        prepareCommands: [],
        cleanupCommands: [],
      },
      {
        id: 'seed-legacy-schema',
        kind: 'data',
        purpose: 'Create and remove seed data required by legacy candidates',
        patch: './bisect-repairs/legacy-seed-hook.patch',
        appliesTo: {
          from: 'legacy-schema-start',
          through: 'legacy-schema-end',
        },
        prepareCommands: [
          { description: 'Seed legacy data', command: 'yarn seed:legacy' },
        ],
        cleanupCommands: [
          { description: 'Remove legacy data', command: 'yarn seed:legacy:clean' },
        ],
      },
      {
        id: 'package-manager-compatibility',
        kind: 'build',
        purpose: 'Keep every evaluated commit compatible with the runner image',
        patch: './bisect-repairs/package-manager-compatibility.patch',
        appliesTo: { all: true },
        prepareCommands: [],
        cleanupCommands: [],
      },
    ],
  },
});
```

- `twinServers.rebuildCommands` are run inside the experiment container after each
  candidate checkout. This is the fast path for apps where an in-place rebuild
  plus server restart is enough.
- `rebuildContainer: true` rebuilds the experiment image for each candidate.
  The current twin-server lifecycle recreates the experiment container after
  that image build while leaving control untouched, so this is slower but safer
  when dependencies or generated assets may change across the range.
- If command refresh fails, compare bisect falls back to the container rebuild path for that
  candidate, recreates the experiment container, and records the fallback in
  `session.json`. Control remains untouched.

### Preconfigured Repair Patches

Use `bisect.repairs` when commits in the search range need a known compatibility
change to remain measurable—for example, backporting a frozen test, repairing a
historical build API, or adding candidate-specific seed setup. This is normal
project configuration and works when the published `shaka-perf` CLI is run in
another repository; it is not tied to the demo app.

- `patch` is resolved relative to the directory containing
  `abtests.config.ts`. At the start of a fresh run, its exact bytes are copied
  into `compare-bisect-results/patches/` and hashed before old result artifacts
  are cleared.
- `appliesTo.commits` names one or more exact refs. Alternatively,
  `{ from?, through }` selects an inclusive first-parent interval; an omitted
  `from` means the primary good commit. `{ all: true }` applies to every SHA
  measured by the session, including endpoints, primary and queued candidates,
  merge second parents, and merge child candidates. The three selector shapes
  are mutually exclusive. Refs are resolved to immutable SHAs when the session
  starts.
- Repairs apply in array order and are removed in reverse order. `kind` is
  descriptive metadata only; all kinds use the same SHA-selected transaction.
- Patches affect only the experiment checkout. They are present for refresh and
  compare, then cleanup commands run and patches are reversed before Git can
  receive a verdict or advance to another candidate.
- `prepareCommands` and `cleanupCommands` run inside the experiment container
  under the active bisect lease. A `data` repair with preparation
  commands requires cleanup commands unless every candidate rebuilds its
  container.
- A patch, preparation, comparison, cleanup, reversal, or final clean-check
  failure leaves the attempt incomplete. The candidate is not marked good or
  bad, native bisect is reset, and the original experiment checkout is restored.

When a repair applies to the bad ref, `--reuse-current-results` is rejected
because ordinary compare artifacts do not carry the repair-set fingerprint.
Run bad-ref discovery through bisect so it can apply and record the
repair.

Repair kinds currently do not select behavior, and there are no CLI repair
flags. This first iteration supports only repairs declared before a fresh run.
It does not capture a patch after a failure or add, change, remove, or supersede
repairs in an existing session. A test-harness repair can backport a frozen test
to older commits, but the test must still be discoverable from the invocation
checkout when the run begins.

## Algorithm

Bisect treats the bad-ref comparison as a collection of independent
regression targets.

1. **Prepare the range.** The command validates clean control and experiment
   checkouts, resolves good and bad refs, and builds the ordered first-parent
   commit list from good to bad. Merge commits stay atomic.
2. **Freeze tests and config.** Test definitions are loaded once from the
   invocation checkout. Candidate commits change the app code, not the test
   definitions. This keeps the search question stable.
3. **Measure or reuse the bad ref.** By default the bad ref is compared first.
   With `--reuse-current-results`, its selected category outcomes are loaded
   from `compare-results/` instead. Every failing visual, performance, or
   accessibility outcome becomes a target with a stable key: category, test
   file, test name, viewport, and subject.
4. **Stop when dry-running.** With `--dry-run`, persist and print the discovered
   targets plus the exact next action: Git's first candidate by default, or good-ref
   validation when `--validate-good-ref` is enabled. No further measurement is
   performed.
5. **Optionally measure the good ref.** With `--validate-good-ref`, any target
   already present when the experiment also runs `good-ref` is marked `invalid`.
   By default this step is skipped because range setup already requires control
   to represent `good-ref`.
6. **Start one grouped native search.** All eligible active targets begin in one
   target group with the same good and bad SHAs. Native `git bisect` selects and
   checks out each candidate on the primary first-parent history.
7. **Share candidate work and split only on divergence.** The command measures
   every target in the active group in one compare run. If all observations have
   the same binary verdict, that verdict advances the native search. If they
   differ, the largest verdict partition continues in the current Git run and
   each remaining partition is persisted as queued work over its narrowed SHA
   range. Equal-size ties use a stable category-and-target ordering. The queue
   rejects duplicate pending ranges as a scheduler invariant instead
   of trying to merge unrelated decision histories.
   Exact `(test file, test name)` pairs are deduplicated, so different tests in
   one file remain independently selectable and equal names in different files
   remain distinct.
8. **Let Git conclude each group.** When native Git reports the first bad commit,
   that SHA is assigned to every target still in the group. The next queued group
   then starts a fresh native search using its persisted SHA boundaries.
9. **Optionally investigate merges.** After every primary category and target is
   complete and reported, validate the second parent of each two-parent
   first-bad merge. Targets absent there are `merge-introduced`; reproducing
   targets are narrowed from merge-base to second parent with the same grouped
   native search. Nested merges remain atomic in that child run.

## Resuming Safely

Resume always uses the latest `compare-bisect-results/session.json`:

```bash
yarn shaka-perf bisect --resume
```

`--resume` rejects positional refs and fresh-only flags such as
`--reuse-current-results`, `--dry-run`, and `--validate-good-ref`. Before taking
the twin-server lease or changing a checkout, it validates the current strict schema,
canonical repository roots and Git common directories, origins, clean checkout
states, immutable range SHAs, config and URL overrides, selected categories,
frozen `(test file, test name)` pairs, and rebuild strategy. Moved, dirty, or
incompatible sessions fail with a fresh-run instruction. Older session shapes
are rejected rather than migrated or normalized into the current shape.

Configured patch source files are not reread on resume. The persisted repair
metadata and copied patch artifacts are authoritative, and every stored patch
must still exist and match its recorded SHA-256 hash before the lease is
acquired. Therefore a session can resume after the original patch source is
removed, while a missing or modified stored artifact fails safely. Report-only
rendering uses saved metadata and does not require patch bytes because it never
measures a commit.

Completed observations are never compared again. A crashed `running` attempt is
loaded as `incomplete` and retried without advancing its target group. Resume
starts a fresh native Git bisect run from each persisted group's already-narrowed
good and bad boundaries. Persisted decisions remain audit history rather than
commands replayed into Git. Resume does not assume transient `.git/BISECT_*`
files survived interruption, `git bisect reset`, or worktree cleanup. Candidate
source changes continue through normal twin-server auto-sync. A fully complete
session prints its saved results without acquiring a lease.

Group tie-breaking is category-prioritized (`visreg`, `perf`, then
`accessibility`) and deterministic within each category. Cached target/SHA
observations are reused, so already completed measurements are not repeated.

### Core Invariants

The implementation keeps a few invariants simple on purpose:

- **One fixed control.** Control represents the baseline behavior for the whole
  run. Only the experiment checkout moves.
- **One frozen test set.** The config and `.abtest.ts` definitions come from the
  invocation checkout and do not change as candidate commits are checked out.
- **One persisted range per target group.** Every unresolved group owns good and
  bad SHAs plus its ordered native verdict decisions. Divergent targets move to
  independently resumable queued groups.
- **Evidence is explicit.** A candidate only changes a group when the
  requested target is actually observed in that candidate's compare output.
- **Artifacts are durable.** Each measured SHA writes normal compare artifacts
  plus JSON session state so a failed run can be inspected after the fact.
  Configured repair bytes are session artifacts too, rather than transient Git
  state or files that must remain at their original config-relative paths.

These invariants make the result auditable: for any target in `summary.json`,
you can walk the observations in `session.json` and see why its group moved.
For a narrative view, read `decision-log.md`; for exact event payloads, read
`decision-log.jsonl`.

### Group Scheduling Details

Each native search has one binary good/bad verdict, but a compare measurement
can produce a verdict per target. The group scheduler bridges those models:

1. Start all targets that share a range in one native Git bisect run.
2. Run one narrowed compare for the group's categories and exact `(test file,
   test name)` selections at Git's candidate.
3. Continue the current native run with the verdict held by the largest target
   partition.
4. Persist every other verdict partition as a queued group with its narrowed
   good and bad SHAs.
5. Repeat splitting as needed and finish queued groups in deterministic order.
   Duplicate pending ranges fail loudly because normal group splitting produces
   disjoint ranges.

This retains shared browser work until targets actually disagree while still
allowing different first-bad SHAs in one overall compare-bisect session.

### Implementation Ownership

The implementation mirrors the compare pipeline's declarative composition:

- `execution-services.ts` is the composition root for concrete Git,
  twin-server, comparison, artifact, decision-log, and restoration adapters.
- `session.ts` owns the command-level lifecycle: discovery, optional endpoint
  validation, primary search, optional merge investigation, and cleanup. It
  creates fresh per-execution cancellation state even when service objects are
  reused for resume.
- `CompareBisectSession` is the single live session owner. `PrimaryPhaseStore`
  and `MergePhaseStore` install phase-specific state through that owner, which
  writes durable session state before decision logs and reports.
- `NativeBisectPhaseRunner` owns the generic start/evaluate/classify/mark/reset
  loop. `CandidateEvaluator` only verifies Git's selected candidate, refreshes
  the experiment, and runs compare; it never changes `HEAD` or persists state.
- `TargetGroupQueue` owns pending-range uniqueness. Completed attempts, target
  observations, and any resulting group partition are installed in one phase
  transition before the runner gives Git a good or bad verdict.
- `EndpointValidator` and `ExactCheckout` own bad-ref discovery plus explicit
  good-ref and merge-parent positioning. They are not available to native
  search traversal.
- `MergeInvestigationRunner` applies the same phase runner and store contract to
  eligible merge-source ranges.

This separation makes the persistence boundary explicit: Git never advances on
a candidate verdict until the complete classification is durable. A report
rendering failure cannot turn completed comparison work back into an unrecorded
attempt.

## Design Decisions

### Grouped Target Bisect

Native Git bisect asks one question: "is this commit good or bad?" Compare output
can contain several unrelated regressions introduced by different commits.
Bisect therefore shares one native run while targets agree, then splits
and queues divergent target groups. It can return different first-bad SHAs for
visual, performance, and accessibility issues without starting one full search
per target up front.

### Fixed Control, Moving Experiment

The control side stays pinned to the known good behavior while only the
experiment side moves through candidate commits. This preserves the A/B compare
mental model and avoids turning the command into two independent historical
audits.

### Frozen Tests

Tests are loaded once from the invocation checkout. That means a candidate commit
cannot silently change the assertion definition, selector, viewport list, or
threshold being used to judge itself. If the tests need to change, run bisect
from a checkout with the desired test definitions.

### Fail Closed on Missing Evidence

Infrastructure errors, compare-stage failures, and missing target measurements
do not classify a candidate as good or bad. The session is marked `failed`, the
candidate run records the error, and the user can inspect the normal compare
artifacts. This avoids false first-bad answers from partial data.

This also means compare bisect does not infer that a target is absent just because a broader
compare run failed before producing that target's result. The absence must be
measured, not guessed.

### Twin-Server Source Synchronization

Compare bisect does not copy candidate source files itself. Native Git moves the
experiment checkout, and the normal twin-server auto-sync path propagates those
checkout changes into the experiment container. Before rebuilding or restarting
the experiment, the server-side bisect refresh waits for pending auto-sync work
to settle. This keeps file ownership, deletion safety, and Docker build-context
rules in one twin-server implementation.

### Refresh Strategy

Compare bisect uses the active `shaka-perf servers` menu as the process manager. For each
session, it acquires a compare-bisect lease from that menu. The lease rejects
unrelated menu lifecycle actions until bisect cleanup releases it, while source
propagation remains owned by the menu's normal auto-sync machinery. For each
candidate, the leased session either:

- Runs configured experiment-side rebuild commands and restarts the servers, or
- Rebuilds the experiment image when `rebuildContainer` is enabled or when
  command refresh fails, then recreates the experiment container through the
  existing menu lifecycle. The control container stays fixed.

This deliberately reuses the existing local server workflow instead of adding a
second process supervisor or source-copy path for bisect.

The lease includes the owning bisect process ID. If that process is interrupted,
the menu reaps the abandoned lease the next time a proxied action checks it, so
an aborted bisect does not permanently block normal server actions.

### Restoration

The command leaves control fixed and restores the experiment checkout to its
original branch or detached SHA after success, failure, or interruption. If a
different candidate reached the experiment volume, normal twin-server auto-sync
propagates the restored checkout and the experiment side is refreshed again.

Cleanup is best-effort but conservative: the primary bisect error is preserved,
and cleanup failures are reported separately so users can restore the checkout
or server state manually if needed.

## Limitations

- Compare bisect assumes target behavior is monotonic across the selected range.
- Compare bisect fails rather than implementing `git bisect skip` for flaky or unmeasurable
  commits.
- Compare bisect depends on an active `shaka-perf servers` menu session for the bisect lease
  and refresh actions.
- Its container fallback rebuilds the experiment image and recreates the
  experiment container through the existing twin-server menu lifecycle.

## Output Interpretation

Target statuses:

- `found`: The target was absent at the good boundary, present at the bad
  boundary, and the adjacent bad commit is the first bad SHA.
- `invalid`: The target was already present at the good ref, so the range does
  not bracket it.
- `active`: The target was still unresolved when the session failed.

Candidate run fields:

- `requestedCategories` and `requestedTests` describe the narrowed compare work
  for that SHA, including the exact test file and test name for every selected
  AB test.
- `refreshMode` and `usedFallback` describe how the experiment side was rebuilt
  or restarted.
- `infrastructureError` means the candidate was not used as evidence.
- `repairIds`, `repairSetFingerprint`, and repair application evidence identify
  the ordered repair set and whether apply, prepare, cleanup, and reversal
  succeeded. The same evidence is surfaced in session state, summaries,
  decision logs, and reports.
