import {readMirrors, sendRequest} from '../http/client.js'
import {downloadEncoding} from '../http/headers.js'
import {asArray, tryQueue} from '../util.js'

export const proxy = (registry) => async (ctx, req, res) => {
  const {forwarded} = ctx
  const {method, url} = req
  const reading = method === 'GET' || method === 'HEAD'
  const download = downloadEncoding(req.headers)
  const registries = asArray(registry)
  if (registries.length === 1 && reading) {
    return sendRequest(ctx, {url: registries[0] + url, method, forwarded, download, followRedirects: true, streamTo: res})
  }

  const read = (ctx, r) => sendRequest(ctx, {
    url: r + url, method, forwarded, download, followRedirects: true
  })

  const {statusCode, headers, buffer} = reading
    ? await readMirrors(ctx, res, registries, read)
    : await tryQueue(read, ...registries.map(r => [ctx, r]))

  if (res.destroyed || res.writableEnded) return
  res.writeHead(statusCode, headers)
  res.end(buffer)
}
