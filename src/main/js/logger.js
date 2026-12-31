import {invoke} from './extension.js'

// Only the ISO string is shared. Recompute it on any clock change, including rollback.
let lastMs, lastTime
const timestamp = () => {
  const ms = Date.now()
  if (ms !== lastMs) {
    lastTime = new Date(ms).toISOString()
    lastMs = ms
  }
  return lastTime
}

export const format = ({level = 'INFO', msgChunks = [], extra}) => JSON.stringify({
  level,
  timestamp: timestamp(),
  ...extra,
  message: msgChunks.map(c => typeof c === 'object' ? JSON.stringify(c) : `${c}`).join(' '),
})

export const levels = ['trace', 'debug', 'info', 'warn', 'error']
const write = Symbol('write')

export const debugEnabled = ctx => !!ctx.logger || levels.indexOf(ctx.config?.log?.level || 'info') <= levels.indexOf('debug')

export const infoEnabled = ctx => {
  const level = ctx.config?.log?.level
  return !!ctx.logger || (level !== 'warn' && level !== 'error')
}

export const createLogger = ({extra, formatter = format, level = 'info'} = {}, context = () => ({})) => {
  const copy = extra || formatter !== format
  const sink = {
    [write](ctx, severity, args) {
      if (levels.indexOf(severity) < levels.indexOf(ctx.config?.log?.level || level)) return
      const fields = copy ? {...extra, ...ctx.logExtra} : ctx.logExtra
      const record = {level: severity.toUpperCase(), msgChunks: args, extra: fields}
      console[severity](formatter === format ? format(record) : invoke(ctx, formatter, record))
    }
  }
  for (const severity of levels) sink[severity] = (...args) => sink[write](context(), severity, args)
  sink.log = sink.info
  return sink
}

const fallback = createLogger()

export const log = (ctx, level, ...args) => {
  const sink = ctx.logger || fallback
  if (sink[write]) return sink[write](ctx, level, args)
  return invoke(ctx, () => sink[level](...args))
}

export const bindLogger = ctx => {
  const logger = {}
  for (const level of levels) logger[level] = (...args) => log(ctx, level, ...args)
  logger.log = logger.info
  return logger
}
