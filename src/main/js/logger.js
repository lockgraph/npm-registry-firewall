import {invoke} from './extension.js'

export const format = ({level = 'INFO', msgChunks = [], extra}) => JSON.stringify({
  level,
  timestamp: new Date(),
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

export const createLogger = ({extra = {}, formatter = format, level = 'info'} = {}, context = () => ({})) => {
  const sink = {
    [write](ctx, severity, args) {
      if (levels.indexOf(severity) < levels.indexOf(ctx.config?.log?.level || level)) return
      const record = {level: severity.toUpperCase(), msgChunks: args, extra: {...extra, ...ctx.logExtra}}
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
