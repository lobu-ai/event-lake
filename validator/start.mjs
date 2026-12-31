// Local development only. Keep AWS, Lobu and model credentials out of the
// compiler and browser processes, including those launched by Playwright.
import { fileURLToPath } from 'node:url'

const keep = new Set([
  'PATH', 'HOME', 'XDG_CACHE_HOME', 'TMPDIR', 'TEMP', 'TMP',
  'USERPROFILE', 'LOCALAPPDATA', 'SYSTEMROOT', 'PLAYWRIGHT_BROWSERS_PATH',
])
for (const key of Object.keys(process.env)) {
  if (!keep.has(key.toUpperCase())) delete process.env[key]
}

const { build } = await import('esbuild')
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('./docker/view-validator/service.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  // In-memory ESM needs an absolute URL for the pinned browser package.
  plugins: [{
    name: 'playwright',
    setup(builder) {
      builder.onResolve({ filter: /^playwright-vanilla$/ }, () => ({
        path: import.meta.resolve('playwright-vanilla'),
        external: true,
      }))
    },
  }],
})
const code = Buffer.from(outputFiles[0].contents).toString('base64')
const { createValidatorServer } = await import('data:text/javascript;base64,' + code)
const server = createValidatorServer()
server.requestTimeout = 25_000
server.headersTimeout = 5_000
server.listen(0, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}`)
})
