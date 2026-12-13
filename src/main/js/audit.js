// Standalone calls through the original audit entry point can inherit a JS context.
import {getCtx} from './als.js'
import {setFnName} from './util.js'
import {auditAliases, checkAudit, warmAudit, fetchBatch} from './firewall/plugins/audit.js'

export {InvalidAdvisoryRange, prepareAuditOptions} from './firewall/plugins/audit.js'
export const getAdvisoriesBatch = (batch = [], registry) => fetchBatch(getCtx(), batch, registry)
export const auditPlugin = args => checkAudit(getCtx(), args)
auditPlugin.warmup = args => warmAudit(getCtx(), args)
setFnName(auditPlugin, 'audit-plugin')
auditAliases.add(auditPlugin)
export default auditPlugin
