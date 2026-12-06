# FinSync Ji AI Studio Lab — Development Handoff

## Independent experimental checkpoint

- Repository: https://github.com/caricaturedlampoon/FinSync-Ji-AIStudio-Lab.git
- Checkout: independent lab containing the imported shared Android/Web source,
  Firebase Rules/configuration, tests and retained audit evidence.
- Branch: `main`.
- Checkpoint before this task: `745a59504894292e4c945dc51fd3816de338a362`.
- This task adds a lab-only runtime isolation safeguard; final commit and remote
  checkpoint are recorded by the resulting Git history.
- This repository is not the authoritative product repository and must not be
  synchronized with it. No commit, push, build, emulator, deployment, Firebase
  access, APK/AAB generation or runtime-source change occurred in this task.

## Original authoritative repository checkpoint

- Repository: https://github.com/caricaturedlampoon/FinSync-Ji-Unified.git
- The current task specification records its relevant Development Baseline Zero
  checkpoint as `62a0112cde8a867dad4f2d7318f150457b7ff125` on `main`.
- That repository, its branches, tags, worktree, production resources and
  pending work are outside this lab and remain untouched.
- The original experimental import baseline for this lab is the HEAD above;
  do not replace it with the authoritative checkpoint.

## Current task and status

- Active task: Technical Firebase isolation for AI Studio preview.
- Scope classification: lab-only shared Firebase initialization/environment
  safeguard plus documentation and deployment-default configuration; no Rules,
  schema, financial logic, dependency or production change.
- Status: IMPLEMENTED; focused static verification complete; runtime preview
  verification remains NOT RUN.
- Phase 001B.1 implementation is accepted; physical Android/Web acceptance is
  deferred to Phase 001B.6.
- Phase 001B.2 implementation and isolated authenticated emulator verification
  remain owner-accepted at 22/22 scenarios plus 3/3 targeted coverage replay.
- Phase 001B.3 Member Protection Record remains BLOCKED and owner-unaccepted.
- Phase 001B.4 automatic final synchronization, Phase 001B.5 Virtual Last
  Member, and later acceptance work remain on hold.

## Phase 001B.3 evidence boundary

- The implementation is present in `memberProtection.ts`, `groupPublication.ts`,
  `expenseWire.ts`, `firestore.rules` and the focused integration harness.
- The prior authenticated 19/19 lifecycle regression is valid for its covered
  lifecycle scenarios, but it did not prove member protection capture: the run
  used the cloud-deletion-disabled denial branch.
- With cloud deletion enabled, the capture harness first hit a missing-manifest
  read denial at L1411. After the narrow missing-document read correction, it
  remains blocked at 0/1 by a null-evaluation denial at manifest create at L1417.
- The manifest data, owner profile, active target member, UID, generation,
  revisions, digests and provenance were verified in that attempt. Compact
  coverage reached the state, `validManifest`, member-existence and member-field
  branches but did not localize the null.
- Temporary `debug()` probes confirmed authentication/editor evaluation;
  `firestore-debug.log` gave no finer trace; a clause-level probe exceeded the
  Rules ten-local-variable limit. Probes were removed. No legitimate
  create/denial pair, A–H capture result, exact Rules headroom or production
  consumption is claimed.

## Readiness audit result

- `AI_STUDIO_INSTRUCTIONS.md` is now the concise primary entry point covering
  product scope, source map, reading order, finalized policy, evidence limits,
  blocker diagnostics, isolation and owner gates.
- `docs/audits/AI_STUDIO_READINESS_AUDIT.md` records the static findings and
  security/deployment inventory.
- `AGENTS.md` now distinguishes permanent product requirements, Codex procedure,
  AI Studio procedure, the authoritative repository and this lab.
- `README.md` identifies this checkout as an independent lab and links the AI
  Studio entry point.
- `AGENTS.md` and `BUILD.md` label production deployment commands as
  authoritative-repository-only and prohibited within this lab.
- The lab runtime now fails closed by code: default and production-mode runtime
  resolution returns offline; invalid or incomplete emulator configuration also
  returns offline; only complete non-production `demo-*` configuration on
  loopback Auth/Firestore endpoints is accepted.
- Firebase Auth and Firestore initialization connect to the validated emulator
  endpoints before returning services. The lab `.firebaserc` default is the
  non-production `demo-finsync-aistudio` project; production deployment
  commands remain explicit authoritative-repository-only reference procedures.
- Focused static verification PASS: resolver/configuration guards, emulator
  endpoint wiring and non-production Firebase CLI default were inspected.
  Dynamic module smoke verification was not available because the checkout has
  no usable local `tsx` loader; no emulator or preview was started.
- Written restrictions and static safeguards do not establish physical runtime
  isolation. Before any AI Studio preview, confirm Firebase disconnection or
  explicitly configure isolated loopback emulators.

## Known limitations and authorization boundary

- The trusted-group design keeps financial completeness and digest verification
  in the canonical application; Firebase Rules are not a second accounting
  engine. The accepted modified-client overpayment limitation remains.
- Physical Android/Web testing, APK/AAB packaging, production Rules deployment,
  Hosting deployment and measured production use remain NOT RUN.
- Firebase client configuration and deploy-capable config files are retained as
  product artifacts. Public client configuration does not authorize production
  access; AI Studio may not use it to connect or deploy.
- Lab-specific safeguards must not be merged into the authoritative product
  repository. Independent Phase 001B.3 diagnosis requires separate task
  authorization after preview isolation is established.

## Changed documentation

- `src/services/firebase/firebaseEnvironment.ts`
- `src/services/firebase/firebaseConfig.ts`
- `.firebaserc`
- `AI_STUDIO_INSTRUCTIONS.md`
- `BUILD.md`
- `AGENTS.md`
- `DEVELOPMENT_HANDOFF.md`
- `README.md`
- `docs/audits/AI_STUDIO_READINESS_AUDIT.md`

## NEXT TASK — Import the experimental repository into Google AI Studio and authorize independent Phase 001B.3 investigation

Import the experimental repository into Google AI Studio and authorize
independent Phase 001B.3 investigation. Establish technical runtime isolation
before executing any AI Studio preview. Do not begin Phase 001B.4 automatically.
