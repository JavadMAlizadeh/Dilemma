// Bundles the extension host code, the webview app and its stylesheet.
//   node esbuild.mjs               one-off development build (+ smoke test harness)
//   node esbuild.mjs --watch       rebuild on change
//   node esbuild.mjs --production  minified build used for packaging
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

const common = {
  bundle: true,
  sourcemap: production ? false : 'linked',
  minify: production,
  logLevel: 'info',
  legalComments: 'none',
};

const builds = [
  {
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
  },
  {
    ...common,
    entryPoints: ['webview/main.ts'],
    outfile: 'dist/webview.js',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
  },
  {
    ...common,
    entryPoints: ['webview/styles.css'],
    outfile: 'dist/webview.css',
  },
];

if (!production) {
  // Headless checks that need no VS Code: the engine test, the real-CLI smoke test and the benchmark harness.
  for (const name of ['engine-test', 'smoke', 'bench']) {
    builds.push({
      ...common,
      entryPoints: [`scripts/${name}.ts`],
      outfile: `out/${name}.js`,
      platform: 'node',
      format: 'cjs',
      target: 'node20',
    });
  }
}

if (watch) {
  const contexts = await Promise.all(builds.map((b) => esbuild.context(b)));
  await Promise.all(contexts.map((c) => c.watch()));
  console.log('[dilemma] watching for changes…');
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
