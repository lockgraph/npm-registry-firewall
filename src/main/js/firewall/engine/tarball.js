import {asArray, tryQueue} from '../../util.js'
import {readMirrors, sendRequest} from '../../http/client.js'
import {shareInFlight} from '../../cache.js'

export const checkTarball = (ctx, {registry, url, forwarded, download}, res) => {
  const registries = asArray(registry)
  if (registries.length === 1) return `${registries[0]}/${url}`
  const probe = async (ctx, url) => {
    await sendRequest(ctx, {url, method: 'HEAD', forwarded, download, followRedirects: true})
    return url
  }
  const urls = registries.map(r => `${r}/${url}`)
  if (forwarded || download) return readMirrors(ctx, res, urls, probe)
  return tryQueue(url => shareInFlight(ctx, 'HEAD ' + url, () => probe(ctx, url)), ...urls.map(url => [url]))
}
