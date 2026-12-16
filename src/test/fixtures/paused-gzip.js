import {EventEmitter} from 'node:events'
import zlib from 'node:zlib'

export const events = new EventEmitter()
export const gunzip = (data, done) => {
  events.emit('read')
  zlib.gunzip(data, done)
}
export const gzip = (data, done) => events.emit('compress', error =>
  error ? done(error) : zlib.gzip(data, done))
