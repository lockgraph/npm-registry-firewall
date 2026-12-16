import http from 'node:http'
import https from 'node:https'
import {isPlainObject} from '../util.js'
import {defaults} from './pool-options.js'
import {httpError, SERVICE_UNAVAILABLE} from './error.js'

const pools = new WeakMap()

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

const matchRegistry = (routes, secure, pathname) => {
  for (const route of routes) {
    if (route.secure === secure && (pathname === route.path || pathname.startsWith(route.prefix))) return route
  }
}

export const agentFor = (ctx, secure, host, pathname) => {
  const config = ctx.config || defaults
  const opts = config.agent || defaults
  if (!isPlainObject(opts)) return opts

  let pool = pools.get(config)
  if (!pool) pools.set(config, pool = {})
  const routes = opts.registries?.get(host)
  const route = routes && matchRegistry(routes, secure, pathname)
  const key = route ? route.key : secure ? 'https' : 'http'
  if (!pool[key]) pool[key] = new (secure ? https.Agent : http.Agent)(route ? route.opts : opts[key] || opts)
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
  const result = {http: stats(pool?.http, opts.http || opts), https: stats(pool?.https, opts.https || opts)}
  if (opts.registries) {
    result.registries = Object.create(null)
    for (const routes of opts.registries.values()) {
      for (const r of routes) result.registries[r.name] = stats(pool?.[r.key], r.opts)
    }
  }
  return result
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
