# Task 001A — Current Isolated Emulator Run

## Run identity

- Date: 2026-12-05.
- Command: `firebase.cmd emulators:exec --only auth,firestore --project demo-finsync-isolated --non-interactive "node --import tsx src/services/firebase/firestoreEmulator.integration.ts"`.
- Services: Auth and Firestore only on `127.0.0.1:9099` and `127.0.0.1:8085`.
- Result: **PASS** — 19/19 tests passed, 0 failed; clean emulator shutdown.
- Scope: supporting evidence only; it used four authenticated identities, four pending slots, and 20 initial expenses per group.
- No production access or application changes.

## Relationship to the exact run

The outstanding requirement was executed separately by [06-task-001a-exact-fixture.audit.ts](06-task-001a-exact-fixture.audit.ts). Its result is [06-task-001a-exact-fixture-result.md](06-task-001a-exact-fixture-result.md): exact fixture PASS, lifecycle/deletion PASS, missing-cloud recovery NOT EVIDENCED. This report remains historical supporting evidence and is not relabeled.
