// The JS compatibility adapter can supply a runner for external callbacks.
export const invoke = (ctx, fn, ...args) => ctx.runExtension ? ctx.runExtension(ctx, fn, ...args) : fn(...args)
