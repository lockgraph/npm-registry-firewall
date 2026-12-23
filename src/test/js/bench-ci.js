import assert from 'node:assert'
import {performance} from 'node:perf_hooks'

export const defaultLanes = 8

// Each synthetic lockfile has a common core and a rotating slice of the catalog.
export const ciProfile = ({jobs, concurrency, dependencies, packages, versions, pkgName}) => {
  const lanes = concurrency / jobs
  assert(Number.isInteger(lanes) && lanes >= 1 && lanes <= dependencies, 'Use 1..dependencies lanes per job')
  const common = Math.floor(dependencies * 0.6)
  const tail = dependencies - common
  const releases = id => id < common ? versions : Math.min(32, versions)
  const target = (job, i) => {
    // Keep each lockfile identical when changing concurrency.
    const offset = (i + job * defaultLanes) % dependencies
    const id = offset < common ? offset : common + (job * tail + offset - common) % (packages - common)
    const name = pkgName(id)
    if (i % 5 === 0) return '/r/' + name
    const major = 2 + (job + id) % (releases(id) - 1)
    return '/r/' + name + '/-/' + name + '-' + major + '.0.0.tgz'
  }
  const load = async (count, request) => {
    const times = new Float64Array(jobs)
    const start = performance.now()
    await Promise.all(Array.from({length: jobs}, async (_, job) => {
      let i = 0
      await Promise.all(Array.from({length: lanes}, async () => {
        while (i < count) await request(target(job, i++))
      }))
      times[job] = performance.now() - start
    }))
    times.sort()
    return {jobs, lanes, common, metadataRequests: jobs * Math.ceil(count / 5),
      jobP95ms: +times[Math.ceil(jobs * 0.95) - 1].toFixed(2), jobMaxMs: +times[jobs - 1].toFixed(2)}
  }
  return {releases, target, load}
}
