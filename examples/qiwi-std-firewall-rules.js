module.exports = {
  rules: [
    {deny: {name: 'node-ipc', version: '>=10.1.1'}},  // https://snyk.io/vuln/npm%3Anode-ipc
    {deny: {name: 'colors', version: '>1.4.0'}},      // https://snyk.io/vuln/npm%3Acolors
    {deny: {name: 'faker', version: '>5.5.3'}},       // https://blog.sonatype.com/npm-libraries-colors-and-faker-sabotaged-in-protest-by-their-maintainer-what-to-do-now
    {allow: {org: ['@qiwi', '@types']}},
    {allow: {username: ['antongolub', 'qiwibot']}},   // Trusted npm authors.
    {deny: {age: [0, 60]}},
    {plugin: ['npm-registry-firewall/audit', {critical: 'deny', moderate: 'warn'}]}
  ]
}
