import {isPlainObject, normalizePath} from '../util.js'

export const defaults = {
  keepAliveMsecs: 20_000,
  keepAlive: true,
  maxSockets: 1_000,
  timeout: 20_000
}

const limits = ['maxSockets', 'maxTotalSockets', 'maxFreeSockets', 'maxPending']
const validate = (opts, field = 'agent') => {
  for (const key of limits) {
    const n = opts[key]
    if (n !== undefined && n !== Infinity && !(Number.isSafeInteger(n) && n > 0)) {
      throw TypeError(`${field}.${key} must be a positive integer`)
    }
  }
  return opts
}

const registryPool = (name, entry, protocols) => {
  if (!/^[\w.-]+$/.test(name) || !isPlainObject(entry)) throw TypeError('Invalid agent.registries entry')
  const {url, ...options} = entry
  const field = 'agent.registries.' + name
  if (typeof url !== 'string' || !/^https?:\/\/[^/]/i.test(url) || /[?#\\\s]/.test(url)) {
    throw TypeError(field + '.url must be an HTTP(S) base URL')
  }
  const {host, pathname, protocol, username, password} = new URL(normalizePath(url))
  if (username || password) throw TypeError(field + '.url must not contain credentials')
  for (const key of Object.keys(options)) {
    if (!limits.includes(key)) throw TypeError(field + '.' + key + ' is not a pool limit')
  }
  const secure = protocol === 'https:'
  const base = secure ? protocols.https : protocols.http
  const path = pathname.replace(/\/$/, '')
  return {host, secure, path, opts: validate({...base, ...options}, field)}
}

// Index only configured destinations. Never create a pool from a request or redirect URL.
const registryOptions = (registries, protocols) => {
  if (!isPlainObject(registries)) throw TypeError('agent.registries must be an object')
  const index = new Map()
  for (const [name, entry] of Object.entries(registries)) {
    const {host, secure, path, opts} = registryPool(name, entry, protocols)
    const routes = index.get(host) || []
    if (routes.some(r => r.secure === secure && r.path === path)) {
      throw TypeError('agent.registries.' + name + '.url duplicates another registry')
    }
    routes.push({name, key: 'registry.' + name, secure, path, prefix: path + '/', opts})
    index.set(host, routes)
  }
  for (const routes of index.values()) routes.sort((a, b) => b.path.length - a.path.length)
  return index
}

// Flat options keep their original Node defaults. Protocol overrides inherit shared settings.
export const poolOptions = agent => {
  if (!isPlainObject(agent)) return agent
  const {http, https, registries, ...shared} = agent
  if (http === undefined && https === undefined && registries === undefined) {
    return agent.maxPending === undefined ? agent : validate(agent)
  }
  const pool = (overrides = {}) => {
    if (!isPlainObject(overrides)) throw TypeError('agent.http and agent.https must be options objects')
    return validate({...defaults, ...shared, ...overrides})
  }
  const opts = {http: pool(http), https: pool(https)}
  if (registries !== undefined) opts.registries = registryOptions(registries, opts)
  return opts
}
