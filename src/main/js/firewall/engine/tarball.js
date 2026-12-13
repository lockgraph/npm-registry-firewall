import {asArray, tryQueue} from '../../util.js'
import {request} from '../../http/index.js'

export const checkTarball = async ({registry, url}) => {
  const registries = asArray(registry)
  if (registries.length === 1) return `${registries[0]}/${url}`
  return tryQueue(async url => {
    await request({url, method: 'HEAD', followRedirects: true})
    return url
  }, ...registries.map(r => [`${r}/${url}`]))
}
