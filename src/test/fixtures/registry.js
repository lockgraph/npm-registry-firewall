import http from 'node:http'
import {Buffer} from 'node:buffer'
import {once} from 'node:events'
import {gzipSync, gunzipSync} from 'node:zlib'

const packages = {
  d: ['0.1.0'],
  plain: ['1.0.0'],
  licensed: ['1.0.0', '2.0.0'],
  ranges: ['1.0.0'],
  releases: ['1.0.0-RC.1', '1.0.0-rc.1', '1.0.0+build-name', '2.0.0-beta-1.0.0'],
  oversized: ['1.0.0'],
  eventsource: ['1.1.0', '1.1.1'],
  '@antongolub/git-root': ['1.5.6']
}

const defaultAdvisories = {
  minimist: [{severity: 'critical', vulnerable_versions: '<0.2.4'}],
  'clean-css': [{severity: 'low', vulnerable_versions: '<4.2.0'}],
  eventsource: [{severity: 'critical', vulnerable_versions: '<1.1.1'}]
}

export const createRegistry = async ({advisories = defaultAdvisories, graph = {}} = {}) => {
  const server = http.createServer(async (req, res) => {
    res.setHeader('connection', 'close')
    if (req.url === '/-/npm/v1/security/advisories/bulk' && req.method === 'POST') {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const names = Object.keys(JSON.parse(gunzipSync(Buffer.concat(chunks))))
      const entries = typeof advisories === 'function' ? await advisories(names) : advisories
      if (entries === null) return res.end('invalid json')
      return res.end(JSON.stringify(Object.fromEntries(names.map(name => [name, entries[name]]))))
    }

    if (req.method === 'HEAD' && req.url.startsWith('/d/-/')) return res.end()
    const name = req.url.slice(1)
    const root = /^root[12]$/.test(name)
    const versions = root || /^root[12]-[abc]$/.test(name) || Array.isArray(graph[name]) ? ['1.0.0'] : packages[name]
    if (!versions) return res.writeHead(404).end()
    const packument = {
      name,
      description: name === 'd' ? 'Property descriptor factory' : name,
      'dist-tags': {latest: versions[versions.length - 1]},
      time: {},
      versions: {}
    }
    if (req.headers.authorization === 'Bearer private-token') packument.description = 'Private'
    for (const version of versions) {
      const tarball = `${registry}/${name}/-/${name.split('/').pop()}-${version}.tgz`
      packument.time[version] = '2023-01-01'
      packument.versions[version] = {name, version, dist: {tarball}}
      if (name === 'licensed' && version === '1.0.0') packument.versions[version].license = 'MIT'
    }
    if (Array.isArray(graph[name])) {
      packument.versions['1.0.0'].dependencies = Object.fromEntries(graph[name].map(dep => [dep, '*']))
    } else if (name === 'ranges') {
      packument.versions['1.0.0'].dependencies = {d: '1 || '.repeat(10000) + '2'}
    } else if (root) {
      packument.versions['1.0.0'].dependencies = Object.fromEntries(['a', 'b', 'c'].map(s => [name + '-' + s, '*']))
    } else if (name.startsWith('root')) {
      packument.versions['1.0.0'].dependencies = {grandchild: '*'}
    } else if (name === 'oversized') {
      res.setHeader('x-padding', 'x'.repeat(4096))
      packument.versions['1.0.0'].dependencies = {child: '*'}
    }
    if (name === 'plain') return res.end(JSON.stringify(packument))
    res.setHeader('content-encoding', 'gzip')
    res.end(gzipSync(JSON.stringify(packument)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = `http://127.0.0.1:${server.address().port}`
  return {registry, close: () => new Promise(resolve => server.close(resolve))}
}
