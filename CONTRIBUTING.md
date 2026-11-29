# Contributing to QA Harness

Use a recent Node.js 24 LTS installation with npm for development. The installable CLI supports Node.js 22.12 or newer. From the repository root, install dependencies and run the checks that match your change.

```sh
cd desktop/portable
npm ci
npm test
npx playwright install --only-shell chromium
npm run dist:cli
npm run test:cli -- ../dist/cli/qa-harness-0.18.0.tgz
```

On Linux, add `--with-deps` when installing Chromium on a minimal host and install `xdg-utils` for the report opener smoke test. `npm run start` launches the Electron app in development. See [Build and verify](README.md#build-and-verify) for packaged desktop checks and the [profile pilot](README.md#profile-pilot) for the Playwright regression proofs.

For bug reports, include the harness version, OS, architecture, exact command or UI flow, and the expected and observed behavior. Use a small synthetic reproduction when possible. Review logs and reports before sharing them and use the [security policy](SECURITY.md) for vulnerabilities.

For pull requests, describe the behavior change and how you verified it. Plugins and test runners should use the [documented contract](README.md#add-a-check-runner-plugin). Keep shared behavior in the runner so Desktop and CLI see the same outcome. For a deliberate visual change, include the reviewed baseline diff for the relevant platform. Keep keys, browser state, local history, reports, and built installers out of commits.

The project's source contributions use the [MIT license](LICENSE). Third-party runtimes and dependencies retain their own license terms.
