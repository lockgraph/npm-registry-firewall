import {AsyncLocalStorage} from 'node:async_hooks'

// Compatibility for callers and extensions that rely on ambient context.
export const als = new AsyncLocalStorage()
export const getCtx = () => als.getStore() || {}
export const mixCtx = (mixin) => Object.assign(getCtx(), mixin)
export const runInCtx = (ctx, cb, ...args) => als.run(ctx, cb, ...args)
