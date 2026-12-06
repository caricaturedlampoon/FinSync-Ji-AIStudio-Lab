# FinSync Intelligence

Future feature roadmap | 4 December 2026 | Discussion draft, not implementation approval

## 1. Product direction and release boundary

FinSync Ji already integrates personal finance, investments, liabilities, budgets, recurring payments and shared expenses. The next proposed direction is to turn these records into useful, personalized financial intelligence without sacrificing local-first privacy, accounting accuracy or low infrastructure cost.

**Release checkpoint:** Feature freeze is established. The owner reports building a signed Android App Bundle and publishing it to Google Play on 4 December 2026. The exact submitted version, rollout/review status, Play-generated APK and signed-release device verification have not been independently confirmed. The prepared baseline was 1.0.9 (version code 10), with 240/240 historical physical acceptance checks and 9/9 repeated checks. The final website rebuild/deployment was authorized; its final report is not available in this checkpoint. Historical DB-15 recovery limitations, F05 loan prepayment/reversal disposition and deferred browser automation remain separate release considerations.

**Objective:** Make FinSync intelligent before making it generative. Begin with explainable local computations; add predictive and conversational capabilities only when they provide demonstrated value.

### Proposed operating principles

- Personal financial records stay on the device; shared Group Expenses continue using the existing authorized synchronization architecture. No new Firebase operations for intelligence.
- Existing canonical accounting calculations remain authoritative. Intelligence consumes a read-only view, not a parallel ledger.
- No paid AI API, new server, mandatory subscription or model download is required for the initial scope. Zero incremental recurring cloud cost is a design target, not a guarantee of zero development or device cost.
- Distinguish recorded facts, estimates and user assumptions. Show dates, data coverage, calculation basis and uncertainty where relevant. Never invent missing data.
- Keep the interface lightweight, consistent with existing themes, responsive layouts and privacy controls. Insights should be helpful, not intrusive.

### Proposed user experience

A Financial Insights screen or optional dashboard card provides a compact briefing. Ask FinSync provides supported financial queries in plain language. Each insight links to the underlying records or report when appropriate. Existing modules remain the source of truth; no broad redesign is proposed.

## 2. Staged feature roadmap

### C1 | Financial intelligence engine (recommended first scope)

- Spending and savings trends; month-on-month comparisons using comparable periods.
- Unusual category spending, recurring merchant patterns, budget pressure and upcoming obligations.
- Debt receivables/payables across individual and group records, without double counting linked entries.
- Liquid assets, emergency-fund coverage and portfolio allocation using existing data and valuation dates.
- Transparent indicators of financial health rather than an opaque score or prescriptive advice.

**Acceptance:** Every displayed amount reconciles with canonical reports; incomplete records are clearly labeled; calculations work offline without new cloud access. Refresh only when relevant inputs change.

### C2 | Predictive financial planning

- Dated 7-, 30- and 90-day cash-flow projections; show minimum projected liquid balance and upcoming funding gaps.
- Incorporate user-confirmed expected income, recurring bills, EMI, SIP, credit-card dues and estimated discretionary spending.
- Scenario comparisons for saving, debt repayment or changing recurring commitments. Loan simulations must remain within verified loan semantics; resolve F05 separately before relying on prepayment/reversal behavior.

**Acceptance:** Show scheduled versus estimated amounts and assumptions; avoid counting card expenses and bill payments twice; avoid treating unused credit as cash or unsettled receivables as guaranteed income. Predictions must not be presented as promises.

### C3 | Ask FinSync (offline conversational assistant)

- Support common queries about spending, income, balances, obligations, net worth, investments and debts through local intent recognition.
- Parse supported dates, categories and account filters, then call canonical read-only query functions. Generate concise templated explanations and link to source reports.
- Ask a clarifying question for ambiguous input; state when a query is unsupported rather than fabricating an answer. Evaluate English first; other languages are optional later work.

**Acceptance:** Supported queries return reproducible figures, with date range, scope and data gaps visible. No ledger mutation or external data transmission.

### C4 | Intelligent transaction assistance

- Suggest categories from prior user choices, recurring entries from transaction patterns and possible duplicates using local matching.
- Offer quick-entry drafts from supported natural-language commands. Let users review amount, date, account and category in the existing editor before saving.
- Learn from explicit corrections only within the local installation; provide controls to disable suggestions.

**Acceptance:** Suggestions never silently post, delete or merge records. Canonical validation, idempotent save and existing accounting safeguards remain in force.

### C5 | Optional generative AI (exploratory; not required)

- Evaluate on-device models only if the rule-based and statistical assistant proves useful. Measure download size, RAM, latency, battery and device compatibility before selecting a model.
- Consider external AI only under separate approval, explicit informed consent, reviewed data-minimization and security controls, and a sustainable cost model. No default transmission of financial records.
- The model interprets questions and explains validated tool outputs; it cannot calculate authoritative balances or make autonomous payments or investment decisions.

**Acceptance:** No unsupported financial claims, no unauthorized actions, clear offline fallback, transparent privacy boundaries and measurable value over C1-C4. Model/provider selection is deferred.

## 3. Architecture, delivery and decision gates

**Proposed architecture:** Existing local ledger and authorized cached group records -> canonical calculation/query layer -> read-only intelligence engine -> Insights / Forecast / Ask FinSync. C4 may prepare a draft for the canonical editor; only explicit user confirmation saves it. C5 may add a language interface over the same verified tools.

### Accuracy, efficiency and privacy safeguards

- Use existing money precision and local-date handling; preserve opening-balance, transfer, card-payment, settlement and investment accounting distinctions. Avoid double counting across personal and shared records.
- Treat stale market valuations, missing transactions, uncertain income and limited history explicitly. Provide conservative estimates and let users adjust assumptions.
- Calculate on demand or after relevant data changes; cache derived results with correct invalidation after edits, restore, reset and identity changes. Avoid background polling, new notifications by default or additional Firestore usage.
- Keep intelligence data local and scoped to the correct ledger/user. Do not create unnecessary sensitive query logs. Review backup, reset and privacy implications before implementation.
- Reuse the existing test runner and deterministic fixtures. Verify new insights against independent expected totals, edge cases and actual Android rendering; benchmark on representative devices. Do not restart the discontinued comprehensive browser automation programme without approval.

### Decision gates and sequencing

1. Preserve the frozen release and verify the actual published version, signing/upgrade path and website deployment when needed. Consolidate the repository and validate a clean clone separately.
2. Approve a small C1 feature set and its UI placement. Define precise financial semantics, input eligibility, edge cases and measurable acceptance criteria before coding.
3. Validate C1 on representative ledgers, including older backups and missing data. Proceed to C2 only after reconciliation and performance are acceptable.
4. Introduce C3 and C4 incrementally after the underlying query and prediction layers are dependable. Evaluate C5 only against explicit privacy, device and cost budgets.

No target dates, implementation commitments, pricing, provider choices or new legal provisions are approved by this document. Any future change to data handling or financial advice scope requires a targeted legal delta review of the approved 2 December baseline.

### Handoff reference (suggested repository location)

Save this file as `docs/FUTURE_FEATURES.md`. Keep the active `DEVELOPMENT_HANDOFF.md` compact with a single reference:

> Future roadmap (deferred; discussion only): `docs/FUTURE_FEATURES.md` — FinSync Intelligence C1-C5, local-first explainable insights, forecasting, offline queries, assisted entry and optional AI. Feature freeze remains in force for the current release; no implementation is authorized. Owner reports signed AAB publication to Google Play on 4 Dec 2026; confirm actual release status and artifact details separately.
