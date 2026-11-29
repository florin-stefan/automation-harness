import { writeFile } from 'node:fs/promises';
import path from 'node:path';

// Serialized into temporary Playwright configs so repository-relative paths keep working.
export function attachedTarget(base) {
  const baseURL = process.env.QA_WEB_URL;
  if (!baseURL) return base;
  return {
    ...base,
    webServer: undefined,
    use: { ...base.use, baseURL },
    projects: base.projects?.map(project => ({ ...project, use: { ...project.use, baseURL } })),
  };
}

export async function attachedConfig(config, wrapper) {
  await writeFile(wrapper, `import loaded from ${JSON.stringify('./' + config)};
export default (${attachedTarget.toString()})(loaded.default ?? loaded);
`, { flag: 'wx' });
}

export async function authoredConfig(root, output, file, config, wrapper) {
  const quoted = JSON.stringify;
  const selectedFile = path.join(root, file).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = `import loaded from ${quoted('./' + config)};

const base = (${attachedTarget.toString()})(loaded.default ?? loaded);
const authored = new RegExp(${quoted('^' + selectedFile + '$')});
const root = ${quoted(root)};
const results = ${quoted(path.join(output, 'results'))};
const projects = base.projects ?? [];
const dependencies = new Set(projects.flatMap(project =>
  [...(project.dependencies ?? []), project.teardown].filter(Boolean)));
const runnable = projects.filter(project => !dependencies.has(project.name));
const authenticated = runnable.filter(project => project.use?.storageState ?? base.use?.storageState);
const withSetup = runnable.filter(project => project.dependencies?.length);
const selected = new Set(authenticated.length ? authenticated : withSetup.length ? withSetup : runnable);
const needed = new Set(selected);
function includeDependencies(project) {
  for (const name of [...(project.dependencies ?? []), project.teardown]) {
    const dependency = projects.find(candidate => candidate.name === name);
    if (dependency && !needed.has(dependency)) {
      needed.add(dependency);
      includeDependencies(dependency);
    }
  }
}
for (const project of selected) includeDependencies(project);
const onlyAuthored = { testDir: root, testMatch: authored, testIgnore: [], respectGitIgnore: false };
export default {
  ...base,
  use: { trace: 'retain-on-failure', ...base.use },
  ...(projects.length ? {
    projects: projects.filter(project => needed.has(project)).map((project, index) => ({
      ...project,
      ...(selected.has(project) ? onlyAuthored : {}),
      outputDir: results + '/' + index,
    }))
  } : onlyAuthored),
  outputDir: results,
  reporter: [['list'], ['html', { open: 'never', outputFolder: ${quoted(path.join(output, 'html'))} }]],
};
`;
  await writeFile(wrapper, source, { flag: 'wx' });
}
