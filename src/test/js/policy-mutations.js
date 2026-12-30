// Node 26: node src/test/js/policy-mutations.js
// Each child sees one in-memory edit. Never rewrite a checkout or reuse a module cache.
import {strict as assert} from 'node:assert'
import {spawnSync} from 'node:child_process'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'

const mutations = [
  ['semver', 'return diff >= 0', 'return diff > 0'],
  ['semver', 'return diff <= 0', 'return diff < 0'],
  ['semver', 'let allowed = !v.pre', 'let allowed = true'],
  ['semver', 'if (numeric && x.length !== y.length)', 'if (false)'],
  ['firewall/plugins/std', "const decisive = opts.cond === 'or'", 'const decisive = false'],
  ['firewall/plugins/std', 'pattern === id', 'pattern !== id'],
  ['firewall/middleware', 'result[item.entry] = item.policy', 'result[item.entry] = items[0].policy'],
  ['firewall/middleware', 'for (const item of items) result', 'for (const item of items.reverse()) result']
]

const index = new URL(import.meta.url).searchParams.get('mutation')
if (index !== null) {
  const [file, before, after] = mutations[index]
  const target = new URL('../../main/js/' + file + '.js', import.meta.url).href
  registerHooks({
    load(url, context, next) {
      const loaded = next(url, context)
      if (url !== target) return loaded
      const source = Buffer.from(loaded.source).toString()
      assert.equal(source.split(before).length, 2, 'Update mutation target: ' + before)
      return {...loaded, source: source.replace(before, after)}
    }
  })
} else {
  const suite = fileURLToPath(new URL('./policy-properties.js', import.meta.url))
  const run = args => {
    const child = spawnSync(process.execPath, [...args, suite], {encoding: 'utf8', timeout: 30000})
    if (child.error) throw child.error
    return child
  }
  const baseline = run([])
  assert.equal(baseline.status, 0, baseline.stderr)
  let detected = 0
  for (const [i, [file, before, after]] of mutations.entries()) {
    const child = run(['--import', import.meta.url + '?mutation=' + i])
    // A loader error, crash or timeout is a broken test run, never a detection.
    const caught = child.status === 1 && child.stderr.includes('AssertionError [ERR_ASSERTION]: policy mismatch in ')
    if (!caught && child.status !== 0) throw Error(child.stderr || child.signal)
    if (caught) detected++
    console.log(caught ? 'caught' : 'survived', file, before, '=>', after)
  }
  console.log(`Detected ${detected}/${mutations.length} mutations`)
  if (detected !== mutations.length) process.exitCode = 1
}
