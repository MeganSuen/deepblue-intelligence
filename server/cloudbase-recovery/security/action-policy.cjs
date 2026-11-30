'use strict';
const { deny } = require('./errors.cjs');
const policies = Object.create(null);
function add(actions, changes = {}) {
  for (const action of actions) policies[action] = Object.freeze({
    action, anonymousAllowed: false, identifiedRequired: true, authorizedRequired: true,
    adminRequired: false, ownershipRequired: 'SELF', adminOverride: false, quotaRequired: false,
    paidCallPossible: false, businessWritePossible: false, targetType: 'user', allowedMutationTypes: Object.freeze([]), ...changes
  });
}
add(['intel.list'], { anonymousAllowed: true, identifiedRequired: false, authorizedRequired: false, ownershipRequired: 'NONE', targetType: 'intel' });
add(['login', 'authorization.check'], { authorizedRequired: false });
add(['pending.apply'], { authorizedRequired: false, businessWritePossible: true, targetType: 'pending', allowedMutationTypes: Object.freeze(['CREATE_PENDING_IF_ABSENT']) });
add(['pending.list'], { adminRequired: true, ownershipRequired: 'NONE', targetType: 'pending' });
add(['pending.approve', 'pending.reject'], { adminRequired: true, ownershipRequired: 'NOT_SELF', businessWritePossible: true, targetType: 'pending', allowedMutationTypes: Object.freeze(['CAS_PENDING_DECISION', 'AUTHORIZE_EXISTING_APPLICANT_ON_APPROVE']) });
add(['favorite.add', 'favorite.remove'], { businessWritePossible: true, targetType: 'favorite', allowedMutationTypes: Object.freeze(['SET_SELF_FAVORITE']) });
add(['read.mark'], { businessWritePossible: true, targetType: 'read', allowedMutationTypes: Object.freeze(['INSERT_SELF_READ_IF_ABSENT']) });
add(['favorite.list', 'stats.get', 'profile.get', 'preferences.validate', 'lead.list', 'todo.list', 'quota.get']);
add(['profile.edit'], { businessWritePossible: true, allowedMutationTypes: Object.freeze(['PATCH_SELF_DISPLAY_PROFILE']) });
add(['lead.accept', 'lead.ignore', 'lead.edit'], { ownershipRequired: 'RESOURCE', targetType: 'lead', businessWritePossible: true, allowedMutationTypes: Object.freeze(['CAS_OWNED_LEAD']) });
policies['lead.accept'] = Object.freeze({ ...policies['lead.accept'], quotaRequired: true, paidCallPossible: true, allowedMutationTypes: Object.freeze(['CAS_OWNED_LEAD', 'CREATE_ONE_TODO_PER_LEAD']) });
add(['todo.create'], { targetType: 'todo', businessWritePossible: true, allowedMutationTypes: Object.freeze(['CREATE_SELF_TODO']) });
add(['todo.edit', 'todo.toggle', 'todo.delete'], { ownershipRequired: 'RESOURCE', targetType: 'todo', businessWritePossible: true, allowedMutationTypes: Object.freeze(['CAS_OWNED_TODO']) });
add(['review.list', 'monitor.get', 'admin.metadata'], { adminRequired: true, ownershipRequired: 'NONE', targetType: 'admin' });
add(['review.keep', 'review.reject', 'review.judge', 'intel.removeFromBrief', 'intel.briefDemote',
  'intel.briefPrep', 'intel.briefCommit', 'intel.excludeTheme', 'intel.importItems', 'retag.apply', 'management.publish'],
{ adminRequired: true, ownershipRequired: 'NONE', targetType: 'intel', businessWritePossible: true, allowedMutationTypes: Object.freeze(['ADMIN_GATE_ONLY']) });
add(['brief.recompute', 'brief.ai', 'retag.dryRun'], { adminRequired: true, ownershipRequired: 'NONE', quotaRequired: true, paidCallPossible: true, targetType: 'brief', businessWritePossible: true, allowedMutationTypes: Object.freeze(['ADMIN_GATE_ONLY']) });
add(['generateLead', 'agent.standard', 'agent.deep'], { quotaRequired: true, paidCallPossible: true, businessWritePossible: true, targetType: 'generated', allowedMutationTypes: Object.freeze(['FUTURE_OWNED_RESULT']) });
// Frozen feedback has no authorization gate; R2 intentionally requires authorization.
add(['feedback.submit'], { targetType: 'feedback', businessWritePossible: true, allowedMutationTypes: Object.freeze(['CREATE_SELF_FEEDBACK_WITH_RATE_LIMIT']) });
Object.freeze(policies);
function policyFor(action) {
  if (typeof action !== 'string' || !Object.hasOwn(policies, action)) deny('ACTION_NOT_ALLOWED');
  return policies[action];
}
module.exports = { policies, policyFor };
