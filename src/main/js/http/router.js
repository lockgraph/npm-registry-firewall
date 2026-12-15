import {asArray, normalizePath} from '../util.js'

const compile = item => {
  const [method, path, handler] = asArray(item)
  if (typeof method === 'function') return compile(['*', true, method])
  if (typeof path === 'function') return compile([method, true, path])
  const [pattern, keys] = asArray(path)
  return {method: method === 'ALL' ? '*' : method, match: matcher(pattern, keys), fn: handler, error: handler.length === 5}
}

const prefix = (url, path) => url === path || url.startsWith(path) && url[path.length] === '/'

const fallback = err => {
  if (err) throw err
}

const any = () => ({})
const miss = () => null
const matcher = (pattern, keys) => {
  if (typeof pattern === 'string') return url => prefix(url, pattern) ? {} : null
  if (!(pattern instanceof RegExp)) return pattern ? any : miss
  return url => capture(pattern, keys, url)
}

const capture = (pattern, keys, url) => {
  if (pattern.global || pattern.sticky) pattern.lastIndex = 0
  const match = pattern.exec(url)
  if (!match) return null
  const params = {}
  for (let i = 0; i < keys?.length; i++) {
    if (!keys[i]) continue
    const value = match[i + 1]
    params[keys[i]] = value?.includes('%') ? value.replace(/%2f/ig, '/') : value
  }
  return params
}

const mountPath = (req, base, mount) => {
  if (base === '*') {
    const i = req.url.indexOf('/', 1)
    req.base = i < 0 ? req.url : req.url.slice(0, i)
    req.url = i < 0 ? '/' : req.url.slice(i)
  } else {
    if (!prefix(req.url, mount)) return false
    req.base = (req.base || '') + base
    if (mount) req.url = req.url.slice(mount.length) || '/'
  }
  return true
}

export const createRouter = (routes, base = '/', onMiss) => {
  const table = routes.map(compile)
  const mount = base.endsWith('/') ? base.slice(0, -1) : base

  return (ctx, req, res, next = fallback) => {
    if (!mountPath(req, base, mount)) return onMiss ? onMiss(res) : next()
    const {method} = req
    const url = req.url.includes('//') || req.url.endsWith('/') ? normalizePath(req.url) : req.url
    let i = 0

    // A middleware may advance once and still report a late error (e.g. timeout).
    const dispatch = err => {
      while (i < table.length) {
        const route = table[i++]
        if (route.error !== !!err) continue
        if (route.method !== '*' && route.method !== method) continue
        const params = route.match(url)
        if (!params) continue
        req.routeParams = params
        const {fn} = route
        let called = false
        let failed = false
        const advance = error => {
          if (failed || (!error && called)) return
          if (error) failed = true
          else called = true
          return dispatch(error)
        }
        try {
          const result = err ? fn(ctx, err, req, res, advance) : fn(ctx, req, res, advance)
          return typeof result?.then === 'function' ? result.catch(advance) : result
        } catch (e) {
          return advance(e)
        }
      }
      if (err) return next(err)
    }
    return dispatch()
  }
}
