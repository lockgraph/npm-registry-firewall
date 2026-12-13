import {getMetricsDigest} from '../metric.js'

export const metrics = (ctx, req, res) => {
  res.json(getMetricsDigest(ctx))
}
