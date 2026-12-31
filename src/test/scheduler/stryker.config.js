import {readFileSync} from 'node:fs'

// Keep the selected functions in scope when code above them moves.
const section = (file, start, lastFunction, closingLine) => {
  const lines = readFileSync(file, 'utf8').split('\n')
  const declaration = name => lines.findIndex(line => line.startsWith(`export const ${name} =`))
  const first = declaration(start)
  const last = declaration(lastFunction)
  const end = lines.findIndex((line, i) => i > last && line === closingLine)
  if (first < 0 || last < first || end < 0) throw Error('Check mutation range for ' + file)
  return `${file}:${first + 1}-${end + 1}`
}

const targets = {
  scheduler: {
    files: () => [
      section('src/main/js/cache.js', 'shareInFlight', 'cached', '})'),
      section('src/main/js/firewall/warmup.js', 'createWarmupQueue', 'createWarmupQueue', '}')
    ],
    tests: ['scheduler/cache.js all 100 42', 'scheduler/edges.js', 'js/cache.js']
  },
  semver: {
    files: () => ['src/main/js/semver.js'],
    tests: ['scheduler/semver.js', 'js/semver.js']
  },
  'file-cache': {
    files: () => ['src/main/js/file-cache.js'],
    tests: ['scheduler/file-cache.js', 'js/file-cache.js']
  },
  performance: {
    files: () => ['src/main/js/performance.js'],
    tests: ['scheduler/performance.js']
  }
}
const name = process.env.NRF_MUTATE ?? 'scheduler'
if (!Object.hasOwn(targets, name)) throw Error('Unknown NRF_MUTATE target: ' + name)
const target = targets[name]

export default {
  mutate: target.files(),
  testRunner: 'command',
  commandRunner: {command: target.tests.map(test => 'node src/test/' + test).join(' && ')},
  coverageAnalysis: 'off',
  concurrency: 2,
  timeoutMS: 1500,
  // Resolve fast-check from the scheduler package above each sandbox.
  tempDirName: 'src/test/scheduler/.stryker-tmp',
  symlinkNodeModules: false,
  ignorePatterns: [
    '/*', '!/package.json', '!/src', '/src/*', '!/src/main', '!/src/test',
    '/src/test/*', '!/src/test/scheduler', '!/src/test/test-utils.js',
    '!/src/test/js', '/src/test/js/*', '!/src/test/js/cache.js', '!/src/test/js/semver.js',
    '!/src/test/js/file-cache.js', '!/src/test/fixtures', '/src/test/fixtures/*', '!/src/test/fixtures/registry.js'
  ],
  reporters: ['clear-text']
}
