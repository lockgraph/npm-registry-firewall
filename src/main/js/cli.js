#!/usr/bin/env node

import {createApp} from './core.js'

const cfg = process.argv.slice(2)[0]
const app = createApp(cfg)

if (app.popularity) {
  const stop = () => app.stop().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}

await app.start()
