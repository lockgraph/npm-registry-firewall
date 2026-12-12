import http from 'node:http'
import https from 'node:https'
import {getConfig} from '../config.js'
import {isPlainObject} from '../util.js'

const pools = new WeakMap()
const defaults = {
  keepAliveMsecs: 20_000,
  keepAlive: true,
  maxSockets: 1_000,
  timeout: 20_000
}

export const getAgent = secure => {
  const config = getConfig() || defaults
  const opts = config.agent || defaults
  if (!isPlainObject(opts)) return opts

  let pool = pools.get(config)
  if (!pool) pools.set(config, pool = {})
  const key = secure ? 'https' : 'http'
  if (!pool[key]) pool[key] = new (secure ? https.Agent : http.Agent)(opts)
  return pool[key]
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
