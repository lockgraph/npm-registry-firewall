import {check} from 'k6'
import exec from 'k6/execution'
import http from 'k6/http'

const base = 'http://127.0.0.1:' + Number(__ENV.PORT) + '/npm/'
const rate = Number(__ENV.RATE)
const seconds = Number(__ENV.SECONDS)
const archive = 'eventsource/-/eventsource-1.1.1.tgz'
const bulk = JSON.stringify(['eventsource@1.1.0', 'eventsource@1.1.1', 'eventsource@1.1.0',
  '@antongolub%2Fgit-root@1.5.6', 'eventsource@9.9.9'])

export const options = {
  scenarios: {
    mixed: {
      executor: 'constant-arrival-rate', rate, timeUnit: '1s', duration: seconds + 's',
      preAllocatedVUs: 32, gracefulStop: '5s'
    }
  },
  maxRedirects: 0,
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
    dropped_iterations: ['count==0'],
    http_reqs: ['count>=' + (rate * seconds)],
    ...(__ENV.P99_MS ? {http_req_duration: ['p(99)<' + Number(__ENV.P99_MS)]} : {})
  }
}

const cases = [
  ['metadata', 'eventsource', 200, res => {
    const pkg = res.json()
    return Object.keys(pkg.versions).join() === '1.1.1' && pkg['dist-tags'].latest === '1.1.1'
  }],
  ['single', '_check/eventsource/1.1.0', 200, res => res.json()['eventsource@1.1.0'] === 'deny'],
  ['bulk', '_check/bulk', 200, res => {
    const result = res.json()
    return Object.keys(result).length === 3 && result['eventsource@1.1.0'] === 'deny' &&
      result['eventsource@1.1.1'] === 'allow' && result['@antongolub%2Fgit-root@1.5.6'] === 'warn'
  }, bulk],
  ['blocked archive', 'eventsource/-/eventsource-1.1.0.tgz', 403, res => res.body === 'Access denied'],
  ['archive redirect', archive, 302, res => res.headers.Location === __ENV.REGISTRY + '/' + archive]
]

export default function () {
  const [name, path, status, verify, body] = cases[exec.scenario.iterationInTest % cases.length]
  const params = {tags: {name}, timeout: '3s', responseCallback: http.expectedStatuses(status)}
  if (body) params.headers = {'Content-Type': 'application/json'}
  const res = http.request(body ? 'POST' : 'GET', base + path, body || null, params)
  check(res, {[name]: response => {
    if (response.status !== status) return false
    try { return verify(response) } catch { return false }
  }})
}
