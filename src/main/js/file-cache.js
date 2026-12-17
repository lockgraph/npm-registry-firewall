import {createHash} from 'node:crypto'
import {constants, lstatSync, mkdirSync, promises as fs, readdirSync, unlinkSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {log} from './logger.js'
import {sha256} from './util.js'

const checksumOf = (data, prefix) => createHash('sha256').update(prefix).update(data).digest('hex')
const filename = /^nrf1-([a-f0-9]{64})-(\d{1,16})-([a-f0-9]{64})(\.tmp)?$/
const maxPendingWrites = 16
const positive = ms => Number.isFinite(ms) && ms > 0
const maxInterval = 2 ** 31 - 1
const warn = (ctx, error) => log(ctx, 'warn', 'file cache:', error.code || error.message)

// JSON never contains a literal newline. Keep compressed metadata binary after the header.
const encode = value => {
  if (Buffer.isBuffer(value)) return Buffer.concat([Buffer.from('\n'), value])
  if (!Buffer.isBuffer(value?.buffer)) return Buffer.from(JSON.stringify(value))
  return Buffer.concat([Buffer.from(JSON.stringify(value.headers || {}) + '\n'), value.buffer])
}

const decode = data => {
  const end = data.indexOf(10)
  if (end < 0) return JSON.parse(data.toString())
  const buffer = data.subarray(end + 1)
  return end ? {headers: JSON.parse(data.toString('utf8', 0, end)), buffer} : buffer
}

const read = async (id, entry) => {
  const file = await fs.open(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size !== entry.size) throw Error('size mismatch')
    const data = await file.readFile()
    if (checksumOf(data, id + entry.expires) !== entry.checksum) throw Error('checksum mismatch')
    return decode(data)
  } finally {
    await file.close()
  }
}

const validate = (dir, ttl, evictionTimeout, limit, memoryLimit) => {
  if (!Number.isSafeInteger(memoryLimit) || memoryLimit < 0) {
    throw new TypeError('cache.memoryLimit must be a non-negative integer byte count')
  }
  const validDir = typeof dir === 'string' && dir.trim()
  const validLimit = Number.isSafeInteger(limit) && limit > 0
  if (!validDir || !validLimit || !positive(ttl) || !positive(evictionTimeout)) {
    throw new TypeError('cache.dir requires a directory, positive ttl, evictionTimeout and integer byte limit')
  }
}

export const createFileCache = ({dir, ttl, evictionTimeout = ttl, limit, memoryLimit = 0}, app = {}) => {
  validate(dir, ttl, evictionTimeout, limit, memoryLimit)
  dir = resolve(dir)
  mkdirSync(dir, {recursive: true, mode: 0o700})
  if (!lstatSync(dir).isDirectory()) throw new Error('cache.dir must be a private directory')

  const index = new Map()
  const hot = memoryLimit ? new Map() : null
  let memoryBytes = 0
  let bytes = 0
  let closed = false
  let pending = 0
  let sweeping = false
  let tail

  const forget = entry => {
    if (hot?.delete(entry)) memoryBytes -= entry.size
  }

  // Keep values after two disk reads. Map insertion order tracks recency.
  const remember = (entry, value) => {
    if (!hot || entry.size > memoryLimit || hot.has(entry)) return
    if (!entry.seen) {
      entry.seen = true
      return
    }
    entry.seen = false
    while (memoryBytes + entry.size > memoryLimit) forget(hot.keys().next().value)
    hot.set(entry, value)
    memoryBytes += entry.size
  }

  // Only scan our own regular files at startup. No values are loaded into memory.
  for (const file of readdirSync(dir, {withFileTypes: true})) {
    const match = file.isFile() && filename.exec(file.name)
    if (!match) continue
    const [, id, expires, checksum, temp] = match
    const path = join(dir, file.name)
    const size = lstatSync(path).size
    if (temp || +expires <= Date.now() || bytes + size > limit || index.has(id)) {
      unlinkSync(path)
      continue
    }
    index.set(id, {path, expires: +expires, checksum, size})
    bytes += size
  }

  // Serialize mutations so replacement, expiry and quota accounting agree.
  const enqueue = (ctx, task) => {
    const operation = (tail || Promise.resolve()).then(task).catch(error => warn(ctx, error))
    tail = operation
    return operation.finally(() => {
      if (tail === operation) tail = undefined
    })
  }
  const remove = async id => {
    const entry = index.get(id)
    if (!entry) return
    await fs.unlink(entry.path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    index.delete(id)
    forget(entry)
    bytes -= entry.size
  }

  const discard = (ctx, id, entry) => enqueue(ctx, () => index.get(id) === entry && remove(id))
  // Yield between files so a large sweep cannot hold up all new writes.
  const timer = setInterval(async () => {
    if (sweeping) return
    sweeping = true
    const now = Date.now()
    for (const [id, entry] of index) {
      if (closed) break
      if (now >= entry.expires) await discard(app, id, entry)
    }
    sweeping = false
  }, Math.min(evictionTimeout, maxInterval))

  const cache = {
    get: key => cache.read(app, key),
    add: (key, value, ttl) => cache.write(app, key, value, ttl),
    has(key) {
      return !closed && index.get(sha256(key))?.expires > Date.now()
    },
    async read(ctx, key) {
      const id = sha256(key)
      const entry = index.get(id)
      if (closed || !entry) return null
      if (entry.expires <= Date.now()) {
        await discard(ctx, id, entry)
        return null
      }
      const cached = hot?.get(entry)
      if (cached !== undefined) {
        hot.delete(entry)
        hot.set(entry, cached)
        return cached
      }
      try {
        const value = await read(id, entry)
        if (closed || index.get(id) !== entry) return null
        if (entry.expires > Date.now()) {
          remember(entry, value)
          return value
        }
        await discard(ctx, id, entry)
      } catch (error) {
        warn(ctx, error)
        if (!closed && (!error.code || error.code === 'ENOENT')) await discard(ctx, id, entry)
      }
      return null
    },
    async write(ctx, key, value, duration = ttl) {
      const expires = Date.now() + Math.ceil(duration)
      if (closed || pending >= maxPendingWrites || !Number.isSafeInteger(expires)) return value
      if ((Buffer.isBuffer(value) ? value.length : value?.buffer?.length) > limit) return value
      pending++
      await enqueue(ctx, async () => {
        if (expires <= Date.now()) return
        const id = sha256(key)
        const old = index.get(id)
        const data = encode(value)
        const size = data.length
        if (bytes - (old?.size || 0) + size > limit) return
        const checksum = checksumOf(data, id + expires)
        const path = join(dir, `nrf1-${id}-${expires}-${checksum}`)
        const tmp = path + '.tmp'
        try {
          await fs.writeFile(tmp, data, {flag: 'wx', mode: 0o600})
          if (old && old.path !== path) await remove(id)
          await fs.rename(tmp, path)
        } catch (error) {
          if (error.code !== 'EEXIST') await fs.unlink(tmp).catch(() => {})
          throw error
        }
        if (old?.path === path) {
          forget(old)
          bytes -= old.size
        }
        index.set(id, {path, expires, checksum, size})
        bytes += size
      })
      pending--
      return value
    },
    del(key) {
      if (!closed) return enqueue(app, () => remove(sha256(key)))
    },
    size: () => index.size,
    byteLength: () => bytes,
    ...(hot && {memorySize: () => hot.size, memoryByteLength: () => memoryBytes}),
    async close() {
      closed = true
      clearInterval(timer)
      await tail
      index.clear()
      hot?.clear()
      memoryBytes = 0
      bytes = 0
    }
  }
  return cache
}
