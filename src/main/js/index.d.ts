type LetAsync<T> = T | Promise<T>

type TApp = {
  readonly popularity?: {
    top(base: string, limit?: number): Promise<TPopularityEntry[]>
  }
  readonly cache: TCacheImpl
  readonly caches: Readonly<Partial<Record<TCacheKind, TCacheImpl>>>
  tune(patch: Pick<NonNullable<TConfig['performance']>, 'backgroundConcurrency' | 'auditConcurrency' | 'inflateConcurrency'>): {
    revision: number
    transitioning: boolean
  }
  start: () => Promise<void>
  stop: () => Promise<void>
}

type TLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error'
type TLogger = Record<TLogLevel | 'log', (...args: any[]) => void>

type TPresets = {
  extends?: string | string[]
  preset?: string | string[]
}

type TPoolLimits = {
  maxSockets?: number
  maxTotalSockets?: number
  maxFreeSockets?: number
  maxPending?: number
}

type TPoolOptions = TPoolLimits & {
  keepAliveMsecs?: number
  keepAlive?: boolean | number
  timeout?: number
}

type TAgentConfig = TPoolOptions & {
  http?: TPoolOptions
  https?: TPoolOptions
  registries?: Record<string, TPoolLimits & {url: string}>
}

type TServerConfig = TPresets & {
  transport?: 'node' | 'uws'
  maxConnections?: number
  maxHeaderSize?: number
  maxUrlBytes?: number
  host?: string
  port?: string | number
  base?: string
  entrypoint?: string
  healthcheck?: string | null
  ready?: string | null
  metrics?: string | null
  metricsInterval?: number
  secure?: boolean | {
    key: string,
    cert: string
  }
  requestTimeout?: number
  upstreamIdleTimeout?: number
  headersTimeout?: number
  keepAliveTimeout?: number
}

export type TPolicy = 'allow' | 'deny' | 'warn'

type TRule = {
  policy?: TPolicy
  cond?: 'and' | 'or'
  name?: string | RegExp | Array<string | RegExp>
  org?: string | RegExp | Array<string | RegExp>
  dateRange?: [string | number, string | number]
  age?: number | [number] | [number, number]
  version?: string,
  license?: string | string[]
  username?: string | string[]
  filter?: (entry: Record<string, any>) => LetAsync<boolean | undefined | null>
  plugin?: TPluginConfig
}

type TFields = Pick<TRule, 'name' | 'org' | 'dateRange' | 'age' | 'version' | 'license' | 'username'>
type TConditions = TFields & {[K in keyof TFields as `!${K}`]?: TFields[K]} & Pick<TRule, 'cond'>
type TFilter = NonNullable<TRule['filter']>
type TBody = TConditions & {filter?: never, '!filter'?: never}
  | Partial<Record<keyof TConditions, never>> & ({filter: TFilter, '!filter'?: never} | {'!filter': TFilter, filter?: never})
type TEnvelope = {
  [K in TPolicy]: Record<K, TBody> & Partial<Record<Exclude<TPolicy, K> | keyof TRule, never>>
}[TPolicy]
type TFlatRule = TRule & Partial<Record<TPolicy, never>>
  | TRule & {plugin: TPluginConfig} & Partial<Record<TPolicy, string>>
type TInputRule = TFlatRule | TEnvelope
type TConfigRule = (TFlatRule & TPresets) | TEnvelope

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

type TCacheKind = 'packument' | 'audit'
type TStores<T> = T | Partial<Record<TCacheKind, T | null>>
type TPackages = string[] | Record<string, string[]>

export type TPopularityEntry = {name: string, count: number}
export type TPopularityProvider = {
  record(key: string, name: string): LetAsync<unknown>
  top(key: string, limit: number): LetAsync<readonly TPopularityEntry[]>
}

export type TCacheImpl = {
  add(key: string, value: any, ttl?: number): LetAsync<any>
  has(key: string): LetAsync<boolean>
  get(key: string): LetAsync<any>
  del(key: string): LetAsync<void>
  size?(): number
  byteLength?(): number
  memorySize?(): number
  memoryByteLength?(): number
}

type TFirewallConfigEntry = TPresets & {
  registry: string | string[]
  entrypoint?: string
  token?: string
  forwardHeaders?: string[] | '*'
  proxyTarballs?: boolean
  rules?: TConfigRule | TConfigRule[]
}

type TFirewallConfig = Record<string, TFirewallConfigEntry>

type TConfig = {
  server: TServerConfig
  firewall: TFirewallConfig
  regexp?: 'strict' | 'warn'
  packumentEncoding?: 'gzip' | 'identity'
  zlib?: string // ref to zlib implementation like `fflate`. Defaults to `node:zlib`
  agent?: TAgentConfig
  performance?: {
    versionCacheSize?: number
    rangeCacheSize?: number
    packumentMaxBytes?: number
    packumentMaxDecodedBytes?: number
    packumentBudgetBytes?: number
    auditMaxBytes?: number
    proxyMaxBytes?: number
    gzipLevel?: number
    inflateMaxChunkBytes?: number
    inflateRatio?: number
    inflateConcurrency?: number
    inflateSmallBytes?: number
    inflateSmallSlots?: number
    inflateQueueSize?: number
    inflateQueueBytes?: number
    proxyBufferBytes?: number
    bulkMaxBytes?: number
    bulkMaxEntries?: number
    bulkConcurrency?: number
    auditConcurrency?: number
    auditBatchSize?: number
    auditBatchDelay?: number
    auditQueueSize?: number
    backgroundConcurrency?: number
    warmupConcurrency?: number
    prefetchConcurrency?: number
    prefetchQueueSize?: number
  }
  log?: { level?: TLogLevel }
  cache?: TStores<TCacheConfig | TCacheImpl> | null
  popularity?: {limit?: number, file?: string, provider?: TPopularityProvider}
  warmup?: boolean | number | {
    packages?: TPackages
    popular?: number
    history?: string
    blocking?: boolean
    timeout?: number
  }
  prefetch?: boolean | {depth?: number, limit?: number}
  refresh?: {interval: number, packages?: TPackages}
  warmupLimit?: number
}

export type TValidationContext<Options = any> = {
  options: Options,
  rule: TRule,
  entry: Record<string, any>
  boundContext: {
    logger: TLogger
    traceId?: string
    clientIp?: string
    registry: string | string[]
    authorization?: string
    entrypoint: string
    name: string
    org?: string | null
    version?: string
  }
}

export type TPlugin<Options = any> = {
  (context: TValidationContext<Options>): LetAsync<TPolicy | false | undefined>
  warmup?: (context: {name: string, registry: string | string[], org?: string | null, logger: TLogger, traceId?: string, clientIp?: string} & Options) => unknown
}

type TAppOpts = {
  logger?: TLogger
  popularity?: TPopularityProvider
  cache?: TStores<TCacheImpl>
  plugins?: Record<string, TPlugin>
}

export function createApp(config: string | TConfig, opts?: TAppOpts): TApp
export function getCache(options?: TCacheConfig | TCacheImpl): TCacheImpl
export function stopCache(): LetAsync<void>

type TLoggerOptions = {
  level?: TLogLevel
  extra?: Record<string, any>,
  formatter?: (logCtx: {level: string, msgChunks: unknown[], extra: Record<string, any>}) => string
}

export function createLogger(options?: TLoggerOptions): TLogger

export function getPercentiles(name: string, percentiles?: number[]): (number | undefined)[]

export function getMetricsDigest(): Record<string, any>

export function assertPolicy(opts: {
  name: string
  version: string
  regexp?: TConfig['regexp']
  rules: TInputRule | TInputRule[]
  registry: string
  plugins?: Record<string, TPlugin>
  token?: string
}, policy?: TPolicy): Promise<TPolicy | undefined>
