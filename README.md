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
| Signed-in Playwright | Run the repo suite or author a spec with Desktop | Reuses the repo's Playwright login setup, storage state or a supported local fixture. |
| API readiness | `/api-health` with a selected API URL | Sends `GET /health` and records HTTP status. |
| OpenAPI request explorer | `/api` or **API requests** in Desktop. `qa-harness api list` lists operations in the CLI. | Finds OpenAPI 3 JSON on the attached API and lets Desktop users send a documented request. |
| Saved API assertions | **Save as check** in Desktop, then run its slash name in either client | Replays a documented request against the active API and compares status and selected JSON fields. |
| Performance smoke | `/performance` with k6 and a discovered dev script or attached Web URL | Sends five sequential requests to `/`. Records request count, pass rate and latency. |
| Passive security | `/security` with a repo Playwright config, ZAP and Java | Runs repo Playwright through a loopback ZAP proxy in Safe Mode and records observed HTTP coverage and advisory findings. |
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

## Reports and run history

Desktop **History → Open report** generates a branded HTML summary with the outcome, target, timing and the evidence recorded for that run. The CLI writes the summary after each execution. Older entries open in the current format with the data they originally recorded.

| Run type | What the report shows |
| --- | --- |
| Built-in browser and accessibility | Findings, screenshot, runner log and JSON when available |
| Repository Playwright and authored specs | Test results when recorded, plus links to Playwright HTML and artifacts. Traces, screenshots and videos depend on the check and repo configuration. |
| One-off API request | Method, documented path, status and duration. The saved summary omits input values, credentials and the response body. |
| Saved API check | Expected and received HTTP status, expected JSON field values and a matched, mismatch, missing or unavailable result per field. The report omits actual response field values and full response bodies. |
| k6 and ZAP | k6 request count, check rate and latency, or ZAP coverage and findings. Both include links to adapter-specific HTML and JSON. |

```sh
qa-harness history
qa-harness report --open
qa-harness report RUN_ID --open
qa-harness report RUN_ID --json
```

Replace `RUN_ID` with an ID from `history`. A unique ID prefix also works. The latest report can be a failed run. On a headless machine, omit `--open` to print the report path. Copy the full run folder to keep its evidence links usable elsewhere. Desktop offers **Rerun** for failed checks. When the action is still available, it creates a new entry using the current checkout and active target. Repeat one-off API requests from the explorer.

The desktop app and CLI identify projects by their resolved folder path and share a local data directory by default. History, target profiles and saved API checks follow that local project identity. Moving the project changes the lookup path. The CLI accepts `--project <folder>` to work from another directory and `--data <folder>` for isolated settings and run records. For CI, use `--json` and the exit status. Runs return `0` on pass, `1` on test failure, and `2` on a runner error. `--verbose` includes runner logs in human-readable output. `--logo` shows the terminal mark and the bundled logo path.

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

The [Preview release workflow](.github/workflows/preview-release.yml) runs the desktop and CLI matrices and the profile regression proofs. After they pass, it collects the five tested packages, generates `SHA256SUMS.txt`, and waits for GitHub to show the new draft before uploading the files. It checks GitHub's uploaded asset digests and the tag's commit before publishing the draft as a prerelease. A failed check prevents publication. Rerunning a failed publication can resume the workflow's draft for the same tag and commit.

To verify the entire build and test pipeline without publishing, run **Preview release** manually from Actions and enter a tag matching the selected branch's package version. The run keeps the packages and checksum file in the `preview-with-checksums` artifact. Existing previews are available on the [Releases page](https://github.com/florin-stefan/automation-harness/releases).

### Separate native macOS preview

**QA Harness** is the earlier Apple Silicon Swift edition. Open `desktop/dist/QA Harness.dmg` and drag the app into Applications. It includes the profile example, Node, headless Chromium, axe, k6, ZAP and Java. It keeps its data in `~/Library/Application Support/QA Harness/` and its OpenAI key in macOS Keychain. The portable app and CLI use a separate data profile. The repo command file can be shared across editions.

Build the Swift edition with `desktop/build.sh`. To verify its packaged engine, compile `swiftc desktop/{Engine,Discovery,Authoring,History,Runner}.swift desktop/tests/DesktopSmoke.swift -o /tmp/qa-desktop-smoke` from the repo root, then run `/tmp/qa-desktop-smoke "/Applications/QA Harness.app"` against the installed app. The smoke test uses simulated provider responses and the real packaged runner.
