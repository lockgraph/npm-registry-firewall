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

export const assertPolicy = async ({org, name, version, rules, plugins, registry, token}, _policy) => {
  const boundContext = await getBoundContext({org, name, version, rules, plugins, registry, token})
  const {directives} = await getPackument({boundContext, depsLimit: 0})
  const policy = getPolicy(directives, version)

  if (_policy && _policy !== policy) {
    throw new Error(`assert policy: ${policy} !== ${_policy}`)
  }
  return policy
}
