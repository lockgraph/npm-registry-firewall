import {assert, testFactory} from '../test-utils.js'
import {isVersion, semver} from '../../main/js/semver.js'

// Load the reference implementation only when this suite runs.
const test = testFactory('semver', import.meta, async () => (await import('semver')).default)
const versions = ['0.0.0', '0.0.1', '0.0.2', '0.1.0', '0.2.0', '1.0.0', '1.2.0', '1.2.3', '1.2.4', '1.3.0', '2.0.0']
  .flatMap(v => [v + '-0', v + '-alpha.2', v + '-alpha.10', v + '-beta', v, 'v' + v + '+build.1'])

test('keeps strict numeric validation on both sides of the short release path', () => {
  for (const value of ['0.0.0', '12345.6789.1234', '12345.6789.12345', '9007199254740991.0.0',
    '99999999999.0.0', '0.99999999999.0', '0.0.99999999999']) {
    assert.ok(isVersion(value))
    assert.equal(semver.compare(value, 'v' + value), 0)
  }
  for (const value of ['01.2.3', '1.00.3', '1.2.03', '1.2.3\n', ' 1.2.3', '1.2.9007199254740992', ['1.2.3']]) {
    assert.equal(isVersion(value), false)
  }
})

test('orders releases, prereleases and build metadata like npm', reference => {
  for (const a of versions) for (const b of versions) {
    assert.equal(semver.compare(a, b), reference.compare(a, b), a + ' vs ' + b)
  }
  assert.throws(() => semver.compare('1.0', '1.0.0'), TypeError)
})

test('matches npm ranges at version boundaries', reference => {
  const ranges = ['', '>= v1.2.3', '~> 1.2', '^ 0.1.0', '>1.0.0 <1.2.3', '1.2.x || >=2',
    '>=1.2.3-alpha.2 <2', '1.2.3-beta || <1.0.0', '1.2.3+build', '>=0.0.0', '* || 1.2.3-beta']
  const bounds = ['*', '0', '0.0.x', '0.0.1', '0.1', '0.1.0', '1.X', '1.2', '1.2.3-alpha.2', '1.2.3', '2']
  for (const bound of bounds) {
    for (const op of ['', '=', '>', '>=', '<', '<=', '~', '^']) ranges.push(op + bound)
    for (const upper of bounds) ranges.push(bound + ' - ' + upper)
  }
  for (const range of ranges) {
    assert.equal(semver.validRange(range), reference.validRange(range), range)
    for (const v of versions) {
      assert.equal(semver.satisfies(v, range), reference.satisfies(v, range), v + ' in ' + range)
    }
  }
})

test('rejects invalid versions and ranges', () => {
  for (const invalid of ['01.0.0', '1.0.0-01', '1.2.3-', '1.2.3+a..b', '1.x.2', 'latest',
    '1.2.3 || bad', '9007199254740992.0.0', '>=', '1.2.3.4', null, 1]) {
    assert.equal(semver.validRange(invalid), null, String(invalid))
    assert.equal(semver.satisfies('1.2.3', invalid), false)
    assert.equal(semver.satisfies(invalid, '*'), false)
  }
})

test('rejects control characters, non-strings and unrelated syntax without coercion', () => {
  const object = {toString() { throw Error('unexpected coercion') }}
  for (const input of [object, ['1.2.3'], '1.2.3\n', '\r1.2.3', '1.2.3\0', '1.2.3\u2028',
    '1.2.3\u00a0', '1.2.3; extra', '1.2.3$(text)', '1.2.3.*', '__proto__', 'constructor']) {
    assert.equal(semver.validRange(input), null)
    assert.equal(semver.satisfies('1.2.3', input), false)
    assert.equal(semver.satisfies(input, '*'), false)
    assert.throws(() => semver.compare(input, '1.2.3'), TypeError)
  }
  assert.equal(semver.validRange('>=1\n<2'), null)
  assert.equal(semver.satisfies('1.2.3', '>= 1\t< 2'), true)
})

test('bounds input before expanding ranges', () => {
  const version = '1.2.3+'.padEnd(256, 'a')
  assert.equal(semver.satisfies(version, '1.2.3'), true)
  assert.equal(semver.satisfies(version + 'a', '*'), false)
  for (const op of ['', '=', '^', '>=', '<=', '~>']) {
    assert.equal(semver.satisfies('1.2.3', op + version), true)
    assert.equal(semver.validRange(op + version + 'a'), null)
  }
  assert.equal(semver.validRange('*'.padEnd(4096)), '*')
  assert.equal(semver.validRange('*'.padEnd(4097)), null)
  assert.equal(semver.satisfies('1.2.3', '1 || '.repeat(10000) + '2'), false)
})

test('bounds total terms across alternatives before wildcard expansion', () => {
  for (const sep of [' ', ' || ']) {
    const limit = Array(64).fill('1.x').join(sep)
    assert.equal(semver.satisfies('1.2.3', limit), true)
    assert.equal(semver.validRange(limit + sep + '*'), null)
  }
  const mixed = Array(32).fill('>=1 <2').join(' || ')
  assert.equal(semver.satisfies('1.2.3', mixed), true)
  assert.equal(semver.satisfies('1.2.3', mixed + ' || 2'), false)
  assert.equal(semver.validRange('||'.repeat(2048)), null)
  assert.equal(semver.validRange('* '.repeat(2048)), null)
})

test('handles long prerelease and build identifiers at the version limit', () => {
  for (const separator of ['-', '+']) {
    const prefix = '1.2.3' + separator + 'a.'.repeat(124)
    assert.equal(semver.satisfies(prefix + 'aa', prefix + 'aa'), true)
    for (const tail of ['', '.a', 'a.', 'a!']) {
      assert.equal(semver.validRange(prefix + tail), null)
    }
  }
})

test('compares numeric prerelease identifiers beyond safe integer precision', () => {
  const lower = '1.0.0-rc.9007199254740992'
  const upper = '1.0.0-rc.9007199254740993'
  assert.equal(semver.compare(lower, upper), -1)
  assert.equal(semver.satisfies(upper, '>' + lower), true)
  assert.equal(semver.satisfies(lower, '>=' + upper), false)
})
