import http from 'node:http'
import https from 'node:https'
import {isPlainObject} from '../util.js'
import {httpError, SERVICE_UNAVAILABLE} from './error.js'

const pools = new WeakMap()
const defaults = {
  keepAliveMsecs: 20_000,
  keepAlive: true,
  maxSockets: 1_000,
  timeout: 20_000
}

// Flat options keep their original Node defaults. Protocol overrides inherit shared settings.
export const poolOptions = agent => {
  if (!isPlainObject(agent)) return agent
  const {http, https, ...shared} = agent
  const flat = http === undefined && https === undefined
  if (flat && agent.maxPending === undefined) return agent
  const pool = (overrides = {}) => {
    if (!isPlainObject(overrides)) throw TypeError('agent.http and agent.https must be options objects')
    const opts = flat ? agent : {...defaults, ...shared, ...overrides}
    for (const key of ['maxSockets', 'maxTotalSockets', 'maxFreeSockets', 'maxPending']) {
      const n = opts[key]
      if (n !== undefined && n !== Infinity && !(Number.isSafeInteger(n) && n > 0)) {
        throw TypeError(`agent.${key} must be a positive integer`)
      }
    }
    return opts
  }
  return flat ? pool() : {http: pool(http), https: pool(https)}
}

// Read the agent's waiting lists immediately before dispatch. No duplicate queue.
export const checkCapacity = agent => {
  const limit = agent?.options?.maxPending
  if (!limit) return
  let pending = 0
  for (const key in agent.requests) {
    pending += agent.requests[key].length
    if (pending >= limit) throw httpError(SERVICE_UNAVAILABLE)
  }
}

export const agentFor = (ctx, secure) => {
  const config = ctx.config || defaults
  const opts = config.agent || defaults
  if (!isPlainObject(opts)) return opts

  let pool = pools.get(config)
  if (!pool) pools.set(config, pool = {})
  const key = secure ? 'https' : 'http'
  if (!pool[key]) pool[key] = new (secure ? https.Agent : http.Agent)(opts[key] || opts)
  return pool[key]
}

// Aggregate only counts. Agent keys can include registry addresses and TLS options.
const count = groups => Object.values(groups || {}).reduce((sum, list) => sum + list.length, 0)
const limit = n => Number.isFinite(n) ? n : null
const stats = (agent, opts = agent?.options) => ({
  active: count(agent?.sockets), idle: count(agent?.freeSockets), queued: count(agent?.requests),
  maxSockets: limit(agent?.maxSockets ?? opts?.maxSockets),
  maxTotalSockets: limit(agent?.maxTotalSockets ?? opts?.maxTotalSockets),
  maxPending: limit(opts?.maxPending)
})

export const poolStats = config => {
  const opts = config.agent || defaults
  if (!isPlainObject(opts)) return {external: stats(opts)}
  const pool = pools.get(config)
  return {http: stats(pool?.http, opts.http || opts), https: stats(pool?.https, opts.https || opts)}
}

export const closeAgents = config => {
  const pool = pools.get(config)
  if (!pool) return
  pools.delete(config)
  for (const agent of Object.values(pool)) {
    // Let active requests finish, then retire their sockets.
    agent.keepAlive = false
    for (const sockets of Object.values(agent.freeSockets)) {
      for (const socket of sockets) socket.destroy()
    }
  }
}
