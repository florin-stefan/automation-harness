# Implementation plan for QA Harness Desktop

The product is an installable desktop app. A developer saves a provider key, opens a project folder, asks for a check in ordinary language, and reviews local execution evidence. The existing CLI remains the execution engine for the desktop app and CI.

## Desktop delivery sequence

1. **Install and run existing checks.** Ship an Apple Silicon macOS app with a local runtime, Chromium and the profile example. Store the OpenAI key in Keychain. Discover supported checks in the selected project, map the request to a supported action, execute locally and present the report. Include a first adapter for static web projects. Verify an installed build, a real project run, an unsupported request and a provider failure.
2. **Broaden project onboarding.** Discover existing Playwright projects and application start commands. Make environment, target and required configuration visible before a first run. Preserve project-specific fixtures and test expectations. The macOS preview discovers Node package commands, common check scripts and root Playwright configs. Browser checks start the app on demand and capture local evidence. Multi-service and non-Node repositories remain future adapters.
3. **Author new checks.** Turn an uncovered requirement into a proposed test patch with a reviewable diff, explicit expected behavior and good/bad proof. The desktop preview inspects UI fragments and test examples, displays a new-file diff, and saves and runs the approved Playwright spec. The authoring smoke test verifies detection against a changed heading. Per-project history shows recorded check outcomes, links to local evidence and supports rerunning failed checks. Authored checks can reuse the repository’s Playwright login setup and signed-in page fixtures.
4. **Distribute and extend.** The cross-platform preview uses a shared desktop shell and native runner adapters. Finish native Windows and Intel Mac validation, then add code signing, notarization and update delivery. Add the performance and passive security integrations below when their target environments and owners are available.

The desktop app routes requests to existing checks and drafts missing local browser checks for review. The following sections describe the engine and its pilot acceptance criteria.

## Test engine implementation plan

Use Playwright Test with TypeScript for UI, functional API, visual, and accessibility tests. Use k6 for HTTP performance tests. Use ZAP as a passive observer of a dedicated Playwright smoke run. Keep the harness in the application repository when possible so developers can review feature changes, tests, and visual baselines in one pull request.

The first deliverable is one critical user journey that runs locally and in CI. Expand the same journey through the six test areas before adding more journeys. A useful example is editing a profile and seeing the change persist after reload. Substitute a transaction that matters to the product. The application language can vary because the suites interact with its browser UI and HTTP interfaces.

## Design revision: cost and test effectiveness

The pilot should answer two questions. How quickly can a developer get a trustworthy result? Which plausible product defects can the tests detect? Establish the full-run baseline and demonstrate one test against a known defect in the first milestone.

### Patterns worth borrowing

| Source | Mechanism | Decision for this harness |
|---|---|---|
| Reasonix and DeepSeek API | The agent preserves reusable prompt prefixes. DeepSeek reports cache-hit and cache-miss input tokens. | For optional AI drafting, put stable conventions and tool schemas first. Append the specific requirement, diff, and observations. Compare cold and warm latency and billed cost per accepted test. Savings depend on workload and provider. [Reasonix](https://github.com/indielab/Reasonix) · [Context caching](https://api-docs.deepseek.com/guides/kv_cache/) |
| DeepSeek Harness | Named profiles compose capabilities. Each plugin owns its registrations and cleanup. | Compose three built-in integrations using profiles. Integrations own preflight, execution, cancellation, and reporting. The CLI owns selection and budgets. A developer can run every committed test offline from the model. [Architecture](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) |
| Playwright Test Agents | Planner and generator can operate independently. The healer can propose repairs. | Feed planning a requirement and an inventory of existing tests. Generate editable Playwright specs. Review changes to expectations, skips, baselines, and thresholds. [Agents](https://playwright.dev/docs/test-agents) |
| Nx and Bazel | Task inputs determine cache validity. External dependencies affect whether a test can reuse results. | Reuse deterministic setup. Record why each test was selected and why each cache entry was valid. [Nx caching](https://nx.dev/docs/features/cache-task-results) · [Bazel test caching](https://docs.bazel.build/versions/main/user-manual.html) |
| Stryker | A deliberately changed behavior can reveal a gap in tests that pass against a correct build. | Use historical bugs or a small, reviewed application variant to validate critical regression tests. [Mutation testing](https://stryker-mutator.io/docs/) |

### Authoring tests with evidence

1. Give each critical behavior an ID, requirement or incident reference, starting state, action, observable outcome, likely defect, and owner. If the intended outcome is unclear, flag it for product review. Recording the current UI alone cannot establish correct behavior.
2. Search existing tests for the same behavior and assertion. Offer to extend an existing spec if it already reaches the relevant state. Choose the lowest-cost layer that can observe the defect. Invalid input belongs in API tests when the contract is server-side. Focus restoration needs the browser.
3. Draft a small patch and identify the exact assertion expected to catch the defect. Use deterministic templates or an optional model. Flag click-only tests, expected values copied from the response under test, and success toasts used as the only evidence of persistence.
4. Run the same test against isolated known-good and known-bad builds, with the same seed and retries disabled. Confirm the good build passes and the bad build fails at the specified assertion. Record setup failures and unrelated timeouts as inconclusive. If a bad build is unavailable, use a reviewed local variant or mark evidence pending. Apply this proof to new critical regression tests and sample ordinary tests.
5. Keep both run links, build IDs, test revision, variant ID, and the assertion that failed. Reviewers check whether the proposal covers a distinct product risk and earns its recurring maintenance cost. An automated repair that weakens an assertion must go through explicit review.

**Example — PROFILE-01.** Seed the name “Before,” save “After,” and read the name in a fresh signed-in session. An isolated defective variant acknowledges the save and drops the database write. A toast-only spec passes on both builds. A persistence spec fails on the defective build with expected “After,” received “Before.” Keep one browser test for this behavior. Use API cases for the length boundary and rejected writes.

### Proposed CLI

| Command | Contract |
|---|---|
| `qa plan --changed-from origin/main --explain` | Compute the merge-base diff and show suites, reasons, fallback decisions, and estimated duration. No tests or model calls. |
| `qa run pr` | Run required smoke and selected checks. Report selection, duration, evidence, and rerun commands. |
| `qa draft PROFILE-01` | Find overlapping coverage, identify a missing assertion, recommend a layer, and propose a reviewable patch. |
| `qa prove PROFILE-01 --good fixed-build --bad dropped-write-build` | Run the identical candidate on two isolated targets. Report detected, survived, or inconclusive and link the evidence. |
| `qa rerun --failed --run <id>` | Replay failed test IDs and recorded settings. Surface revision or environment drift. |
| `qa run perf --profile baseline` and `qa run security --profile passive` | Obtain fresh workload measurements or passive route coverage and findings. |
| `qa stats --since 30d` | Summarize feedback time, runner-minutes, flakes, selection misses, defect detection, and authoring cost. |

These commands are proposed project interfaces. Begin with plan, run, and prove. Delegate execution to the native commands below. Use a small versioned JSON result with suite, behavior IDs, run ID, revisions, environment, outcome, timing, attempt count, evidence links, and selection or reuse reason.

### Caching and selection rules

- Cache package downloads, pinned images, and deterministic preparation. Key compiled outputs on source, transitive inputs, runtime or image digest, and relevant configuration. Allow trusted jobs to populate shared caches. Measure restore time and report a miss reason where possible.
- Keep AI prompt reuse separate from draft reuse. A cached draft is a review candidate. Key it by requirement, relevant contracts, tests and fixtures, conventions, prompt, and model version, then validate it on the current build. Keep credentials and session material outside shared context.
- Execute selected live UI, API, visual, accessibility, k6, and ZAP checks against the requested environment. A prior CI pass cannot establish that the current deployment, workload, or captured routes are healthy. Report reused setup, skipped checks, and new execution separately.
- Begin impact selection with explicit path-to-behavior mappings and test/fixture imports. Always include a small critical smoke set. Broaden to the full applicable suite for unknown changes, missing diff bases, and shared configuration. Run selection in shadow mode against full runs on identical builds. After enabling skips, retain periodic full comparisons and investigate every omitted regression.

### Pilot and decision criteria

| Stage | Demonstration | Measures |
|---|---|---|
| 1. Manual baseline | One engineer authors PROFILE-01 and proves it against a past defect. A second engineer reproduces it. | Authoring and review minutes, full-run feedback time including queue, runner-minutes, and location of the failing assertion. |
| 2. Selection and setup reuse | Try a scoped feature change, a shared fixture change, and an unknown change. Compare selected versus full results on the same revision. Run twice with warm setup and fresh application checks. | Median and p95 feedback time, runner-minutes per PR, cache restore versus rebuild cost, and confirmed regressions found only by omitted tests per paired full run. |
| 3. Assisted drafting | Use comparable historical bugs for manual and assisted authoring. Include duplicate proposals and rejected drafts in the accounting. | Engineer time, review/repair minutes, and model spend per accepted test that catches its intended defect. Show detected, survived, and inconclusive counts against the eligible defect set. |
| 4. Operational tuning | Use timing data to decide whether sharding or additional caches are worth their setup cost. Apply the same outcome discipline to a wrong k6 payload and an incomplete passive scan. | First-attempt flakes, time to reproduce, escaped defects by behavior, and coverage of the agreed workload and observed routes. |

Approve wider rollout when the weak test survives the known defect, the strong one catches it for the intended reason, selection expands correctly on shared changes, and pilot measurements justify the complexity. Establish numeric budgets from the team's observed baseline. These design references supply patterns, not benchmark results for this application.

## 1. Agree on the first journey and its environment

| Decision | Proposed starting point | Who confirms it |
|---|---|---|
| Journey | Identify the user role, starting data, action, observable outcome, and likely regression. Define a stable way to create and remove synthetic records. | Feature owner and test engineer |
| Browser coverage | Start with Chromium on pull requests. Add Firefox and WebKit on a scheduled run if the product supports them. Record any device or real-browser coverage commitments separately. | Product and engineering |
| Environments | Use local or preview deployments for functional checks, a known staging deployment for passive security, and an isolated performance target with a known build and dataset. | Platform owner |
| Performance objective | Agree on the operation, workload mix, arrival rate, measurement window, latency percentile, and acceptable error rate. Use existing service objectives or collect measurements before proposing a gate. | Service owner |
| Run policy | Name an owner for each suite. Agree on PR time budget, report access, and who reviews visual changes, accessibility exceptions, and security findings. | Engineering lead |

Record the deployed application revision as well as the test revision. For a required PR check, confirm that the revision under test matches the candidate build. Only pass synthetic credentials into jobs running trusted code. A fork PR can run against a locally provisioned app with disposable accounts, or a trusted workflow can run the staging checks after merge.

## 2. Repository and local interface

| Proposed path | Responsibility |
|---|---|
| `qa/package.json`, lockfile, `qa/playwright.config.ts` | Pinned dependencies, named commands, Playwright projects, reporters, and timeouts. Align the browser image with the Playwright version. Pin k6 and ZAP images too. |
| `qa/tests/{ui,api,visual,accessibility}/` | Product-facing tests grouped by purpose. Keep reviewed screenshot baselines beside the visual tests. |
| `qa/fixtures/` | Environment validation, synthetic accounts, data setup and teardown, and small helpers for repeated business actions. |
| `qa/performance/` | k6 HTTP journeys, traffic profiles, tagged operations, thresholds, and summary export. |
| `qa/security/` | Passive proxy configuration, expected host and route coverage, finding policy, and time-limited exceptions. |
| `qa/scripts/` | Small scripts for environment checks, starting and stopping the security sidecar, and writing a CI summary where native reports need it. |
| `qa/artifacts/<run-id>/<job>/` | Ignored output directory for reports and failure evidence. Put each parallel job in its own directory. |

Expose these proposed commands from `qa/`. Each command delegates to its native runner. Use the same command in CI that developers use locally.

| Command | Intended behavior |
|---|---|
| `npm run test:smoke` | Run the selected Chromium journey and fast API checks. |
| `npm run test:ui`, `test:api`, `test:visual`, `test:a11y` | Run individual Playwright projects. The API project runs once, independently of the browser matrix. |
| `npm run perf:smoke` and `npm run perf:baseline` | Run a low-volume script check or the agreed measured workload with k6. |
| `npm run security:passive` | Start ZAP, run selected Playwright traffic through it, verify coverage, drain the queue, and publish a report. |

Validate target URL, environment name, test identity, and output path at startup. Derive local defaults for run IDs. Require an explicit named performance profile and an approved environment for sustained load. Keep secrets and browser storage state out of git and published artifacts. Share route names and synthetic input values as needed. Keep the Playwright fixtures and k6 scripts independently executable.

## 3. Build functional coverage with Playwright

1. Create separate API and browser projects with explicit test discovery. Start with a single worker while proving setup and teardown. Give workers that modify account data separate accounts, and give each test and retry a unique record namespace.
2. Build a fixture that seeds the exact starting state through the application API or an existing seed utility. Track the records it creates. Teardown should tolerate records already removed. For canceled jobs, expire or sweep old data by test namespace.
3. Implement a UI smoke journey. For the profile example, seed a synthetic account, sign in, edit its display name, save, reload, and assert the persisted name. Prefer accessible roles and labels. Use a deliberate test ID where a semantic locator would be ambiguous.
4. Cover the API independently. Exercise the successful update and read-back, invalid input, and the application's expected behavior for a caller without permission. Assert the documented status and business outcome. Check that a rejected update preserved the original state.
5. Produce a machine-readable result and an HTML report with a failure trace. Capture first-attempt failures during the pilot. Keep retries visible as flaky outcomes. Document how to rerun one test against the same build.

**Acceptance:** A clean checkout runs the smoke suite with documented inputs. Two workers can run it concurrently without sharing mutable records. A deliberately broken assertion identifies the failing test and step. An unreachable deployment is reported as an environment error.

## 4. Extend Playwright to visual and accessibility checks

**Visual.** Choose one component or screen where a layout change matters, such as the populated profile form or its validation summary. Use synthetic text, a fixed viewport, installed fonts, locale, timezone, browser build, and OS image. Wait for an application-specific ready state. Freeze moving content or mask individual volatile elements with a documented reason. Generate baselines in the same image CI uses. A proposed baseline update includes expected, actual, and diff images and is reviewed alongside the feature change.

**Accessibility.** Add the axe-core Playwright integration as a dependency of the test suite. Agree on the applicable accessibility standard and configure the corresponding rule tags. Scan after the initial page settles and again after a meaningful transition, such as opening an edit dialog or showing validation errors. Attach the rule ID and affected element with each finding. Write a short keyboard test for tab order through the flow, dialog dismissal, and return of focus. Include a manual screen-reader walkthrough in release review for important changes to the interaction.

**Acceptance:** A deliberate layout change produces a reviewable diff. Repeated runs of an unchanged build produce matching screenshots. Removing the accessible name from a test fixture yields a finding. Breaking dialog focus restoration fails the keyboard test. Track accepted pre-existing violations by rule and location, with an owner and review date.

## 5. Build realistic HTTP performance coverage with k6

The desktop pilot runs a fixed k6 smoke against a discovered local dev server and links its report from project history. The local PROFILE-01 performance baseline now measures authenticated reads and includes a proof command for correctness, latency, and insufficient load. The reserved target, representative traffic and dataset, and service-approved budgets are pending. [Run the local baseline](README.md#profile-performance-baseline)

1. Pick a measurable transaction. In the profile example, model profile reads and updates using an agreed traffic mix. Estimate arrival rates from representative service traffic. Ensure synthetic accounts, dataset size, and cache behavior resemble the case being evaluated.
2. Create a low-volume smoke profile that confirms credentials, response semantics, and cleanup. Create a baseline profile with warm-up, a defined steady-state window, and a finite duration. Tag measurements by stable operation name and phase so setup and login do not distort the metric for profile reads.
3. For a target expressed in transactions per second, use an arrival-rate scenario and allocate enough virtual users. For a target expressed in concurrent users, choose a virtual-user scenario and model user pacing. Record the actual rate achieved, duration, sample counts, dropped iterations, and load-generator health.
4. Check response content as well as status. Attach thresholds to business-check success, HTTP error rate, and per-operation p95 latency in the measured window. k6 checks need a threshold when they should affect the job outcome. Treat a missed workload or an insufficient sample as inconclusive and investigate generator capacity and service saturation before attributing a regression.
5. Run baselines against a reserved target and capture build ID, environment capacity, dataset revision, workload profile, and links to service metrics. Use repeat runs to characterize normal variation. Keep deployment gates advisory until the service owner has approved the budgets and the environment produces repeatable results.

**Acceptance:** A fast HTTP 200 response with the wrong payload fails the correctness threshold. A breached latency budget fails the measured run. A run that delivered too little traffic cannot earn a pass. The report shows enough context to repeat the measurement.

## 6. Add passive security assessment with ZAP

Desktop and CLI run existing Playwright checks through a disposable ZAP daemon in Safe Mode. The authenticated staging command preserves Playwright login setup and records required route coverage, incomplete runs, and advisory findings. Validation on the team's staging deployment and the first security-owner triage are pending. [Configure the staging check](README.md#authenticated-zap-checks-on-staging)

Run this as a separate staging job using the same Playwright journey and disposable test identity. Keep proxy overhead outside functional timing and k6 measurements.

1. Start a pinned ZAP instance on the job's private network. Limit scope to the application hosts, restrict the management interface to the job, and establish trust for its test certificate inside the disposable browser environment.
2. Route the selected browser context through ZAP. If a separate API request context should contribute traffic, configure its proxy explicitly and verify its requests appear. Drive normal application behavior with Playwright. Configure passive rules only.
3. Verify evidence before interpreting the report. Require the expected host, route patterns, and an authenticated response from the selected journey. An unauthenticated redirect or empty capture marks coverage incomplete.
4. After traffic finishes, wait for passive processing to drain with a bounded timeout. Export a machine-readable findings report and a short human-readable summary. Distinguish a coverage or scanner error from a completed run with findings. Remove token values, cookies, headers containing secrets, and identifying samples from published evidence.
5. Begin in advisory mode. Security and service owners triage findings, track them by rule and normalized location, and assign remediation or a scoped exception with an expiry. Once repeatable, gate on agreed new high-confidence, high-risk findings. Re-evaluate the same routes to verify fixes. The report should identify the observed flows and the rules used so its coverage is clear.

**Acceptance:** Normal traffic from the expected authenticated route appears in the summary. A controlled response missing a header covered by an enabled passive rule generates the expected alert. Bypassing the proxy or interrupting queue processing yields an incomplete run. The sidecar is removed after success, failure, or cancellation.

## 7. Wire CI, reports, and ownership

| Trigger | Jobs | Proposed decision |
|---|---|---|
| Pull request | API, Chromium UI smoke, selected axe and keyboard checks, small stable visual suite | Block on reproducible failures and unreviewed diffs. A missing mandatory job or report leaves the PR check incomplete. |
| Deployment to staging | Smoke the deployed revision, then run the dedicated passive security job | Publish route coverage and actionable findings. Introduce the agreed security gate after triage. |
| Scheduled run | Broader Playwright regression across supported browsers. Run k6 baseline in a reserved performance window. | Report functional failures and workload validity separately. Notify the owning team. |
| Release candidate | Locate successful results for this candidate and the required environment. Rerun missing, stale, or incomplete checks. | Apply the approved release gates using the exact candidate revision. |

Always publish available diagnostics even when a step fails. Include run ID, application revision, suite, environment, attempt count, duration, outcome, and artifact links. Preserve native evidence for each job: Playwright traces and diffs, k6 metrics and thresholds, and sanitized ZAP findings and coverage. Distinguish a failed assertion or breached threshold, a flaky pass, a runner error, and an incomplete run. Read native result files alongside the process exit code. Define retention and access for traces because browser evidence can contain session or application data.

**Ownership:** Feature teams maintain expectations and baselines. The service owner owns load profiles and performance budgets. The security owner triages alerts with the feature team. The harness maintainer owns pinned tool upgrades, runtime images, fixture reliability, and reporting. Trial upgrades on a known revision before accepting new browser baselines or scanner rule behavior.

## 8. Delivery sequence

Each milestone ends in a demonstrable outcome. Performance and security can proceed independently once their environments and the smoke journey are available.

| Milestone | Dependency | Deliverable and exit check |
|---|---|---|
| 1. Functional slice | Chosen journey, deployed target, test accounts | A developer and CI run the same UI and API checks. Failure evidence, parallel data isolation, and cleanup are demonstrated. |
| 2. Reviewable PR gates | Functional slice and stable browser image | A controlled visual change, accessibility violation, and keyboard regression each produce the intended review outcome. The team measures and accepts PR runtime. |
| 3. Performance baseline | Reserved target, workload model, service owner | A reproducible k6 run reports achieved load and budgets. Controlled bad responses, slow responses, and insufficient load have distinct outcomes. |
| 4. Passive security pilot | Functional slice, staging access, security owner | The report demonstrates authenticated coverage, findings, and reliable handling of empty or partial scans. An owner completes the first triage. |
| 5. Release handoff | Pilot results and agreed thresholds | A candidate run links the revision to every required result. A second engineer reproduces a failed check from the runbook. |

The release handoff reports Playwright, k6 smoke, and authenticated ZAP results against one committed policy and deployment revision. The GitHub preview workflow uploads its summary and requires fresh Ready evidence before publication. The first run with the team's staging configuration and second-engineer reproduction remain pending. [Release handoff runbook](README.md#release-handoff)

The first implementation ticket should cover the functional slice for a single journey, its good/bad proof, and the full-run timing baseline. Use its measured runtime, setup cost, and failure evidence to size the remaining work. The plan assumes one web application, an HTTP API, CI with job artifacts, and synthetic accounts. The application, CI provider, supported browser matrix, load objectives, and accepted security findings remain product-specific inputs.

## Implementation references

- Playwright project configuration and API testing. [Projects](https://playwright.dev/docs/test-projects) · [API testing](https://playwright.dev/docs/api-testing)
- Stable screenshot baselines, automated accessibility checks, and human evaluation. [Visual comparisons](https://playwright.dev/docs/test-snapshots) · [Accessibility testing](https://playwright.dev/docs/accessibility-testing) · [W3C evaluation overview](https://www.w3.org/WAI/test-evaluate/)
- k6 workload execution, pass criteria, and missed load. [Arrival rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/) · [Thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/) · [Dropped iterations](https://grafana.com/docs/k6/latest/using-k6/scenarios/concepts/dropped-iterations/)
- Playwright proxy configuration and ZAP passive processing. [Network](https://playwright.dev/docs/network) · [Passive scanner](https://www.zaproxy.org/docs/desktop/addons/passive-scanner/) · [Wait for passive scanning](https://www.zaproxy.org/docs/desktop/addons/passive-scanner/job-pscanwait/)
