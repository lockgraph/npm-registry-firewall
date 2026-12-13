import {createHash} from 'node:crypto'
import {constants, lstatSync, mkdirSync, promises as fs, readdirSync, unlinkSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {logger} from './logger.js'

const hash = (data, prefix = '') => createHash('sha256').update(prefix).update(data).digest('hex')
const filename = /^nrf1-([a-f0-9]{64})-(\d{1,16})-([a-f0-9]{64})(\.tmp)?$/
const maxPendingWrites = 16
const maxInterval = 2 ** 31 - 1
const warn = error => logger.warn('file cache:', error.code || error.message)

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
    if (hash(data, id + entry.expires) !== entry.checksum) throw Error('checksum mismatch')
    return decode(data)
  } finally {
    await file.close()
  }
}

export const createFileCache = ({dir, ttl, evictionTimeout = ttl, limit}) => {
  if (typeof dir !== 'string' || !dir.trim() || !Number.isFinite(ttl) || ttl <= 0 ||
      !Number.isSafeInteger(limit) || limit <= 0 || !Number.isFinite(evictionTimeout) || evictionTimeout <= 0) {
    throw new TypeError('cache.dir requires a directory, positive ttl, evictionTimeout and integer byte limit')
  }
  dir = resolve(dir)
  mkdirSync(dir, {recursive: true, mode: 0o700})
  if (!lstatSync(dir).isDirectory()) throw new Error('cache.dir must be a private directory')

  const index = new Map()
  let bytes = 0
  let closed = false
  let pending = 0
  let sweeping = false
  let tail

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
  const enqueue = task => {
    const operation = (tail || Promise.resolve()).then(task).catch(warn)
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
    bytes -= entry.size
  }

  const discard = (id, entry) => enqueue(() => index.get(id) === entry && remove(id))
  // Yield between files so a large sweep cannot hold up all new writes.
  const timer = setInterval(async () => {
    if (sweeping) return
    sweeping = true
    const now = Date.now()
    for (const [id, entry] of index) {
      if (closed) break
      if (now >= entry.expires) await discard(id, entry)
    }
    sweeping = false
  }, Math.min(evictionTimeout, maxInterval))

  return {
    has(key) {
      return !closed && index.get(hash(key))?.expires > Date.now()
    },
    async get(key) {
      const id = hash(key)
      const entry = index.get(id)
      if (closed || !entry) return null
      if (entry.expires > Date.now()) {
        try {
          const value = await read(id, entry)
          if (closed || index.get(id) !== entry) return null
          if (entry.expires > Date.now()) return value
        } catch (error) {
          warn(error)
          if (error.code && error.code !== 'ENOENT') return null
        }
      }
      if (!closed) await discard(id, entry)
      return null
    },
    async add(key, value, duration = ttl) {
      const expires = Date.now() + Math.ceil(duration)
      if (closed || pending >= maxPendingWrites || !Number.isSafeInteger(expires)) return value
      if ((Buffer.isBuffer(value) ? value.length : value?.buffer?.length) > limit) return value
      pending++
      await enqueue(async () => {
        if (expires <= Date.now()) return
        const id = hash(key)
        const old = index.get(id)
        const data = encode(value)
        const size = data.length
        if (bytes - (old?.size || 0) + size > limit) return
        const checksum = hash(data, id + expires)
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
        if (old?.path === path) bytes -= old.size
        index.set(id, {path, expires, checksum, size})
        bytes += size
      })
      pending--
      return value
    },
    del(key) {
      if (!closed) return enqueue(() => remove(hash(key)))
    },
    size: () => index.size,
    byteLength: () => bytes,
    async close() {
      closed = true
      clearInterval(timer)
      await tail
      index.clear()
      bytes = 0
    }
  }
}
