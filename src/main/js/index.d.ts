type LetAsync<T> = T | Promise<T>

type TApp = {
  readonly cache: TCacheImpl
  start: () => Promise<void>
  stop: () => Promise<void>
}

type TLogger = typeof console

type TLogeLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error'

type TAgentConfig = {
  keepAliveMsecs?: number
  keepAlive?: number
  maxSockets?: number
  timeout?: number
}

type TServerConfig = {
  host?: string
  port?: string | number
  base?: string
  entrypoint?: string
  healthcheck?: string | null
  metrics?: string | null
  secure?: {
    key: string,
    cert: string
  }
  requestTimeout?: number
  headersTimeout?: number
  keepAliveTimeout?: number
  extend?: string
}

export type TPolicy = 'allow' | 'deny' | 'warn'

type TRule = {
  policy?: TPolicy
  name?: string | RegExp | Array<string | RegExp>
  org?: string | RegExp | Array<string | RegExp>
  dateRange?: [string, string]
  age?: number | [number] | [number, number]
  version?: string,
  license?: string | RegExp | Array<string | RegExp>
  username?: string | RegExp | Array<string | RegExp>
  filter?: (entry: Record<string, any>) => LetAsync<boolean | undefined | null>
  extend?: string
  plugin?: TPluginConfig
}

type TPluginRef = string | TPlugin
type TPluginSpec = TPluginRef | [TPluginRef, any]
type TPluginConfig = TPluginSpec | TPluginSpec[]

type TCacheConfig = {
  dir?: string
  memoryLimit?: number // bytes of frequently read file entries
  ttl: number
  evictionTimeout?: number
  limit?: number // in bytes
}

type TCacheImpl = {
  add(key: string, value: any, ttl?: number): LetAsync<any>
  has(key: string): LetAsync<boolean>
  get(key: string): LetAsync<any>
  del(key: string): LetAsync<void>
  size?(): number
  byteLength?(): number
  memorySize?(): number
  memoryByteLength?(): number
}

type TFirewallConfigEntry = {
  registry: string | string[]
  entrypoint?: string
  token?: string
  rules?: TRule | TRule[]
  extend?: string
}

type TFirewallConfig = Record<string, TFirewallConfigEntry>

type TConfig = {
  server: TServerConfig
  firewall: TFirewallConfig
  zlib?: string // ref to zlib implementation like `fflate`. Defaults to `node:zlib`
  extend?: string
  agent?: TAgentConfig
  log?: { level?: TLogeLevel }
  cache?: TCacheConfig | TCacheImpl | null
  warmup?: boolean | number
  warmupLimit?: number
}

export type TValidationContext<Options = any> = {
  options: Options,
  rule: TRule,
  entry: Record<string, any>
  boundContext: {
    logger: TLogger
    registry: string
    authorization?: string
    entrypoint: string
    name: string
    org?: string
    version?: string
  }
}

export type TPlugin<Options = any> = {
  (context: TValidationContext<Options>): LetAsync<TPolicy | false | undefined>
  warmup?: (context: {name: string, registry: string | string[], org?: string | null} & Options) => unknown
}

type TAppOpts = {
  logger?: TLogger
  cache?: TCacheImpl
  plugins?: Record<string, TPlugin>
}

export function createApp(config: string | TConfig, opts?: TAppOpts): TApp
export function getCache(options?: TCacheConfig | TCacheImpl): TCacheImpl
export function stopCache(): LetAsync<void>

type TLoggerOptions = {
  extra?: Record<string, any>,
  formatter?: (logCtx: {level: string, msgChunks: string[], extra: Record<string, any>}) => string
}

export function createLogger(options: TLoggerOptions): TLogger

export function getPercentiles(name: string, percentiles: number[]): number[]

export function getMetricsDigest(): Record<string, any>

export function assertPolicy(opts: {
  name: string
  version: string
  rules: TRule | TRule[]
  registry: string
  plugins?: Record<string, TPlugin>
  token?: string
}, policy?: TPolicy): TPolicy
