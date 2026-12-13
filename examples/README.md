## ⚙️ [nrf](https://github.com/antongolub/npm-registry-firewall) config examples

### External plugin

Run `node src/main/js/cli.js examples/plugins.json` from the repository root.
The [configuration](./plugins.json) loads [install-scripts.mjs](./install-scripts.mjs)
next to the config file and serves the proxy at `http://127.0.0.1:8080/npm/`.
It denies versions that declare a preinstall or postinstall script in registry metadata.
Versions without those fields continue to the audit plugin. The example never runs package scripts.

### QIWI std firewall rules*
https://github.com/antongolub/npm-registry-firewall/blob/5e981e9f02e8678fe647f5365f01bc93cd637ad4/examples/qiwi-std-firewall-rules.js#L1-L9  
<sub>* Just a demo of how it could look like</sub>

### OSI compliant licenses
https://github.com/antongolub/npm-registry-firewall/blob/341aff07ec72fc3bbee6f7f80789db9d92261bd4/examples/osi-compliant-licenses.js#L1-L139  
https://opensource.org/comment/1105#comment-1105
