// Inject a connected node-redis client. Each route gets a bounded, fixed-window ranking.
export const redisPopularity = (client, capacity = 200, windowSeconds = 86400) => {
  if (![capacity, windowSeconds].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new TypeError('Expected positive integer capacity and windowSeconds')
  }
  return {
    record(key, name) {
      return client.multi()
        .zIncrBy(key, 1, name)
        .zRemRangeByRank(key, 0, -capacity - 1)
        .expire(key, windowSeconds, 'NX')
        .exec()
    },
    async top(key, limit) {
      const rows = await client.zRangeWithScores(key, 0, limit - 1, {REV: true})
      return rows.map(({value, score}) => ({name: value, count: score}))
    }
  }
}
