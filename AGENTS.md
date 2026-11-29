# Working on QA Harness

- Reuse the shared runner for execution and reporting across the portable desktop app and CLI. Keep plugin trust enforcement in the shared execution path so every invocation, including reruns and model-selected actions, checks the same approval.
- Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and verification. Run the affected workflow locally when changing a distribution package, adapter, or trust behavior. Use synthetic fixtures and temporary profiles for smoke tests.
- Document changes to shared commands, plugin inputs or results, and release workflows in the README. Keep locally generated or private evidence out of commits.
