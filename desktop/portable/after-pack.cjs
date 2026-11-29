const { cp } = require('node:fs/promises');
const path = require('node:path');

module.exports = async function afterPack(context) {
  // electron-builder filters node_modules from resource globs. These JS-only
  // runner dependencies have already been selected from the lockfile by stage.mjs.
  const resources = context.packager.getResourcesDir(context.appOutDir);
  await cp(path.join(__dirname, 'staged/node_modules'), path.join(resources, 'runner/node_modules'),
    { recursive: true, dereference: true });
};
