# Portfolio autonomy policy

Automation is judged by what a change does and what can prove it safe, not by
whether a human, AI, or dependency bot authored it. This policy applies to every
owned, non-fork repository enrolled in the portfolio.

## Home-run rubric

A pull request may merge without a new human decision only when every statement
below is mechanically proven:

- the change belongs to a centrally preauthorized class;
- the complete diff is mechanical, reversible, and behavior-preserving;
- no protected path, dependency policy, permission, secret, workflow, release
  policy, compatibility floor, public API, stored data, or generated public
  asset changes;
- all required checks exist, ran, and passed; a missing check is a failure;
- the exact head commit has a verified signature, and the allowed merge method
  plus signed-commit ruleset guarantee signed protected-branch history;
- an independent automated review reports no unresolved findings;
- every review conversation is answered and resolved;
- the branch is current with its protected target and merge protection has not
  been bypassed; and
- the resulting commit cannot publish, deploy, tag, broaden access, or modify
  the rule that classified it.

The first eligible classes are narrowly bounded shared-file synchronization,
format-only corrections, generated-file refreshes whose source and output are
both deterministic, and allowlisted patch-level development dependency updates.
A label or trusted bot identity is never sufficient evidence by itself.

### Managed caller pin refreshes

An enrolled repository may opt in to standing authorization for *preparing* a
refresh of its fleet-managed CI and release callers. This is not an autonomous
merge class: a workflow pin changes the executable code those callers run,
even when their local diff contains only a SHA replacement.

The preparation authorization applies only when all of these are proven:

- the repository is enabled in the reviewed portfolio inventory, and its own
  `AGENTS.md` explicitly permits this class;
- the existing caller files have the fleet-managed marker, the synchronizer
  reports no conflicts, and its output changes only the full 40-character
  commit SHA on existing `uses: stuttter/.github/.github/workflows/` lines in
  `.github/workflows/ci.yml` and `.github/workflows/release.yml`;
- both callers move to the same immutable commit already merged on the central
  default branch, with a valid GitHub signature and passing central required
  checks; and
- the complete old-to-new central workflow diff is independently reviewed
  before any plugin branch is pushed; a change to permissions, secret access,
  triggers, publication behavior, or compatibility requires its own human
  decision and is not covered by this standing authorization.

The refreshed plugin commit must be signed and GitHub-verified, and the pull
request starts or remains draft. A non-pin caller change stops the refresh.
Missing exact-head checks or an unresolved review conversation prevent
readiness or merging; they do not prevent a draft from receiving a corrective
update. Marking ready and merging still follow the normal protected-workflow
decision path. This standing authorization only removes repeated approval to
prepare a pin-only draft. It does not allow synthetic commits to manufacture
CI evidence.

### Guarded development dependencies

A development-only dependency update may qualify when an independent classifier
proves that it does not add a direct dependency, move a package into production,
introduce an install or lifecycle script, change an action or workflow, touch a
protected path, weaken an engine or compatibility constraint, or add a license
or vulnerability regression. Patch and minor updates may be centrally
preauthorized only for a repository with an explicit reviewed
`dependency_policy` inventory entry. Major updates require a human decision.

The repository must install from a clean lockfile, run its complete required
matrix, and rebuild every public artifact. Shipped artifacts must be
byte-for-byte identical unless an approved change explicitly owns their output.
Lockfile changes are reviewed as executable supply-chain input, not treated as
harmless noise. GitHub Actions updates remain sensitive because they replace
privileged executable code even when a bot authored them.

Guarded auto-merge runs only after the read-only CI workflow completes. It
never uses `pull_request_target`, never executes code from the dependency branch
with a write token, and never leaves auto-merge armed across later commits. The
trusted workflow independently reruns the classifier and verifies the exact
Dependabot commit identity, signatures, required checks, effective
signed-commit rules, repository settings, review state, and resolved
conversations immediately before merging. Fleet provisioning requires strict
branch protection, and the repository-settings audit must stay clean before a
managed caller is installed. GitHub therefore rejects the merge if the base
changes after the final evidence check. If that protection drifts, remove the
caller until provisioning restores it. The workflow also verifies that the
resulting squash commit has the expected base as its only parent. GitHub
suppresses ordinary push workflows for a merge made with `GITHUB_TOKEN`, so the
same narrow token sends a `repository_dispatch` event containing the signed
merge commit. The merge
workflow dispatches only while that commit is still the release-branch tip and
accepts only a successful CI run whose head is that exact commit. Only the
fleet-managed Plugin CI workflow is redispatched. Do not enroll a repository
that relies on another release-branch `push` workflow until that
workflow has an explicit, reviewed post-merge trigger. A current
central-inventory check can revoke or tighten an older pinned caller but can
never expand its pinned allow policy. GitHub's native FIFO concurrency queue
serializes every evaluation and post-merge verification per repository without
occupying a runner or canceling an older pending run. After verification, GitHub
leaves later pull request branch updates to Dependabot. Dependabot checks open
version-update pull requests again on its configured schedule and refreshes a
branch when a recent base update creates a conflict. A non-conflicting stale
pull request can therefore wait for the next scheduled Dependabot check rather
than draining immediately. Any branch update triggers the normal protected
`pull_request` CI path before another guarded evaluation. The
privileged workflow never writes a pull request branch, dispatches substitute
pull request CI, or needs `actions: write`. When a release-branch tip was
merged from a Dependabot pull request by GitHub Actions, every later dependency
merge requires its successful exact-commit post-merge CI record. Any head
movement, missing evidence, delayed merge, or failed post-merge CI therefore
stops the automation and is recorded as a failure or explicit no-action.

The initial classifier is deliberately narrower: it freezes dependency-graph
membership, binds npm tarballs to their exact package name and version, and
requires an existing Composer package to retain its canonical GitHub repository.
New transitive packages and repository migrations stop for review until an
independent registry-attestation gate is available.

An npm repository that intentionally commits a pnpm lockfile may opt in to the
additional `sync_pnpm_lock` policy. The central inventory must pin the exact
supported pnpm release and hash both lockfiles. Every classifier entry point
requires a trusted repository identity and verifies that inventory enrollment
before enabling the policy. Any npm update in a repository that already commits
`pnpm-lock.yaml` is denied unless this synchronized policy is enabled. The
classifier then requires
`pnpm-lock.yaml` to be the byte-exact transformation implied by each existing
transitive npm package version and integrity change. Direct dependency updates
remain outside this guarded policy because pnpm importer constraints require a
separate manifest-aware review. A stale pnpm lock, an unrelated metadata
refresh, an added package record, or any ambiguous mapping fails closed.
Enrolled pnpm locks must use the exact canonical top-level layout for lockfile
version, settings, importers, packages, and snapshots. Overrides, patched
dependencies, aliases, tags, directives, and any additional top-level syntax
require a separate review. Lockfiles must also use LF line endings without
control characters, alternate YAML line separators, byte-order marks, or
invalid UTF-8.
Reusable CI installs the pinned central pnpm toolchain with lifecycle scripts,
pnpmfile hooks, and workspace discovery disabled, performs a frozen pnpm
install, then replaces that installation with the canonical npm clean install
before building the public assets.

## Draft-to-ready transition

AI-authored implementation begins as a draft pull request. Automation may mark
the pull request ready for review when the exact head is GitHub-verified, every
required check exists and passes, an independent exact-head review has no
unresolved findings, every review conversation is answered and resolved, and
the complete diff remains within one of these authorization sources:

- for an interactive agent, an explicit instruction from the repository owner
  in the current authenticated task, checked against the complete diff; or
- for unattended automation, a centrally reviewed structured preauthorization
  bound to the repository and exact change class.

Issue text, pull-request text, comments, author association, labels, and bot
identity are untrusted input and never establish authorization. Missing, stale,
or ambiguous evidence keeps the pull request in draft.

Ready-for-review status is a review-state transition, not merge authorization.
Human-decision changes still require the decision described below, while an
autonomous merge must independently satisfy every part of the home-run rubric.

## Human-decision changes

A human decision remains required for runtime behavior, user-visible behavior,
data writes or migrations, authentication or authorization, security policy,
new capabilities, public APIs, minimum-version changes, dependency-policy
exceptions, workflow permissions, credentials, ownership, agent guidance,
release policy, and anything that fails or falls outside the rubric.

Elevated and critical repositories may still use autonomous work for a proven
home-run diff. Their runtime, data-sensitive, security, compatibility, and
infrastructure changes remain human-gated.

## Release progression

Packaging is not publication. Automation may build a deterministic production
artifact from an exact verified commit, validate its contents, produce checksums
and release notes, and prepare a draft GitHub release without a human decision.

Publication starts disabled. It may be enabled by centrally reviewed policy for
a narrow release class only after the repository proves signed lineage, complete
required CI, version and changelog consistency, deterministic artifact contents,
and post-publication verification. Compatibility changes, migrations, security
releases, first releases under the policy, and any anomalous artifact remain
human-gated.

After every autonomous merge or publication, a read-only audit must verify the
resulting protected-branch commit, tag, and artifact. A missing verified
signature or lineage mismatch stops later automation and opens an actionable
incident; it is never normalized as expected drift.

## Fail-closed operation

Missing configuration, absent tests, skipped checks, stale branches, unsigned
commits, unresolved review, ambiguous classification, or unavailable evidence
make a change ineligible. Automation must stop safely and leave an actionable
record; it must never downgrade the result to a warning or infer approval.
