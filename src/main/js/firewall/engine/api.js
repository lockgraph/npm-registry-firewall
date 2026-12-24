import {getBoundContext, getPolicy, getPipeline, getDirective} from './common.js'
import {getPackument, guessDistTags} from './packument.js'
import {checkTarball} from './tarball.js'

export {
  getDirective,
  guessDistTags,
  getPackument,
  checkTarball,
  getPolicy,
  getPipeline,
}

export const assertPolicy = (opts, policy) => checkPolicy({}, opts, policy)

export const checkPolicy = async (ctx, {org, name, version, rules, plugins, registry, token, regexp}, _policy) => {
  let boundContext = getBoundContext(ctx, {org, name, version, rules, plugins, registry, token, regexp})
  if (boundContext.then) boundContext = await boundContext
  let result = getPackument(ctx, {boundContext, depsLimit: 0, check: true})
  if (result.then) result = await result
  const policy = result.decisions.get(version)?.policy

  if (_policy && _policy !== policy) {
    throw new Error(`assert policy: ${policy} !== ${_policy}`)
  }
  return policy
}
