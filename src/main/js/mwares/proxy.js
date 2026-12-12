import {request} from '../http/client.js'
import {asArray, tryQueue} from '../util.js'

export const proxy = (registry) => async (req, res) => {
  const registries = asArray(registry)
  if (registries.length === 1 && (req.method === 'GET' || req.method === 'HEAD')) {
    return request({url: registries[0] + req.url, method: req.method, followRedirects: true, streamTo: res})
  }

  const args = registries.map(r => [{
    url: `${r}${req.url}`,
    method: req.method,
    followRedirects: true,
    skipUnzip: true
  }])

  const { statusCode, headers, buffer } = await tryQueue(request, ...args)

  res.writeHead(statusCode, headers)
  res.end(buffer)
}
