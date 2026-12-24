import assert from 'node:assert'
import {performance} from 'node:perf_hooks'

export const defaultLanes = 8

// Each synthetic lockfile has a common core and a rotating slice of the catalog.
export const ciProfile = ({jobs, concurrency, dependencies, packages, versions, pkgName, shared, tailVersions}) => {
  const lanes = concurrency / jobs
  assert(Number.isInteger(lanes) && lanes >= 1 && lanes <= dependencies, 'Use 1..dependencies lanes per job')
  assert(shared <= 100, 'Use --shared-percent=0..100')
  const common = Math.floor(dependencies * shared / 100)
  const tail = dependencies - common
  const releases = id => id < common ? versions : Math.min(tailVersions, versions)
  const packageId = (job, i) => {
    // Keep each lockfile identical when changing concurrency.
    const offset = (i + job * defaultLanes) % dependencies
    return offset < common ? offset : common + (job * tail + offset - common) % (packages - common)
  }
  const target = (job, i, id = packageId(job, i)) => {
    const name = pkgName(id)
    if (i % 5 === 0) return '/r/' + name
    const major = 2 + (job + id) % (releases(id) - 1)
    return '/r/' + name + '/-/' + name + '-' + major + '.0.0.tgz'
  }
  const load = async (count, request) => {
    const times = new Float64Array(jobs)
    const sharedTimes = [], tailTimes = []
    const start = performance.now()
    await Promise.all(Array.from({length: jobs}, async (_, job) => {
      let i = 0
      await Promise.all(Array.from({length: lanes}, async () => {
        while (i < count) {
          const index = i++, id = packageId(job, index)
          const elapsed = await request(target(job, index, id))
          const samples = id < common ? sharedTimes : tailTimes
          samples.push(elapsed)
        }
      }))
      times[job] = performance.now() - start
    }))
    const p95 = a => a.length ? +a.sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1].toFixed(2) : null
    // Keep sorting out of the measured interval.
    return () => ({
      jobs, lanes, common, tailVersions: releases(common), metadataRequests: jobs * Math.ceil(count / 5),
      sharedP95ms: p95(sharedTimes), tailP95ms: p95(tailTimes),
      jobP95ms: p95(times), jobMaxMs: +times[jobs - 1].toFixed(2)
    })
  }
  return {releases, target, load}
}
