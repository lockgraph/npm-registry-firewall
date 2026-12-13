import {getDirectives, getPolicy} from './common.js'
import {request} from '../../http/index.js'
import {logger} from '../../logger.js'
import {asArray, tryQueue, time} from '../../util.js'
import {shareInFlight, withCache} from '../../cache.js'
import {semver} from '../../semver.js'
import {gunzip} from '../../zip.js'

// Share the text, then parse separately because each route rewrites its own metadata.
const readPackument = async (buffer, name, encoding) => {
  if (!encoding || encoding === 'identity') return JSON.parse(buffer.toString('utf8'))
  const text = await shareInFlight(buffer, async () => {
    const data = await time(gunzip, `unzip packument ${name}`)(buffer)
    return data.toString('utf8')
  })
  return JSON.parse(text)
}

export const loadPackument = ({registry, authorization, packumentPrefix, name}, validate = false) =>
  withCache(packumentPrefix + name, async () => {
    const args = asArray(registry).map(r => [{
      url: `${r}/${name}`,
      authorization,
      gzip: true,
      skipUnzip: true
    }])
    const {buffer, headers} = await tryQueue(request, ...args)
    if (validate) {
      const pkg = await readPackument(buffer, name, headers['content-encoding'])
      if (pkg.name !== name || !pkg.versions || !pkg.time || !pkg['dist-tags']) throw Error('Invalid packument')
    }
    return {buffer, headers}
  })

export const getPackument = async ({boundContext, rules = boundContext.rules, depsLimit}) => {
  const {registry, entrypoint, name} = boundContext
  const {buffer, headers} = await loadPackument(boundContext)
  const packument = await readPackument(buffer, name, headers['content-encoding'])
  const directives = await getDirectives({ packument, rules, boundContext})
  const _packument = patchPackument({ packument, directives, entrypoint, registry })

  logDenied(packument.name, directives)

  if (!Object.keys(_packument.versions).length) {
    return {directives}
  }
  return {deps: getDeps(_packument, depsLimit), directives, headers, packument: _packument}
}

export const patchVersions = ({packument, directives, entrypoint, registry}) => Object.values(packument.versions).reduce((m, v) => {
  if (getPolicy(directives, v.version) === 'deny') {
    return m
  }
  asArray(registry).forEach(r => {
    v.dist.tarball = v.dist.tarball.replace(r, entrypoint)
  })

  m[v.version] = v
  return m
}, {})

export const patchTime = (time, versions) => Object.entries(time).reduce((m, [k, v]) => {
  if (versions[k]) {
    m[k] = v
  }
  return m
}, {
  created: time.created,
  modified: time.modified,
})

const isStable = version => !/^[^+]*-/.test(version)

export const guessDistTags = (distTags, versions, time) => {
  const _versions = Object.keys(versions).sort((a, b) => Date.parse(time[b]) - Date.parse(time[a]))

  return Object.entries(distTags)
    .reduce((m, [tag, v]) => {
      if (_versions.includes(v)) {
        m[tag] = v
      } else if (tag === 'latest') {
        m[tag] = _versions.find(isStable) || _versions[0]
      } else {
        m[tag] = _versions.find(v => v.includes(`-${tag}.`))
      }

      return m
    }, {})
}

export const patchPackument = ({packument, directives, entrypoint, registry}) => {
  const versions = patchVersions({packument, directives, entrypoint, registry})
  const time = patchTime(packument.time, versions)
  const distTags = guessDistTags(packument['dist-tags'], versions, time)
  const latestEntry = versions[distTags.latest]

  return {
    ...packument,
    author: latestEntry?.author,
    license: latestEntry?.license,
    maintainer: latestEntry?.maintainer,
    'dist-tags': distTags,
    time,
    versions
  }
}

export const getDeps = (packument, limit = Infinity) => {
  if (!limit) return []
  const stable = Object.values(packument.versions)
    .filter(p => isStable(p.version))
    .sort((a, b) => semver.compare(b.version, a.version))

  // Prefer the latest two majors, falling back to two releases of one major.
  const [latest, previous] = stable
  if (!latest) return []
  const major = latest.version.slice(0, latest.version.indexOf('.') + 1)
  const other = stable.find(p => !p.version.startsWith(major))
  const names = new Set()
  for (const release of [latest, other || previous]) {
    const deps = release?.dependencies
    if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue
    for (const name in deps) {
      if (!Object.prototype.hasOwnProperty.call(deps, name)) continue
      names.add(name)
      if (names.size >= limit) return [...names]
    }
  }
  return [...names]
}

const logDenied = (name, directives) => {
  const denied = new Map()
  for (const [version, directive] of Object.entries(directives)) {
    if (directive.policy !== 'deny') continue
    const key = directive.pluginName || 'anonymous'
    if (!denied.has(key)) denied.set(key, [])
    denied.get(key).push(version)
  }
  for (const [plugin, versions] of denied) {
    logger.info(`denied ${name} versions: ${versions.join(',')} by ${plugin}`)
  }
}
