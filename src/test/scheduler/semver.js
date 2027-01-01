import {assert, testFactory} from '../test-utils.js'
import {
  createSemverCache, isVersion, parsedVersion, policyRange, rangeMatcher, rangeOverlap, semver, versionScan
} from '../../main/js/semver.js'

const test = testFactory('semver boundaries', import.meta)
const cacheOf = size => createSemverCache({versionCacheSize: size, rangeCacheSize: size})

test('rejects oversized versions before hashing a cache key', () => {
  const cache = cacheOf(1)
  const version = '1.2.3+'.padEnd(256, 'a')
  assert.ok(parsedVersion(version, cache))
  cache.versions.get = () => assert.fail('unexpected lookup for an oversized version')
  assert.equal(parsedVersion(version + 'a', cache), null)
})

test('a large scan uses spare capacity without flushing hot versions', () => {
  const cache = cacheOf(2)
  const first = parsedVersion('1.0.0', cache)
  assert.equal(versionScan(cache, 2), cache)
  const scan = versionScan(cache, 3)
  parsedVersion('2.0.0', scan)
  assert.equal(parsedVersion('3.0.0', scan).major, 3)
  assert.equal(parsedVersion('1.0.0', scan), first)
  assert.deepEqual([...cache.versions.keys()], ['1.0.0', '2.0.0'])
  assert.equal(parsedVersion('bad', cache), null)
  assert.equal(cache.versions.size, 2)
  parsedVersion('3.0.0', cache)
  assert.deepEqual([...cache.versions.keys()], ['3.0.0'])
  const disabled = cacheOf(0)
  assert.equal(versionScan(disabled, 1), disabled)
  assert.ok(semver.satisfies('1.2.3', '^1', disabled))
  assert.equal(disabled.versions.size + disabled.ranges.size, 0)
})

test('compiled ranges keep insertion order and leave configured entries outside the quota', () => {
  const cache = cacheOf(2)
  cache.configured.set('^1', policyRange('^1').sets)
  const check = range => assert.ok(semver.satisfies('1.2.3', range, cache))
  check('^1')
  assert.equal(cache.ranges.size, 0)
  check('1.x')
  const first = cache.ranges.get('1.x')
  check('>=1')
  check('1.x')
  assert.equal(cache.ranges.get('1.x'), first)
  check('<2')
  assert.equal(semver.satisfies('1.2.3', 'invalid', cache), false)
  assert.deepEqual([...cache.ranges.keys()], ['>=1', '<2'])
  assert.equal(cache.configured.size, 1)
})

test('range overlap uses both endpoints of unsorted release lists', () => {
  const overlaps = rangeOverlap(['2.0.0', '4.0.0', '1.0.0', '3.0.0'])
  for (const range of ['1.0.0', '4.0.0', '<2', '>3', '>=4', '<=1.0.0', '>5 || ^2', '*']) {
    assert.equal(overlaps(policyRange(range).sets), true, range)
  }
  for (const range of ['0.9.9', '4.0.1', '<1', '>4.0.0', '>=5', '<=0', '>=2 <1', '<1 || >5']) {
    assert.equal(overlaps(policyRange(range).sets), false, range)
  }
})

test('indexed and lazily compiled matchers agree on releases, prereleases and inverted lists', () => {
  for (const invert of [true, false]) {
    for (const ranges of [['1.2.3'], ['1.2.3', '2.0.0', '^3'], ['^1', '2.x'], []]) {
      const match = rangeMatcher([...ranges], invert)
      for (const v of ['v1.2.3+build', '1.2.3', '2.0.0', '1.2.3-rc', '3.1.0', 'bad', '5.0.0']) {
        assert.equal(match(v), ranges.some(range => semver.satisfies(v, range)) !== invert, v)
      }
    }
  }
  const cache = cacheOf(2)
  const match = rangeMatcher(['1.0.0', '2.0.0', '3.x'], false)
  assert.ok(match('2.0.0', cache))
  assert.equal(cache.ranges.size, 0)
  assert.ok(match('3.1.0', cache))
  assert.deepEqual([...cache.ranges.keys()], ['3.x'])
})

test('policy ranges require explicit alternatives and safe expanded bounds', () => {
  for (const range of ['', ' ', '1 || ', ' || 2', '1 - 2 - 3', '^9007199254740991', '*'.padEnd(4097), null]) {
    assert.equal(policyRange(range), null, range)
  }
  assert.equal(policyRange('1   -   2 || *').count, 3)
  assert.equal(policyRange('1\t\t  <  2').count, 2)
  assert.equal(semver.validRange('0.0.0'), '0.0.0')
  assert.equal(semver.validRange('<0.0.0-0 >=1'), '<0.0.0-0')
  assert.equal(semver.validRange('1.2.x-rc'), '>=1.2.0 <1.3.0-0')
  assert.equal(semver.validRange('<0.0.0-0 || 1.0.0'), '1.0.0')
  for (const range of ['^1.x.2', '~1.x.2', '1.x.2 - 2']) assert.ok(semver.satisfies('1.0.0', range), range)
  assert.equal(semver.validRange('1.x.2'), null)
})

test('compares prerelease identifiers correctly on the first lookup in either order', () => {
  // A previous comparison may have already split the identifiers of the right operand.
  for (const [lower, upper] of [['alpha.2', 'alpha.10'], ['rc.1', 'rc.1.0'], ['2.beta', '10.alpha']]) {
    const a = '1.0.0-' + lower, b = '1.0.0-' + upper
    assert.equal(semver.compare(a, b, cacheOf(2)), -1)
    assert.equal(semver.compare(b, a, cacheOf(2)), 1)
  }
})

test('preserves numeric precision and compares prerelease identifiers one at a time', () => {
  const cache = cacheOf(4)
  assert.ok(isVersion('12345.6789.1234', cache))
  assert.equal(cache.versions.size, 0)
  for (const v of ['1.0.0-.rc', '1.0.0-rc.001', '1.0.0+build.', '1.0.0-1.02', '1.0.0\t']) {
    assert.equal(parsedVersion(v, cache), null, v)
    assert.throws(() => semver.compare('1.0.0', v), /Invalid version/)
  }
  assert.ok(isVersion('1.0.0-01a'))
  assert.equal(semver.compare(' 1.2.3 ', '1.2.3'), 0)
  const ids = ['2', '10', '100', '1a', '1a.1', '1a.2', '1a.10', 'a.1', 'a.2', 'a1', 'b']
  for (const [i, a] of ids.entries()) for (const [j, b] of ids.entries()) {
    assert.equal(semver.compare('1.0.0-' + a, '1.0.0-' + b), Math.sign(i - j))
  }
})
