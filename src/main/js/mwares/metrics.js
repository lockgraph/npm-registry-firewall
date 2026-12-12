import {getMetricsDigest} from '../metric.js'

export const metrics = (req, res) => {
  res.json(getMetricsDigest())
}
