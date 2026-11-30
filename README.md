# QA Harness

QA Harness is a local QA workspace for existing web projects. Open a project in **QA Harness Desktop** or use the **`qa-harness` CLI** to discover checks, run them against a dev server or an already-running local stack, and review the evidence in HTML. An OpenAI API key enables plain-language routing and, in the desktop app, reviewable Playwright test proposals.

[Quick start](#quick-start) · [Capability map](#capability-map) · [Targets and API checks](#targets-and-api-checks) · [Reports](#reports-and-run-history) · [Modularity](#modularity-and-extension-points) · [Profile pilot](#profile-pilot) · [Build and verify](#build-and-verify)

QA Harness is an MIT-licensed developer preview. See [Contributing](CONTRIBUTING.md) and the [security policy](SECURITY.md).

## Quick start

### Desktop

Use **QA Harness Desktop** for project discovery, the slash picker, API requests, test authoring, and run history. Desktop packages are built under `desktop/dist/cross-platform/`. Assembled previews and their checksums are under `desktop/dist/delivery/` when available. Check the package version, since older previews can coexist with newer builds.

| Platform | Package and installation |
| --- | --- |
| Windows x64 | Run the NSIS installer when available. For the portable preview, run the packaged `.exe` or extract the full ZIP and open **QA Harness Desktop.exe**. |
| Linux x64 or ARM64 | Extract the archive and run `qa-harness-desktop`, or make the AppImage executable and open it. Some AppImage environments require FUSE 2 and compatible zlib libraries. |
| macOS Apple Silicon or Intel | Open the DMG for your architecture and drag **QA Harness Desktop** into Applications. |

1. Select **Open project** and choose the folder that contains your web app's `package.json`. For a monorepo, choose the individual app package. A static folder with a root `index.html` also works.
2. Install the project's dependencies and any repo-specific services as you would for local development. Type `/` to see the checks this folder supports. Try `/page` or select a discovered repo check.
3. For plain-language requests and commands with saved instructions, add an OpenAI API key in **Settings**. The desktop app uses the OS credential backend when available, with a session-only key when a secure backend is unavailable.
4. Open **History**, then **Open report** for the run. A built-in browser check downloads the pinned headless Chromium on first use if needed. Repo Playwright checks use the repo's Playwright installation and browser setup.

### CLI

Install Node.js 22.12 or newer with npm. One `qa-harness-0.18.0.tgz` archive serves Windows, Linux and macOS. It includes the CLI's JavaScript dependencies and can be installed offline. The first browser check may still need to download Chromium.

**Windows PowerShell**

```powershell
npm.cmd install --offline -g "$HOME\Downloads\qa-harness-0.18.0.tgz"
qa-harness.cmd --version
Set-Location 'C:\path\to\your-web-app'
qa-harness.cmd checks
qa-harness.cmd run /page
qa-harness.cmd report --open
```

The `.cmd` launchers work with PowerShell's script execution policy in place. If PowerShell cannot find `qa-harness.cmd`, reopen the terminal and use `npm.cmd prefix -g` to locate the global npm directory. The launcher lives directly in that directory. [npm executable locations](https://docs.npmjs.com/files/package.json/#bin)

**Linux Bash or macOS shell**

```sh
npm install --offline -g "$HOME/Downloads/qa-harness-0.18.0.tgz"
qa-harness --version
cd /path/to/your-web-app
qa-harness checks
qa-harness run /page
qa-harness report --open
```

On Linux, use `npm install --offline -g --prefix "$HOME/.local" "$HOME/Downloads/qa-harness-0.18.0.tgz"` if the global npm directory is read-only. Add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile. On supported Debian or Ubuntu systems, `npx --yes playwright@1.63.0 install-deps chromium` installs Chromium's OS libraries. The GUI opener uses `xdg-open` from `xdg-utils` on Linux. [Playwright system dependencies](https://playwright.dev/docs/browsers#install-system-dependencies)

## Capability map

The table covers the cross-platform desktop app and installable CLI. Availability is determined per project.

| Capability | How to use it | What happens |
| --- | --- | --- |
| Home-page smoke | `/page` on a static folder, discovered app or attached Web URL | Chromium loads `/` and checks for a successful response and visible body text. Saves a screenshot. |
| Home-page accessibility | `/accessibility` on the same targets | Runs axe WCAG 2.0 and 2.1 A/AA rules on the loaded home page. Saves findings with affected selectors and a screenshot. |
| Repository scripts | Commands such as `/test:unit`, `/lint` or `/typecheck` when discovered | Runs the package script using its package manager. Use this for tools such as Vitest, Cypress or a custom script your repo already invokes. |
| Custom check runners | `/plugin:<name>` in either client | Executes a repo-owned Node entry with optional arguments and adds its findings, metrics and evidence to the shared report. |
| Repository browser suite | `/playwright` when the app package has a root `playwright.config.*` | Uses the repository's Playwright projects and setup. Saves Playwright HTML and JSON evidence. |
| Reviewable Playwright authoring | Describe an uncovered UI behavior in Desktop | Inspects selected repo evidence, presents a new-file diff, and runs the approved spec. Both clients can rerun recognized saved specs with `/saved:<name>`. |
| Work-item-driven functional tests | **Work item** in Desktop | Imports Azure DevOps Services and Jira Cloud issues by URL, or accepts pasted requirements from other trackers. Drafts a journey around the selected behavior and shows the diff for approval. |
| Signed-in Playwright | Run the repo suite or author a spec with Desktop | Reuses the repo's Playwright login setup, storage state or a supported local fixture. |
| API readiness | `/api-health` with a selected API URL | Sends `GET /health` and records HTTP status. |
| OpenAPI request explorer | `/api` or **API requests** in Desktop. `qa-harness api list` lists operations in the CLI. | Finds OpenAPI 3 JSON on the attached API and lets Desktop users send a documented request. |
| Saved API assertions | **Save as check** in Desktop, then run its slash name in either client | Replays a documented request against the active API and compares status and selected JSON fields. |
| Performance smoke | `/performance` with k6 and a discovered dev script or attached Web URL | Sends five sequential requests to `/`. Records request count, pass rate and latency. |
| Passive security | `/security` with a repo Playwright config, ZAP and Java | Runs repo Playwright through a loopback ZAP proxy in Safe Mode and records observed HTTP coverage and advisory findings. |
| Authenticated staging security | `/security-staging` with a [staging profile](#authenticated-zap-checks-on-staging), ZAP and Java | Reuses the repo's login setup. Reports coverage per signed-in route and identifies incomplete scans. |
| Profile regression pilot | Open this harness repo or run the scripts under `qa/` | Exercises a disposable profile app with API, browser, visual, accessibility and keyboard checks. Can prove that checks detect controlled defects. |

### Project discovery and startup

The harness detects npm, pnpm, Yarn and Bun from `packageManager`, lockfiles or an npm fallback. npm is bundled in the desktop app and CLI. Install the other managers on `PATH` when a repo requires them. Discovery checks the selected package folder for start scripts, recognizable test, lint, check, type-check and e2e script names, Playwright configuration, static HTML, and saved specs.

For built-in web checks that need a managed server, startup prefers `dev`, then `start`, then `serve`. The runner locates a local HTTP listener owned by the launched process. Direct Vite and Next dev commands get a temporary port. The harness stops the processes it starts. Repository scripts can manage their own services. For Docker, multiple services, or a stack you already started, use an attached target profile.

### Slash commands and plain language

A discovered command points to an existing action, and the harness runs it locally without a model key. A custom command with saved instructions goes through the plain-language router, which uses your OpenAI key. Desktop can select existing actions or propose a new Playwright test when the request is outside the current checks. The CLI's `ask` and instruction-based commands select existing actions and use the shell's `OPENAI_API_KEY`.

In Desktop, choose **Commands → Project commands** to save reusable instructions. For example, save `checkout` with `Run the existing {{args}} checkout check.` Commit the generated `.qa-harness-commands.json` at the app package root. Teammates see the command when they open that package. `{{args}}` inserts the rest of the command line and requires an argument. If the instructions omit the placeholder, supplied text is appended as an argument.

```sh
qa-harness run /checkout guest
qa-harness run /checkout signed-in
qa-harness ask "Run the unit checks and check home-page accessibility"
```

Use `qa-harness checks` to list commands and `qa-harness pick` to choose a runnable check in an interactive terminal. Invoke commands with saved instructions explicitly by name in the CLI. Keep secrets out of shared instructions.

### Author and approve a browser test

1. In Desktop, describe the steps and observable expected result. For example, ask “Open the profile editor, press Escape, and check that focus returns to Edit profile.”
2. Inspect the full new-file diff. The proposal supports local routes, reloads, clicks, text entry, selected keys, and visibility, text, value or focus assertions. It uses a validated Playwright recipe and requires a final assertion.
3. Approve to write the new spec and run it, or discard the proposal. An existing file at the proposed path blocks the write. The new spec is discoverable as `/saved:<name>` and can be committed with the project.

With a repo Playwright config, authored specs use the repo's Playwright installation and preserve setup and project dependencies. The adapter prefers runnable projects with configured storage state, then those with setup dependencies. A proposal can reuse a relative fixture import found in an existing test when it exports `test` and supplies the signed-in `page`. Review the fixture import and expected starting route in the diff. Fixtures and authentication setup run locally. The provider receives the request, check descriptions, and, during authoring, selected UI labels, test names and relative source or fixture paths. The authoring scan excludes Playwright storage-state files and does not upload session data.

### Draft a functional test from a work item

1. Open the app repo, then choose **Work item**. Select **Jira Cloud**, enter the HTTPS OAuth service URL, and choose **Connect Jira**. Complete Atlassian consent in your browser, then import the story, bug or epic from its issue URL. Optionally enter a Jira custom field ID for acceptance criteria stored separately from the description. [Jira OAuth service setup](integrations/jira-oauth/README.md)
2. Review the imported description, acceptance criteria and reproduction steps when available. For an epic, enter one scenario or expected outcome to cover. Select **Draft with OpenAI** to send the previewed work-item content, your focus and selected repo evidence to the model. Tracker credentials are kept out of settings, proposals and model requests.
3. Review the proposed Playwright test, then choose **Approve and run**. The test can navigate to a local route such as `/orders/checkout`, act on the UI and assert the behavior described by the work item. If you included an issue ID, it appears in the test title. The test file can run again from the slash picker or your repository's Playwright workflow.

Imports are read-only and use one work item at a time. For Azure DevOps Services, paste a `https://dev.azure.com/.../_workitems/edit/...` link and enter an organization-scoped token with **Work Items (Read)** access. For Azure DevOps Server or another tracker, use the paste option. [Azure DevOps token guidance](https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?view=azure-devops)

## Targets and API checks

### Attach DemoShop Docker or another local stack

Open the app package and select **Targets → Save and use profile**. Profiles accept loopback HTTP origins, such as `http://127.0.0.1:5173`, with an optional separate API origin. They are saved per project. **Repository defaults** clears the selection.

For **API_TestProject**, open `apps/web`. Keep the Docker services running, then save **DemoShop Docker** with Web `http://127.0.0.1:5173` and API `http://127.0.0.1:3001`. The equivalent CLI flow is:

```sh
qa-harness targets save "DemoShop Docker" --web http://127.0.0.1:5173 --api http://127.0.0.1:3001
qa-harness run /page
qa-harness run /api-health
qa-harness api list
qa-harness report --open
```

Use `qa-harness targets use "DemoShop Docker"` to switch back to that profile later and `qa-harness targets default` to return to repository startup.

Built-in browser and k6 checks attach to the existing Web URL without starting another server. The Playwright adapter supplies that URL as `baseURL` and suppresses config-owned `webServer` for attached runs. Project setup hooks and scripts can still start their own processes. Repository executions receive `WEB_URL` and, when configured, `API_URL`.

### Run and save an OpenAPI request

With an API profile selected, open `/api` in Desktop. Discovery looks for OpenAPI 3 JSON at `/docs/json`, `/openapi.json`, `/swagger.json`, `/v3/api-docs` and `/swagger/v1/swagger.json` on the saved origin. DemoShop serves it at `/docs/json`. Filter by method, path, summary or tag, then select an operation. The explorer accepts documented scalar parameters and JSON request bodies. Supply a bearer token for a one-off request if needed. The response preview shows HTTP status, elapsed time and a bounded body preview.

Select **Save as check** to reuse the operation and entered inputs. For example, name the check `product-details`, expect status `200`, and use JSON Pointer keys for exact field values.

```json
{
  "/id": "p-101",
  "/currency": "USD"
}
```

Nested values and array indexes work with pointers such as `/items/0/id`. Run `/product-details` from the desktop picker or `qa-harness run /product-details`. Saved checks currently use unauthenticated requests and stay local to the project profile. Supported request bodies are JSON. Multipart forms and XML are outside this explorer's scope.

### Optional k6 and ZAP tools

- **k6.** Install k6 on `PATH` or set its executable in Desktop Settings. `/performance` uses one virtual user with one-second pauses between requests. Each response must be 2xx with a nonempty body. The report includes latency for inspection. The built-in smoke workload has fixed request and success thresholds.
- **ZAP.** For the portable app, configure the ZAP 2.17.0 jar and a compatible Java executable in Desktop Settings. `/security` runs the repo suite with a disposable Safe Mode session on loopback. Findings cover local HTTP traffic captured by the configured proxy. Independently configured contexts can bypass it. A run with zero captured local requests is incomplete. Findings are advisory. [ZAP passive scanning](https://www.zaproxy.org/docs/desktop/addons/passive-scanner/)

The CLI reads the same tool settings as the portable desktop app when both use the default local data directory.

### Authenticated ZAP checks on staging

Add `.qa-harness-zap.json` next to your Playwright config. Set the HTTPS origin you use for staging, the session cookie name, and the protected requests the journey should make. Use `"session": {"header": "Authorization"}` for a suite that sends bearer tokens. The profile contains names and paths only. Keep credentials in your existing Playwright secret loader or pass `QA_STAGING_*` environment variables to the CLI or Desktop process and read them in your login fixture.

```json
{
  "origin": "https://staging.example.com",
  "project": "signed-in",
  "session": {"cookie": "session"},
  "routes": [
    {"method": "GET", "path": "/api/account"},
    {
      "method": "GET",
      "path": "/checkout",
      "responseHeader": {"name": "X-Account-State", "value": "signed-in"}
    }
  ]
}
```

Choose a Playwright `project` that declares your login project as a dependency, or omit it to run the whole suite. The harness preserves configured setup, teardown, storage state, and fixtures. It replaces `baseURL`, sets `QA_WEB_URL` and `WEB_URL`, and skips the configured Playwright dev server. Set any other staging URLs in your fixtures. Passive findings and route evidence are scoped to the configured origin, so use a protected route on that origin to verify sign-in.

Run **/security-staging** from the Desktop picker, then choose **History → Open report**. From the CLI, run `qa-harness run /security-staging` and `qa-harness report --open`. The report lists each expected method and exact path, how often ZAP saw it, and how many requests had the configured credential and an HTTP 2xx response. Use a server-controlled, non-secret `responseHeader` when a route can return 2xx for signed-out users. Query parameters are ignored for matching and omitted from reports.

The result is **Incomplete** if Playwright or its login setup fails, any required route is missing or unverified, or ZAP cannot finish passive processing or read the history. The CLI returns exit code 2. ZAP runs in Safe Mode with advisory findings. For an HTTPS profile, Playwright ignores certificate errors in those test contexts to accept the disposable proxy's certificate. Use a disposable staging identity. The harness discards ZAP history and Playwright run artifacts after the check. Any storage state explicitly saved by the repo's setup remains subject to that repo's cleanup.

To verify the integration locally, install Chromium for the repository's Playwright version and run `npm run test:zap` from `desktop/portable` with `QA_ZAP_JAVA` and `QA_ZAP_JAR` set to absolute paths. The smoke uses OpenSSL to create a temporary HTTPS fixture and exercises successful login, a signed-out redirect, and proxy bypass.

## Reports and run history

Desktop **History → Open report** generates a branded HTML summary with the outcome, target, timing and the evidence recorded for that run. The CLI writes the summary after each execution. Older entries open in the current format with the data they originally recorded.

| Run type | What the report shows |
| --- | --- |
| Built-in browser and accessibility | Findings, screenshot, runner log and JSON when available |
| Repository Playwright and authored specs | Test results when recorded, plus links to Playwright HTML and artifacts. Traces, screenshots and videos depend on the check and repo configuration. |
| One-off API request | Method, documented path, status and duration. The saved summary omits input values, credentials and the response body. |
| Saved API check | Expected and received HTTP status, expected JSON field values and a matched, mismatch, missing or unavailable result per field. The report omits actual response field values and full response bodies. |
| k6 and ZAP | k6 request count, check rate and latency, or ZAP coverage and findings. Authenticated staging runs show each required route and whether sign-in was verified. Both include links to adapter-specific HTML and JSON. |

```sh
qa-harness history
qa-harness report --open
qa-harness report RUN_ID --open
qa-harness report RUN_ID --json
```

Replace `RUN_ID` with an ID from `history`. A unique ID prefix also works. The latest report can be a failed run. On a headless machine, omit `--open` to print the report path. Copy the full run folder to keep its evidence links usable elsewhere. Desktop offers **Rerun** for failed checks. When the action is still available, it creates a new entry using the current checkout and active target. Repeat one-off API requests from the explorer.

The desktop app and CLI identify projects by their resolved folder path and share a local data directory by default. History, target profiles and saved API checks follow that local project identity. Moving the project changes the lookup path. The CLI accepts `--project <folder>` to work from another directory and `--data <folder>` for isolated settings and run records. For CI, use `--json` and the exit status. Runs return `0` on pass, `1` on test failure, and `2` on an incomplete run or runner error. `--verbose` includes runner logs in human-readable output. `--logo` shows the terminal mark and the bundled logo path.

### Release handoff

Commit `.qa-harness-release.json` alongside the repository's Playwright config and [ZAP staging profile](#authenticated-zap-checks-on-staging). Use the same origin in both profiles.

```json
{
  "origin": "https://staging.example.com",
  "revisionPath": "/release-revision",
  "maxAgeHours": 24
}
```

Expose a same-origin, read-only endpoint at `revisionPath` that returns `{"revision":"<full Git commit ID>"}` from the deployed build. The harness queries it without credentials and rejects redirects. Deploy the candidate to that origin, check out the same commit with a clean Git worktree, and ensure Playwright, k6, Java and ZAP are available. Use the repository's ignored files or `QA_STAGING_*` variables for disposable test credentials. Playwright and k6 attach to the release origin, and ZAP checks the signed-in routes from the committed staging profile.

In Desktop, open **History → Release handoff**, enter the candidate tag or commit, and choose **Run checks and build report**. Choose **Build report** to review existing evidence. The CLI provides the same workflow:

```sh
qa-harness handoff v1.2.0-rc.1 --run --open
qa-harness handoff v1.2.0-rc.1 --json
```

The report resolves the ref to a full commit ID, loads the policy from that commit, and links the most recent attempt for each required check on that candidate. Each release run verifies the checkout and deployment before and after execution. The report is **Ready** only when all three required checks pass with fresh evidence. **Missing** means no release run was found, **Stale** means the revision or target differs or the evidence expired, and **Incomplete** covers cases such as a dirty checkout, missing native results, skipped or flaky Playwright tests, unverified signed-in routes, or unfinished passive processing. A newer incomplete attempt blocks handoff even if an earlier attempt passed. The k6 requirement runs the five-request smoke check. Its report includes latency for inspection.

For CI, archive the project history directory so the result links travel with the handoff HTML and JSON. Run with `--data` outside the project checkout if you use an isolated data directory. The handoff CLI returns `0` for Ready, `1` for Blocked, and `2` if it could not build the report. To reproduce a blocked result, open its linked report, correct the recorded condition, and run the handoff again from the same commit. Run `npm run test:handoff` from `desktop/portable` with `K6_BIN`, `QA_ZAP_JAVA`, and `QA_ZAP_JAR` to exercise the workflow against the disposable fixture.

## Modularity and extension points

The portable desktop app and CLI share discovery, execution, and reporting. Add project-level coverage with repo scripts, Playwright specs, shared slash instructions, saved API checks, or custom [check runner plugins](#add-a-check-runner-plugin). Plugins are versioned, repo-owned Node entry points with a shared result format.

| Layer | Where | Responsibility |
| --- | --- | --- |
| Desktop and CLI | [Electron main](desktop/portable/main.mjs), [renderer](desktop/portable/ui/), [CLI](desktop/portable/cli.mjs) | Project selection, input, provider routing and output. Desktop adds approvals and API request editing. |
| Project model | [core.mjs](desktop/portable/core.mjs) | Discovery, command parsing, target profiles, local history and validated Playwright rendering. |
| Shared runner | [runner.mjs](desktop/portable/runner.mjs) | Resolves available checks, chooses execution paths, and records per-run outcomes and artifacts. |
| Engine adapters | [package-run.mjs](desktop/package-run.mjs), [site.mjs](desktop/site.mjs), [Playwright config adapters](desktop/repo-playwright.mjs), [ZAP adapter](desktop/zap-passive.mjs), [k6 smoke](qa/performance/smoke.js) | Launch repo commands, serve static content, run browsers, and collect tool-specific results. |
| OpenAPI and assertions | [openapi.mjs](desktop/portable/openapi.mjs), [api-checks.mjs](desktop/portable/api-checks.mjs) | Discover operations, form local HTTP requests, store reusable assertions, and compare responses. |
| Plugin contract | [plugins.mjs](desktop/portable/plugins.mjs) | Discovers manifest checks and validates structured results and artifact paths. |
| Reports | [reports.mjs](desktop/portable/reports.mjs) | Convert recorded evidence into the common HTML view and preserve links to tool-native artifacts. |
| Pilot | [qa/](qa/) | Disposable profile app, account fixtures, Playwright suites, known-defect variants and proof commands. |

**Extend an individual project**

- Add a recognized repo script such as `test:checkout` to expose existing tooling as a local check. The repo owns the command, its setup, and its exit status.
- Add tests to the repository's Playwright suite to cover custom journeys, visual baselines, logged-in scenarios or non-home-page accessibility. Run them through `/playwright`.
- Commit shared slash instructions for a workflow your team repeats. Store deterministic coverage in the underlying repo check or Playwright spec.
- Use saved API requests for local status and exact-field assertions. Use repo-owned tests for versioned API contracts, authenticated replay or broader schema validation.

**Extend the harness itself**

A new built-in adapter usually touches discovery and availability in `core.mjs` or `runner.mjs`, execution in `runner.mjs` or `package-run.mjs`, and evidence handling in `reports.mjs`. If the adapter ships a new file, add it to [staging](desktop/portable/stage.mjs) so it reaches both packages. The shared runner exposes internal `openProject` and `execute` functions. Their interfaces and the run evidence formats are maintained with the app source.

Current boundaries include loopback HTTP target profiles, one selected app package at a time, a fixed k6 smoke workload, passive ZAP analysis, and OpenAI-based routing. Compose orchestration, remote test targets, a global plugin registry, and automatic cross-client migration from the native Mac edition are outside the current preview. Opening and running project checks invokes local repository code. Use repos you trust.


### Add a check runner plugin

Commit `.qa-harness-plugins.json` at the selected app package root, alongside a JavaScript entry file. Reopen the project in Desktop after changing the manifest. The entry appears as `/plugin:checkout` in the desktop slash picker, `qa-harness checks`, and the CLI's interactive picker.

Before running a plugin, review the repository and its runner files. In Desktop, choose **Plugin trust → Trust plugins** for the selected project. In the CLI, use:

```sh
qa-harness trust status
qa-harness trust grant
qa-harness run /plugin:checkout guest
qa-harness trust revoke
```

Approvals are local to the resolved project folder and shared between Desktop and CLI when they use the same harness data directory. Store the data directory outside the project. A changed plugin declaration or entry file requires renewed approval. Approvals apply to direct requests, model-selected runs and history reruns. The check runs without an OpenAI key when invoked by slash name. The plugin runs with your user permissions, including access to its imports and any external tools it launches. See the [security policy](SECURITY.md) for the scope of project trust.

```json
{
  "version": 1,
  "checks": [
    {
      "name": "checkout",
      "description": "Check the checkout page",
      "entry": "checks/checkout.mjs"
    }
  ]
}
```

Each check needs a unique lower-case name, a description, and a relative `.mjs`, `.cjs` or `.js` file inside the selected package. The `/plugin:` prefix keeps plugin names distinct from shared commands and built-in checks. Discovery reads manifest metadata. Selecting a check starts the entry in a separate Node process with the project folder as its working directory. A Node entry can call another installed tool. The harness supplies the selected target URLs and the project owns any additional setup, including startup when no target is attached. Run plugins from repositories you trust, with the same local access as other repo checks.

| Environment value | Meaning |
| --- | --- |
| `QA_HARNESS_ARGUMENT` | Optional text after the slash name, as one string. Desktop reruns reuse the recorded argument. Keep secrets out of it. |
| `WEB_URL`, `API_URL` | The attached profile's Web and API origins, when set. |
| `QA_HARNESS_OUTPUT_DIR` | Unique directory for this execution's evidence. |
| `QA_HARNESS_RESULT` | File path for an optional structured JSON result. |

Use exit code `0` for pass, `1` for assertion failure, and `2` for setup or execution error. Other nonzero codes also appear as runner errors. Standard output and standard error go to the run log. The runner uses the same ten-minute execution limit as repository checks. The report includes optional `summary` text, `findings` (text array), `metrics` (labels mapped to numbers or text), and `artifacts` (objects with a `label` and a slash-separated file `path` relative to the run directory). The JSON file is limited to 128 KiB. Invalid result data is recorded as a runner error. Report formatting escapes plugin text and links only to files within the run directory.

Example `checks/checkout.mjs` for a local app that serves `/checkout`:

```js
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

const { WEB_URL, QA_HARNESS_ARGUMENT, QA_HARNESS_OUTPUT_DIR, QA_HARNESS_RESULT } = process.env;

try {
  if (!WEB_URL) throw Error('Select a local Web target before running the checkout check.');
  const scenario = QA_HARNESS_ARGUMENT || 'guest';
  const response = await fetch(new URL('/checkout', WEB_URL), {
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  await writeFile(path.join(QA_HARNESS_OUTPUT_DIR, 'status.txt'), String(response.status));
  await writeFile(QA_HARNESS_RESULT, JSON.stringify({
    summary: 'Checkout page response',
    findings: response.ok ? [] : ['Expected a successful checkout page response.'],
    metrics: { Scenario: scenario, 'HTTP status': response.status },
    artifacts: [{ label: 'Response status', path: 'status.txt' }],
  }));
  process.exitCode = response.ok ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
```

Open the result from **History** in Desktop, or run `qa-harness report --open` from the project folder. Pass a run ID to open an older result. This contract is available in the cross-platform desktop app and installable CLI.

### Development roadmap

- Complete native Windows and Intel Mac validation and add signed release builds and rollback documentation.
- Improve first-run checks for Chromium, k6, ZAP and Java, and broaden authenticated fixture discovery.
- Expand onboarding for monorepos and apps with multiple services.
- Support project-owned performance thresholds and passive scan coverage requirements.

## Profile pilot

The included **PROFILE-01** app is a disposable loopback fixture. A synthetic user begins with the display name **Before**, saves **After**, then reads it in a fresh signed-in Chromium session. Each test creates its own account and cleans it up. The API suite covers the 40-character boundary, rejected writes and unauthorized updates.

```sh
cd qa
npm ci
npx playwright install chromium
npm run qa -- run pr
npm run qa -- prove PROFILE-01
npm run qa -- prove review
```

`run pr` runs seven checks across four Playwright projects. `npm run test:smoke` runs the functional API and UI projects. Use `test:api`, `test:ui`, `test:a11y` or `test:visual` for one project, and `npm run qa -- run pr --workers=2` to check parallel isolation. `npm run qa -- plan --changed-from origin/main --explain` prints the changed paths and selection rationale. It currently retains all four projects.

| Proof | Controlled regression | Required signal |
| --- | --- | --- |
| Persistence | The server acknowledges the save and drops the write | The new session still reads **Before** and fails the persistence assertion. |
| Visual | The editor's Save and Cancel row shifts 48 pixels | Screenshot assertion failure with expected, actual and diff images. |
| Accessibility | The display-name label loses its association | axe reports the label violation on the relevant selector. |
| Keyboard | Focus is lost when Escape dismisses the dialog | The focus-restoration assertion fails on **Edit profile**. |

Each proof compares a passing good build with the corresponding intentionally defective build. A surviving defect or an unrelated failure causes the proof to fail. Find evidence under `qa/artifacts/<run>/`. Use `npx playwright show-report <run-directory>/good/html` from `qa/` to inspect the good run. The proof writes `proof.json` with its verdict and evidence paths.

Visual baselines are platform-specific. The pilot includes macOS and Linux references. To review an intentional change, inspect the expected, actual and diff images, then run `npm run qa -- baseline visual` on the baseline platform. Generate Linux references in the same pinned Playwright image used by the [pilot workflow](.github/workflows/pilot.yml). A Windows baseline needs to be generated and reviewed on Windows. For release review, also walk the dialog with a screen reader to check its announcement, label, save confirmation and focus restoration.

### Profile performance baseline

With k6 on `PATH`, run these commands from the repository:

```sh
cd qa
npm run perf:baseline -- profile-read
npm run perf:prove -- profile-read
```

Set `K6_BIN` to the executable path if k6 is installed elsewhere. Each run starts its own loopback pilot and seeds one synthetic account. The workload warms up for two seconds and then measures five authenticated profile reads per second for five seconds. A passing run delivers at least 25 reads with zero dropped iterations, zero HTTP errors, the expected profile on every response, and p95 latency below 180 ms. These defaults define the local pilot budget. Service-specific budgets and traffic profiles require a reserved environment and service owner approval.

Open the printed `k6-report.html` under `qa/artifacts/<run>/performance/`. It records the fixture and workload revisions, target and achieved rates, request counts, correctness, and latency. `perf:baseline` exits with 0 for a pass, 1 for a measured failure, or 2 for insufficient load or a runner error. `perf:prove` succeeds only if the healthy run passes, the wrong HTTP 200 payload fails correctness, the slow response fails the latency budget, and too few virtual users make the run incomplete. Its `proof.json` links each report.

## Build and verify

From `desktop/portable/` with Node and npm installed:

```sh
npm ci
npm test
npm run start
npm run dist:cli
```

`dist:cli` writes the npm archive under `desktop/dist/cli/`. After installing the pinned Chromium, use `npm run test:cli -- ../dist/cli/qa-harness-0.18.0.tgz` to smoke-test the installed archive. The [CLI delivery workflow](.github/workflows/cli-delivery.yml) checks that the same archive installs and runs on Linux and Windows.

On the target desktop OS, use the matching packaging command from `desktop/portable/`.

```sh
npm run dist -- --win nsis --x64
npm run dist -- --linux AppImage --x64
npm run dist -- --mac dmg --arm64 --x64
```

The [desktop delivery workflow](.github/workflows/desktop-delivery.yml) builds and smoke-tests the packaged app on Windows x64, Linux x64, Intel Mac and Apple Silicon. To test a local unpacked build, run `node desktop-smoke.mjs <app-executable>`. Set `QA_SMOKE_BROWSER=1` to include a browser and local dev-server check.

Run `node assemble-delivery.mjs <package> ...` to collect previews and SHA-256 checksums under `desktop/dist/delivery/`. On macOS or Linux verify with `shasum -a 256 -c SHA256SUMS.txt` from that folder. On Windows compare `Get-FileHash -Algorithm SHA256 <package>` with the published checksum. The previews use development signing where applicable. Public delivery still needs Windows signing and macOS Developer ID signing and notarization.

### Publish a preview

Set the version in `desktop/portable/package.json` and its lockfile, then commit that change. Push a matching `vX.Y.Z` or `vX.Y.Z-preview.N` tag to publish a GitHub prerelease. For example, with package version `0.18.0`, a new preview can use:

```sh
git tag v0.18.0-preview.2
git push origin v0.18.0-preview.2
```

Push a candidate tag such as `v0.18.0-rc.1` or `v0.18.0-preview.3` to start the [Preview release workflow](.github/workflows/preview-release.yml). The version must match both desktop package manifests. The workflow runs the desktop and CLI matrices, profile regression proofs, and the staging release handoff. **Ready** staging evidence must match the tag, full commit, and workflow run and still be within the policy's evidence window when publication starts and when the draft goes public.

Configure the **staging** GitHub Actions environment before pushing a tag:

1. Set the environment variable `QA_STAGING_ORIGIN` to the exact HTTPS origin in the committed [release handoff policy](#release-handoff). Set `QA_RELEASE_PROJECT` to the repository-relative staging test package if it lives in a subdirectory. It defaults to the repository root. The package needs an npm lockfile, a Playwright configuration, and the committed release and ZAP profiles.
2. If the login fixture needs credentials, add `QA_STAGING_USERNAME` and `QA_STAGING_PASSWORD` as environment secrets. The workflow passes them to the staging check step, and Playwright reads them from the environment.
3. Have your staging deployment serve the candidate commit at the policy's revision endpoint. The workflow waits up to five minutes for that commit to appear before running the checks.

Download **staging-release-handoff** from the Actions run and open `index.html`. It links to each check's verdict, revision and metrics and includes a machine-readable `handoff.json`. Failed or incomplete runs publish the report as an Actions artifact. The uploaded report contains summary data. Playwright traces, raw logs, and authentication state stay on the runner.

After all jobs pass, the workflow collects the five tested packages and generates `SHA256SUMS.txt`. The publisher waits for the draft to appear, verifies GitHub's uploaded asset digests, and confirms that the tag still points to the candidate before publishing. Retrying a failed publish can resume the same draft while its handoff remains fresh.

To verify the pipeline manually, run **Preview release** from Actions on the candidate ref and enter a tag matching its package version. The run keeps the report and, when Ready, the packages and checksums in Actions artifacts. Existing previews are available on the [Releases page](https://github.com/florin-stefan/automation-harness/releases).

### Separate native macOS preview

**QA Harness** is the earlier Apple Silicon Swift edition. Open `desktop/dist/QA Harness.dmg` and drag the app into Applications. It includes the profile example, Node, headless Chromium, axe, k6, ZAP and Java. It keeps its data in `~/Library/Application Support/QA Harness/` and its OpenAI key in macOS Keychain. The portable app and CLI use a separate data profile. The repo command file can be shared across editions.

Build the Swift edition with `desktop/build.sh`. To verify its packaged engine, compile `swiftc desktop/{Engine,Discovery,Authoring,History,Runner}.swift desktop/tests/DesktopSmoke.swift -o /tmp/qa-desktop-smoke` from the repo root, then run `/tmp/qa-desktop-smoke "/Applications/QA Harness.app"` against the installed app. The smoke test uses simulated provider responses and the real packaged runner.
