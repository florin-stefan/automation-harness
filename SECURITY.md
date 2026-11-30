# Security policy

## Reporting a vulnerability

Use **Security → Report a vulnerability** in the public GitHub repository to send a private report. Maintainers should enable private vulnerability reporting before publishing the preview. If the form is unavailable, ask for a private contact in a public issue and keep the vulnerability details out of that issue.

Include the QA Harness version, platform, affected workflow, and a minimal synthetic description. Remove tokens, authentication state, repository secrets and private reports before sharing evidence. The current preview is the supported line for reports and fixes.

## Trust and data

- Plugin trust allows registered runners to execute with your user account. The approval covers one canonical project path and the reviewed plugin declarations and entry files. Imported code and external tools have the same local access as the runner. Review the repository and its dependencies before granting trust.
- Desktop and CLI share the approval when they use the same local harness data directory. Review the plugin files after an update and revoke access from **Plugin trust** or `qa-harness trust revoke` when needed.
- Built-in repository checks can still invoke package scripts, Playwright configuration, and test fixtures. Run those checks in repositories you trust. The plugin gate applies to registered plugin executions.
- Direct checks are local. Plain-language routing sends the request and available check descriptions to OpenAI. Authoring can also send selected UI labels, local routes, test names, and relative source and fixture paths. When you choose **Draft with OpenAI** from a work-item preview, the request includes the previewed work item and your scenario. Tracker credentials stay out of model requests. Jira uses read-only Atlassian OAuth and a session token in desktop memory. Keep the Atlassian client secret on the HTTPS OAuth service. Review locally saved traces, logs and artifacts before publishing them.
