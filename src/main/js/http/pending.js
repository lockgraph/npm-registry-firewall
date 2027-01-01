import http from 'node:http'
import {httpError, SERVICE_UNAVAILABLE} from './error.js'

// Fetch-backed Bun clients never get a socket from http.Agent.
export const bunFetch = process.versions.bun && !http.ClientRequest.prototype.onSocket

export const count = groups => {
  let total = 0
  for (const key in groups) total += groups[key].length
  return total
}

// Count requests through the end of the body when the runtime owns the sockets.
const bunSlots = (agent, wake) => {
  const active = new Map()
  let total = 0
  return {
    get active() { return total },
    key: params => params.headers.host,
    ready: key => (active.get(key) || 0) < agent.maxSockets && total < agent.maxTotalSockets,
    track(params, request) {
      const key = params.headers.host
      active.set(key, (active.get(key) || 0) + 1)
      total++
      const release = request.release = () => {
        if (!request.release) return
        request.release = undefined
        const n = active.get(key) - 1
        if (n) active.set(key, n)
        else active.delete(key)
        total--
        wake()
      }
      request.promise.then(release, release)
    }
  }
}

const nodeSlots = (agent, wake) => {
  const limited = Number.isFinite(agent.maxTotalSockets)
  let last, retiring = false

  // With keep-alive disabled the request can close before the socket is retired.
  agent.on('free', socket => {
    if (socket.destroyed) socket.once('close', wake)
  })

  return {
    track: (_, request) => request.req.on('close', wake),
    key({host, port = agent.defaultPort}) {
      if (!limited && agent.totalSocketCount < agent.maxSockets) return
      if (last && last.host === host && last.port === port) return last.key
      const key = agent.getName({host, port, ...agent.options})
      last = {host, port, key}
      return key
    },
    ready(key, reclaim = true) {
      if (agent.sockets[key]?.length >= agent.maxSockets) return false
      if (!limited || agent.freeSockets[key]?.some(s => !s.destroyed)) return true
      // Node 14 excludes idle sockets from totalSocketCount.
      if (count(agent.sockets) + count(agent.freeSockets) < agent.maxTotalSockets) return true
      // An idle socket to another origin may be occupying the last slot.
      if (retiring || !reclaim) return false
      for (const name in agent.freeSockets) {
        retiring = true
        agent.freeSockets[name][0].once('close', () => {
          retiring = false
          wake()
        }).destroy()
        break
      }
      return false
    }
  }
}

// Destroying a queued ClientRequest does not release its place in Node's queue.
// Wait before creating it and track only origins with waiters.
export const createPending = agent => {
  const waiting = new Map()
  const limit = agent.options.maxPending ?? Infinity
  let size = 0, scheduled = false

  const drain = () => {
    scheduled = false
    for (const [key, jobs] of waiting) {
      for (const run of jobs) {
        if (!slots.ready(key)) break
        run()
      }
    }
  }
  const wake = () => {
    if (!scheduled && size) {
      scheduled = true
      queueMicrotask(drain)
    }
  }
  const slots = (bunFetch ? bunSlots : nodeSlots)(agent, wake)
  return {
    slots,
    get size() { return size },
    stop() {
      for (const jobs of waiting.values()) for (const run of jobs) run(true)
    },
    defer(params, request, start) {
      const key = slots.key(params)
      if (!key || slots.ready(key, size < limit)) return false
      if (size >= limit) throw httpError(SERVICE_UNAVAILABLE)
      const jobs = waiting.get(key) || new Set()
      const run = stopped => {
        request.dequeue()
        if (stopped) return request.reject(httpError(SERVICE_UNAVAILABLE))
        try { start() } catch (error) { request.reject(error) }
      }
      request.dequeue = () => {
        request.dequeue = undefined
        jobs.delete(run)
        if (!jobs.size) waiting.delete(key)
        size--
      }
      jobs.add(run)
      waiting.set(key, jobs)
      size++
      return true
    }
  }
}
