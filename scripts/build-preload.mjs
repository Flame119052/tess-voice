import { build } from 'esbuild'
await build({
  entryPoints: ['src/preload.ts'],
  outfile: 'dist/preload.cjs',
  bundle: true,
  format: 'cjs',
  platform: 'node',
  external: ['electron'],
  target: 'node22'
})
