import assert from 'node:assert'
import {performance} from 'node:perf_hooks'

export const defaultLanes = 8

// Each synthetic lockfile has a common core and a rotating slice of the catalog.
export const ciProfile = ({jobs, concurrency, dependencies, packages, versions, pkgName, shared, tailVersions, interleave}) => {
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
    const sharedTimes = [], tailTimes = [], initial = [], remaining = []
    let overlapRequests = 0
    const start = performance.now()
    await Promise.all(Array.from({length: jobs}, async (_, position) => {
      // Alternate the two halves without changing any job's requests.
      const job = interleave ? Math.floor(position / 2) + position % 2 * Math.ceil(jobs / 2) : position
      let i = 0
      await Promise.all(Array.from({length: lanes}, async () => {
        while (i < count) {
          const index = i++, id = packageId(job, index)
          if (initial.length < concurrency && index >= lanes) overlapRequests++
          const elapsed = await request(target(job, index, id))
          const samples = id < common ? sharedTimes : tailTimes
          samples.push(elapsed)
          const phase = index < lanes ? initial : remaining
          phase.push(elapsed)
        }
      }))
      times[job] = performance.now() - start
    }))
    const percentile = (a, p) => a.length ? +a[Math.ceil(a.length * p) - 1].toFixed(2) : null
    // Keep sorting out of the measured interval.
    return () => {
      for (const samples of [times, sharedTimes, tailTimes, initial, remaining]) samples.sort((a, b) => a - b)
      return {
        jobs, lanes, common, overlapRequests, tailVersions: releases(common), metadataRequests: jobs * Math.ceil(count / 5),
        sharedP95ms: percentile(sharedTimes, .95), tailP95ms: percentile(tailTimes, .95),
        sharedP99ms: percentile(sharedTimes, .99), tailP99ms: percentile(tailTimes, .99),
        initialP99ms: percentile(initial, .99), remainingP99ms: percentile(remaining, .99),
        jobP95ms: percentile(times, .95), jobMaxMs: +times[jobs - 1].toFixed(2)
      }
    }
  }
  return {releases, target, load}
}
