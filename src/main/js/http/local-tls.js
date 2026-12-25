import {Buffer} from 'node:buffer'
import {generateKeyPairSync, randomBytes, sign} from 'node:crypto'
import fs from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'

// DER for a fixed localhost X.509 v3 leaf (RFC 5280). No configuration enters the certificate.
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts)
  const n = body.length
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}
const sequence = (...parts) => der(0x30, ...parts)
const oid = hex => der(0x06, Buffer.from(hex, 'hex'))
const time = ms => {
  const date = new Date(ms).toISOString().slice(0, 19).replace(/[-T:]/g, '') + 'Z'
  return date < '2050' ? der(0x17, Buffer.from(date.slice(2))) : der(0x18, Buffer.from(date))
}

const issue = () => {
  const {publicKey, privateKey} = generateKeyPairSync('ec', {namedCurve: 'prime256v1'})
  const algorithm = sequence(oid('2a8648ce3d040302')) // ECDSA with SHA-256
  const name = sequence(der(0x31, sequence(oid('550403'), der(0x0c, Buffer.from('localhost')))))
  const names = sequence(der(0x82, Buffer.from('localhost')), der(0x87, Buffer.from([127, 0, 0, 1])),
    der(0x87, Buffer.from('00000000000000000000000000000001', 'hex')))
  const san = sequence(oid('551d11'), der(0x04, names))
  const serverAuth = sequence(oid('551d25'), der(0x04, sequence(oid('2b06010505070301'))))
  const serial = randomBytes(16)
  serial[0] = (serial[0] & 0x7f) || 1
  const now = Date.now()
  const validity = sequence(time(now - 60_000), time(now + 365 * 86_400_000))
  const version = der(0xa0, der(0x02, Buffer.from([2])))
  const extensions = der(0xa3, sequence(san, serverAuth))
  const tbs = sequence(version, der(0x02, serial), algorithm, name, validity, name,
    publicKey.export({type: 'spki', format: 'der'}), extensions)
  const signature = sign('sha256', tbs, privateKey)
  const cert = sequence(tbs, algorithm, der(0x03, Buffer.from([0]), signature))
  const lines = cert.toString('base64').match(/.{1,64}/g)
  return {
    key: privateKey.export({type: 'pkcs8', format: 'pem'}),
    cert: ['-----BEGIN CERTIFICATE-----', ...lines, '-----END CERTIFICATE-----', ''].join('\n')
  }
}

// Publish both files together. Concurrent starts keep the first complete pair.
const createPair = (root, dir) => {
  fs.mkdirSync(root, {recursive: true, mode: 0o700})
  const temp = fs.mkdtempSync(join(root, '.tls-'))
  try {
    const {key, cert} = issue()
    fs.writeFileSync(join(temp, 'key.pem'), key, {mode: 0o600})
    fs.writeFileSync(join(temp, 'cert.pem'), cert)
    try {
      fs.renameSync(temp, dir)
    } catch (error) {
      if (!fs.existsSync(dir)) throw error
    }
  } finally {
    fs.rmSync(temp, {recursive: true, force: true})
  }
}

export const localTLS = (host, root) => {
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw Error('server.secure: true requires a loopback host')
  root = root || join(homedir(), '.npm-registry-firewall')
  const dir = join(root, 'tls')
  if (!fs.existsSync(dir)) createPair(root, dir)
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem')
  const folder = fs.lstatSync(dir)
  const file = fs.lstatSync(key)
  if (!folder.isDirectory() || !file.isFile() || !fs.lstatSync(cert).isFile()) throw Error('Invalid local TLS files in ' + dir)
  if (process.platform !== 'win32' && ((folder.mode | file.mode) & 0o077)) throw Error('Unsafe local TLS permissions in ' + dir)
  return {key, cert}
}
