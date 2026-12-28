// Portable build for local demos: embed the app, styles and both quote snapshots.
// Keep the regular build split for deployment.
import { build } from 'vite';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';

const local = path => fileURLToPath(new URL('../' + path, import.meta.url));
const { output } = await build({
  configFile: false, root: local(''), plugins: [react()], logLevel: 'error',
  resolve: { alias: { '@': local('src'), '@data': local('data'), '@config': local('config') } },
  build: { write: false, modulePreload: false, rollupOptions: { output: { inlineDynamicImports: true } } },
});
const script = output.find(o => o.type === 'chunk' && o.isEntry);
const styles = output.find(o => o.fileName.endsWith('.css'));
if (!script || script.imports.length || script.dynamicImports.length || !styles) {
  throw new Error('Preview must be self contained');
}
const icon = await readFile(local('public/lens.svg'), 'utf8');
const html = (await readFile(local('index.html'), 'utf8'))
  .replace('/lens.svg', 'data:image/svg+xml,' + encodeURIComponent(icon))
  .replace('</head>', () => '<style>' + styles.source + '</style></head>')
  .replace(/<script type="module" src="\/src\/main.tsx"><\/script>/,
    () => '<script type="module">' + script.code.replace(/<\/script/gi, '<\\/script') + '</script>');
await mkdir(local('dist'), { recursive: true });
await writeFile(local('dist/Portfolio-X-Ray.html'), html);
