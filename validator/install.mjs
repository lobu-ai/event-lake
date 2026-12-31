import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const cli = new URL('./cli.js', import.meta.resolve('playwright-vanilla/package.json'))
const result = spawnSync(
  process.execPath,
  [fileURLToPath(cli), 'install', 'chromium', '--only-shell'],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
process.exitCode = result.status ?? 1
