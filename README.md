# FinSync Ji — AI Studio Lab

This is an independent experimental repository for Google AI Studio to understand and investigate FinSync Ji without relying on prior Codex conversations. It contains an offline-first Indian personal-finance and investment tracker with a separate browser Group Expenses workspace. It is not the authoritative FinSync-Ji-Unified repository.

Start with [AI_STUDIO_INSTRUCTIONS.md](AI_STUDIO_INSTRUCTIONS.md), then use [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) for the current lab checkpoint. Version 1.0.9 remains the accepted product baseline; this lab's imported experimental baseline is recorded in the handoff.

## Product boundaries

- Android package: `com.finsync.app`, version name `1.0.9`, version code `10`.
- Personal accounts, debts, transactions and investments stay local to Android IndexedDB/application storage.
- The website provides public legal/help/invitation routes and authenticated Group Expenses backed by Firebase Authentication and Firestore.
- Shared group amounts use integer paise, durable outbox delivery, revision reconciliation and the approved membership/integrity policies in [ARCHITECTURE.md](ARCHITECTURE.md).

## Repository identity

- Independent lab repository: [FinSync-Ji-AIStudio-Lab](https://github.com/caricaturedlampoon/FinSync-Ji-AIStudio-Lab), private, with `main` as the experimental branch.
- Official product development begins from the authoritative [FinSync-Ji-Unified](https://github.com/caricaturedlampoon/FinSync-Ji-Unified) repository. Experimental development begins from this independent AI Studio Lab repository, which is maintained separately and does not automatically synchronize, merge or modify the product repository.
- Historical provenance: [FinSync-Ji-Unified-Archive](https://github.com/caricaturedlampoon/FinSync-Ji-Unified-Archive), candidate commit `625c2e25298806c91c8ed2ddca2e454f914bfb55`.
- Version 1.0.9 is frozen. Development Baseline Zero is product-repository provenance, not this lab's current Git baseline. Official product work starts from verified `main` in FinSync-Ji-Unified; experimental work starts from the reviewed AI Studio Lab baseline.

## Repository documentation

- [AGENTS.md](AGENTS.md) — permanent forward-only development policy and safety boundaries.
- [ARCHITECTURE.md](ARCHITECTURE.md) — actual Android, website, data, native-plugin and sync architecture.
- [BUILD.md](BUILD.md) — fresh-machine setup and separate Android/website build workflows.
- [REQUIREMENTS.md](REQUIREMENTS.md) — authoritative system prerequisites, verified versions, environment configuration and clean-computer restoration checklist.
- [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) — current baseline, evidence, limitations and next authorized task.
- [AI_STUDIO_INSTRUCTIONS.md](AI_STUDIO_INSTRUCTIONS.md) — Google AI Studio primary entry point and isolation rules.
- [docs/audits/AI_STUDIO_READINESS_AUDIT.md](docs/audits/AI_STUDIO_READINESS_AUDIT.md) — static readiness findings and reading map.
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

It writes `dist-group-web/`; it does not deploy. Hosting and Firestore releases are separate, explicitly authorized operations described in [BUILD.md](BUILD.md) and [AGENTS.md](AGENTS.md). Those production deployment procedures apply only to the authoritative product repository and are prohibited within this lab.

## Public services

- Website: [finsyncji.web.app](https://finsyncji.web.app)
- Play Store listing: the current public link is maintained in the website/legal source and release evidence; publication equivalence is not inferred from local debug artifacts.
- Firebase project configuration is public client configuration only. Never commit signing keys, service-account credentials, tokens, personal data, browser profiles, backups or machine-local configuration.

## Audit evidence

The controlled Group Expenses audit is documented under [docs/audits/split-expenses/](docs/audits/split-expenses/). The exact 50-expense fixture and separate-client convergence are preserved in [06-task-001a-exact-fixture-result.md](docs/audits/split-expenses/06-task-001a-exact-fixture-result.md); independent bidirectional financial synchronization is recorded in [09-task-001a-bidirectional-result.md](docs/audits/split-expenses/09-task-001a-bidirectional-result.md). The user-action local-purge limitation remains recorded as confirmed GE-001 in [08-task-001a-user-purge-path-result.md](docs/audits/split-expenses/08-task-001a-user-purge-path-result.md).

## Baseline status

The accepted 1.0.9 baseline preserves the recorded Android physical acceptance, prepared assets and debug APK evidence, and the frozen website deployment evidence. Signed release/AAB, Play-generated APK equivalence and any future physical retest remain separate evidence states. Known limitations are recorded in the handoff and must not be silently upgraded.
