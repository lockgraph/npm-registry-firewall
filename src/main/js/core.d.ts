export {createApp, createLogger} from './index.js'
import type {assertPolicy as check, TPolicy} from './index.js'
export function assertPolicy(...args: Parameters<typeof check>): Promise<TPolicy | undefined>
