import {TextDecoder} from 'node:util'
import crypto from 'node:crypto'
import path from 'node:path'
import {createRequire} from 'node:module'
import {Buffer} from 'node:buffer'

import {debugEnabled, log} from './logger.js'

export const utf8 = new TextDecoder('utf-8', {fatal: true})
export const require = createRequire(import.meta.url)

export const sha256 = crypto.hash
  ? data => crypto.hash('sha256', data, 'hex')
  : data => crypto.createHash('sha256').update(data).digest('hex')

export const makeDeferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })

  return {resolve, reject, promise}
}

export const genId = () => Math.random().toString(16).slice(2)

export const once = fn => {
  let result
  return function (...args) { return result || (result = fn.apply(this, args)) }
}

export const isArray = Array.isArray

export const asArray = v => isArray(v) ? v : [v]

export const normalizePath = (url) =>
  (url + '/')
    .replace(/\/+/g, '/')
    .replace(':/', '://')
    .slice(0, -1)

export const asStrOrRegexpArray = (v, normalize = s => s.toLowerCase()) => v
  ? asArray(v).flatMap(item => {
    if (item instanceof RegExp) return item
    if (typeof item !== 'string') return []
    return item.split(',').map(s => normalize(s.trim()))
  })
  : null

// https://stackoverflow.com/a/61602592/13894191
export const flatten = (obj, roots = [], sep = '.') => Object
  .entries(obj)
  .reduce((memo, [k, v]) => Object.assign(
    memo,
    isArray(v) || Object.prototype.toString.call(v) === '[object Object]'
      ? flatten(v, [...roots, k], sep)
      : {[[...roots, k].join(sep)]: v}
  ), {})

export const expand = (obj, sep = '.') => Object
  .entries(obj)
  .reduce((m, [k, v]) => {
    let root
    k.split(sep).reduce((_m, r, i, a) => {
      const parent = _m || (/\d+/.test(r) ? [] : {})
      const value = a.length === i + 1
        ? v
        : parent[r] || (/\d+/.test(a[i + 1]) ? [] : {})

      parent[r] = value

      if (!root) {
        root = parent
      }
      return value
    }, m)

    return m || root
  }, null)

export const noThrow = (cb) => (...args) => {
  try {
    return cb(...args)
  } catch (err) {
    return null
  }
}

export const load = (file) => noThrow(require)(path.resolve(file)) || require(file)

export const resolveFile = file => noThrow(require.resolve)(path.resolve(file)) || require.resolve(file)

export const isPlainObject = (item) => item?.constructor === Object

export const mergeDeep = (target, ...sources) => {
  if (!sources.length) return target
  const source = sources.shift()

  if (isPlainObject(target) && isPlainObject(source)) {
    for (const key in source) {
      if (isArray(source[key]) && isArray(target[key])) {
        target[key].push(...source[key])
      } else if (isPlainObject(source[key])) {
        if (!target[key]) Object.assign(target, { [key]: {} })
        mergeDeep(target[key], source[key])
      } else {
        Object.assign(target, { [key]: source[key] })
      }
    }
  }

  return mergeDeep(target, ...sources)
}

export const tryQueue = async (fn, ...args) => {
  if (args.length === 1) return fn(...args[0])
  // Start all lookups together. Only higher-priority registries can delay a success.
  const pending = args.map(async a => {
    try { return {value: await fn(...a)} }
    catch (error) { return {error} }
  })
  for (const attempt of pending) {
    const result = await attempt
    if ('value' in result) return result.value
  }
  throw (await pending[0]).error
}

export const dropNullEntries = object => {
  const result = {}
  for (const key of Object.keys(object)) {
    const value = object[key]
    if (value != null) result[key] = value
  }
  return result
}

const pushValues = (stack, item) => {
  if (item instanceof Map) {
    for (const [key, value] of item) stack.push(key, value)
  } else {
    for (const key of Object.keys(item)) stack.push(item[key])
  }
}

// Account for each retained object once, including cyclic provider values.
export const getByteLength = value => {
  const seen = new Set()
  const stack = [value]
  let bytes = 0
  while (stack.length) {
    const item = stack.pop()
    if (typeof item === 'string') bytes += item.length * 2
    else if (typeof item === 'number') bytes += 8
    else if (typeof item === 'boolean') bytes += 4
    else if (Buffer.isBuffer(item)) bytes += item.length
    else if (item && typeof item === 'object' && !seen.has(item)) {
      seen.add(item)
      pushValues(stack, item)
    }
  }
  return bytes
}

export const time = (ctx, fn, label, buffer, reserve) => {
  if (!debugEnabled(ctx)) return fn(ctx, buffer, reserve)
  const b = Date.now()
  return fn(ctx, buffer, reserve).finally(() => log(ctx, 'debug', `${label} took ${Date.now() - b}ms`))
}

export const setFnName = (fn, name) => Object.defineProperty(fn, 'name', { value: name })

export const jsonBuffer = (v) => Buffer.from(JSON.stringify(v))
