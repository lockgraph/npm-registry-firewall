export default function installScripts({entry, options, rule}) {
  const hooks = options.hooks || ['preinstall', 'install', 'postinstall']
  return hooks.some(hook => entry.scripts?.[hook]) && (rule.policy ?? 'deny')
}
