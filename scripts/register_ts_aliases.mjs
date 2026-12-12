/**
 * Node.js native TS/JSON alias resolver for running automated regression suites
 * directly against `src/` modules (`@/`, `@config/`, `@data/`) without extra dependencies.
 */
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const ALIASES = [
  ['@config/', path.join(ROOT, 'config') + path.sep],
  ['@data/', path.join(ROOT, 'data') + path.sep],
  ['@/', path.join(ROOT, 'src') + path.sep],
];

function resolveFileCandidate(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.json`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) {
      return c;
    }
  }
  return null;
}

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    for (const [prefix, targetDir] of ALIASES) {
      if (specifier.startsWith(prefix)) {
        const rel = specifier.slice(prefix.length);
        const found = resolveFileCandidate(path.join(targetDir, rel));
        if (found) {
          return {
            url: pathToFileURL(found).href,
            shortCircuit: true,
          };
        }
      }
    }

    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file:')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const found = resolveFileCandidate(path.resolve(parentDir, specifier));
      if (found) {
        return {
          url: pathToFileURL(found).href,
          shortCircuit: true,
        };
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.json')) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, 'utf8');
      return {
        format: 'module',
        source: `export default ${raw};`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
