// Bundles the plugin into main.js, the one script Obsidian loads.
// `node esbuild.config.mjs` watches for changes; add `production` for a one-off minified build.
import builtins from 'node:module'
import esbuild from 'esbuild'

const production = process.argv[2] === 'production'

const context = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  // Obsidian provides these at runtime; bundling them would break the plugin.
  external: [
    'obsidian',
    'electron',
    '@codemirror/*',
    '@lezer/*',
    ...builtins.builtinModules,
  ],
  format: 'cjs',
  target: 'es2022',
  logLevel: 'info',
  sourcemap: production ? false : 'inline',
  treeShaking: true,
  minify: production,
  outfile: 'main.js',
})

if (production) {
  await context.rebuild()
  await context.dispose()
} else {
  await context.watch()
}
