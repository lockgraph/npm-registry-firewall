import {strict as assert} from 'node:assert'
import {setImmediate} from 'node:timers'
import {flatten} from '../main/js/util.js'

export {assert}
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

export const objectContaining = (actual, expected) => {
  const values = flatten(actual)
  for (const [key, value] of Object.entries(flatten(expected))) {
    assert.ok(Object.prototype.hasOwnProperty.call(values, key), key)
    assert.deepEqual(values[key], value, key)
  }
}

export const transport = process.argv.includes('--uws') ? 'uws' : 'node'
export const smokeOnly = process.argv[2] === '--smoke'
const filter = new RegExp(process.argv[2] === '--uws' ? '^(app|http|context|config)$' : smokeOnly ? '.' : process.argv[2] || '.')
const root = new URL('../../', import.meta.url).href
const suites = []

export const testFactory = (group, meta, setup) => {
  const file = meta.url.slice(root.length)
  const tests = []
  const test = (name, fn, ms = 5000, mode) => {
    if (smokeOnly && mode !== 'smoke') return
    if ([group, name, file].some(s => filter.test(s))) tests.push({name, fn, ms, only: mode === 'only'})
  }
  test.smoke = (name, fn, ms) => test(name, fn, ms, 'smoke')
  test.only = (name, fn, ms) => test(name, fn, ms, 'only')
  test.skip = () => {}
  suites.push({group, setup, tests})
  return test
}

const run = async () => {
  const focused = suites.some(s => s.tests.some(t => t.only))
  let passed = 0
  let failed = 0
  for (const {group, setup, tests} of suites) {
    const selected = tests.filter(t => !focused || t.only)
    if (!selected.length) continue
    const context = await setup?.()
    try {
      for (const {name, fn, ms} of selected) {
        let timer
        try {
          const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms)
          })
          await Promise.race([fn(context), timeout])
          passed++
          console.log('ok', group, name)
        } catch (error) {
          failed++
          console.error('FAIL', group, name, error)
        } finally {
          clearTimeout(timer)
        }
      }
    } finally {
      await context?.close?.()
    }
  }
  console.log(`${passed} passed, ${failed} failed`)
  if (failed || !passed) process.exitCode = 1
}

setImmediate(() => run().catch(error => {
  console.error(error)
  process.exitCode = 1
}))
