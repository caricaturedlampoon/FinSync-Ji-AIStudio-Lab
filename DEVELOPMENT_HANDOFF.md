# FinSync Ji AI Studio Lab — Development Handoff

## Independent experimental checkpoint

- Repository: https://github.com/caricaturedlampoon/FinSync-Ji-AIStudio-Lab.git
- Checkout: independent lab containing the imported shared Android/Web source,
  Firebase Rules/configuration, tests and retained audit evidence.
- Branch: `main`.
- HEAD and `origin/main`: `80f6f56eda285d5df5081c64f3a2397e776570a0`.
- Worktree: clean at the start of this documentation-only audit; no staged,
  unstaged or untracked changes were present.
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

- Active task: AI Studio readiness audit and documentation.
- Scope classification: documentation-only; no Android, Web, Firebase Rules,
  schema, test, dependency or deployment change is authorized.
- Status: COMPLETE for the documentation task; readiness documentation reviewed
  and accepted after these final corrections.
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
- Written restrictions do not establish technical runtime isolation. Production
  configuration remains in the source as reference material; any AI Studio
  preview must first establish Firebase disconnection or explicit isolated
  emulator configuration.
- No tests, emulators, builds, dependency installation, source scans beyond the
  targeted audit, deployment, production inspection or debugging were run.

## Known limitations and authorization boundary

- The trusted-group design keeps financial completeness and digest verification
  in the canonical application; Firebase Rules are not a second accounting
  engine. The accepted modified-client overpayment limitation remains.
- Physical Android/Web testing, APK/AAB packaging, production Rules deployment,
  Hosting deployment and measured production use remain NOT RUN.
- Firebase client configuration and deploy-capable config files are retained as
  product artifacts. Public client configuration does not authorize production
  access; AI Studio may not use it to connect or deploy.
- No subsequent implementation phase is authorized by this documentation
  correction. Independent Phase 001B.3 diagnosis and correction is the next
  task, subject to separate task authorization and runtime-isolation setup.

## Changed documentation

- `AI_STUDIO_INSTRUCTIONS.md`
- `AGENTS.md`
- `DEVELOPMENT_HANDOFF.md`
- `README.md`
- `docs/audits/AI_STUDIO_READINESS_AUDIT.md`

## NEXT TASK — Independent Phase 001B.3 diagnosis and correction using Google AI Studio

Independent Phase 001B.3 diagnosis and correction using Google AI Studio, subject
to separate task authorization. Establish technical runtime isolation before
executing any AI Studio preview. Do not begin Phase 001B.4 automatically.
