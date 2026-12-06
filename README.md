# FinSync Ji

FinSync Ji is an offline-first Indian personal-finance and investment tracker with a separate browser Group Expenses workspace. Version 1.0.9 is the accepted frozen baseline for future development.

## Product boundaries

- Android package: `com.finsync.app`, version name `1.0.9`, version code `10`.
- Personal accounts, debts, transactions and investments stay local to Android IndexedDB/application storage.
- The website provides public legal/help/invitation routes and authenticated Group Expenses backed by Firebase Authentication and Firestore.
- Shared group amounts use integer paise, durable outbox delivery, revision reconciliation and the approved membership/integrity policies in [ARCHITECTURE.md](ARCHITECTURE.md).

## Repository identity

- Authoritative repository: [FinSync-Ji-Unified](https://github.com/caricaturedlampoon/FinSync-Ji-Unified), private, with `main` as the forward-development branch.
- Historical provenance: [FinSync-Ji-Unified-Archive](https://github.com/caricaturedlampoon/FinSync-Ji-Unified-Archive), candidate commit `625c2e25298806c91c8ed2ddca2e454f914bfb55`.
- Version 1.0.9 is frozen; future work starts from verified `main` in the authoritative repository.

## Repository documentation

- [AGENTS.md](AGENTS.md) — permanent forward-only development policy and safety boundaries.
- [ARCHITECTURE.md](ARCHITECTURE.md) — actual Android, website, data, native-plugin and sync architecture.
- [BUILD.md](BUILD.md) — fresh-machine setup and separate Android/website build workflows.
- [REQUIREMENTS.md](REQUIREMENTS.md) — authoritative system prerequisites, verified versions, environment configuration and clean-computer restoration checklist.
- [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) — current baseline, evidence, limitations and next authorized task.
- [docs/FUTURE_FEATURES.md](docs/FUTURE_FEATURES.md) — preserved discussion roadmap; it is not implementation approval.
- [docs/development-history/](docs/development-history/) — retained historical evidence, including the final website deployment manifest.

## Prerequisites

Use the verified environment and portable restoration procedure in [REQUIREMENTS.md](REQUIREMENTS.md), then use [BUILD.md](BUILD.md) for recurring commands. Install dependencies with `npm ci`; do not copy `node_modules`, generated assets, APKs or local credentials into a clone.

## Local development and verification

```bash
npm ci
npm run lint
npm run lint:web
npm run test:web
npm run test:repo
```

Android production asset preparation and verification are explicit:

```bash
npm run build:android:production
node scripts/android-assets.mjs verify
cd android
./gradlew.bat :app:assembleDebug
```

The website build is independent:

```bash
npm run build:web
```

It writes `dist-group-web/`; it does not deploy. Hosting and Firestore releases are separate, explicitly authorized operations described in [BUILD.md](BUILD.md) and [AGENTS.md](AGENTS.md).

## Public services

- Website: [finsyncji.web.app](https://finsyncji.web.app)
- Play Store listing: the current public link is maintained in the website/legal source and release evidence; publication equivalence is not inferred from local debug artifacts.
- Firebase project configuration is public client configuration only. Never commit signing keys, service-account credentials, tokens, personal data, browser profiles, backups or machine-local configuration.

## Audit evidence

The controlled Group Expenses audit is documented under [docs/audits/split-expenses/](docs/audits/split-expenses/). The exact 50-expense fixture and separate-client convergence are preserved in [06-task-001a-exact-fixture-result.md](docs/audits/split-expenses/06-task-001a-exact-fixture-result.md); independent bidirectional financial synchronization is recorded in [09-task-001a-bidirectional-result.md](docs/audits/split-expenses/09-task-001a-bidirectional-result.md). The user-action local-purge limitation remains recorded as confirmed GE-001 in [08-task-001a-user-purge-path-result.md](docs/audits/split-expenses/08-task-001a-user-purge-path-result.md).

## Baseline status

The accepted 1.0.9 baseline preserves the recorded Android physical acceptance, prepared assets and debug APK evidence, and the frozen website deployment evidence. Signed release/AAB, Play-generated APK equivalence and any future physical retest remain separate evidence states. Known limitations are recorded in the handoff and must not be silently upgraded.
