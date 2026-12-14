import {asArray, tryQueue} from '../../util.js'
import {sendRequest} from '../../http/client.js'
import {shareInFlight} from '../../cache.js'

export const checkTarball = (ctx, {registry, url}) => {
  const registries = asArray(registry)
  if (registries.length === 1) return `${registries[0]}/${url}`
  return tryQueue(url => shareInFlight(ctx, 'HEAD ' + url, async () => {
    await sendRequest(ctx, {url, method: 'HEAD', followRedirects: true})
    return url
  }), ...registries.map(r => [`${r}/${url}`]))
}
