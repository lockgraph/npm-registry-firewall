import {jsonBuffer} from '../util.js'
import {performance} from 'node:perf_hooks'
import {clearInterval, setInterval} from 'node:timers'
import {getMetricsDigest} from '../metric.js'
import {poolStats} from '../http/agent.js'
import {log} from '../logger.js'

export const metrics = (ctx, req, res) => {
  res.json(getMetricsDigest(ctx))
}

// Keep one serialized snapshot per app. Readers never trigger collection or logging.
export const createSnapshot = (app, queue, startup, tuning) => {
  const {metrics: path, metricsInterval: intervalMs} = app.config.server
  if (!path) return
  const telemetry = app.telemetry = {samples: new Map(), responses: 0, errors: 0, hits: 0, misses: 0, viewHits: 0, joins: 0}
  telemetry.upstream = {invalid: 0, oversized: 0, idle: 0}
  telemetry.timeouts = 0
  let timer, body, headers, previous
  const collect = () => {
    try {
      const now = performance.now()
      const timerDelayMs = previous === undefined ? 0 : Math.max(0, now - previous - intervalMs)
      previous = now
      const {samples, responses, errors, hits, misses, viewHits} = telemetry
      const data = {
        timestamp: Date.now(), intervalMs, timerDelayMs, ready: startup?.ready ?? true, tuning,
        responses, errors, timeouts: telemetry.timeouts, upstream: telemetry.upstream,
        cache: {hits, misses, viewHits, joins: telemetry.joins, inFlight: app.cacheScope.hits.size},
        packumentBudget: app.cacheScope.budget,
        metrics: getMetricsDigest(app, samples),
        pools: poolStats(app.config),
        queues: {...queue.stats(), audit: app.auditQueue.stats(), inflate: app.inflater?.stats() ?? null}
      }
      body = jsonBuffer(data)
      headers = {'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store'}
    } catch (error) {
      if (!app.logger || app.logger.warn) log(app, 'warn', 'Cannot collect metrics', error?.message)
    }
  }
  const send = (ctx, req, res) => body ? res.writeHead(200, headers).end(body) : res.writeHead(503).end()
  return {
    route: ['GET', path.replace(/\/$/, '') + '/snapshot', send],
    start() {
      if (timer) return
      collect()
      timer = setInterval(collect, intervalMs)
      timer.unref()
    },
    stop() {
      clearInterval(timer)
      body = undefined
      telemetry.samples.clear()
    }
  }
}
