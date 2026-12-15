import {asArray, tryQueue} from '../../util.js'
import {sendRequest} from '../../http/client.js'
import {shareInFlight} from '../../cache.js'

export const checkTarball = (ctx, {registry, url, forwarded, download}) => {
  const registries = asArray(registry)
  if (registries.length === 1) return `${registries[0]}/${url}`
  const probe = async url => {
    await sendRequest(ctx, {url, method: 'HEAD', forwarded, download, followRedirects: true})
    return url
  }
  return tryQueue(url => forwarded || download ? probe(url) : shareInFlight(ctx, 'HEAD ' + url, () => probe(url)),
    ...registries.map(r => [`${r}/${url}`]))
}
