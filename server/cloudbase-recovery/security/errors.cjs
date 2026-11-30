'use strict';
const CODES = Object.freeze([
  'IDENTITY_REQUIRED', 'NOT_AUTHORIZED', 'ADMIN_REQUIRED', 'NOT_OWNER',
  'INVALID_INPUT', 'QUOTA_EXCEEDED', 'QUOTA_ERROR', 'AUTH_STORE_ERROR',
  'OWNERSHIP_ERROR', 'REPLAY_REJECTED', 'ACTION_NOT_ALLOWED', 'INTERNAL_AUTH_ERROR'
]);
class SecurityError extends Error {
  constructor(code) { super(CODES.includes(code) ? code : 'INTERNAL_AUTH_ERROR'); this.code = this.message; }
}
function deny(code) { throw new SecurityError(code); }
function safeError(error) {
  return Object.freeze({ allowed: false, code: error instanceof SecurityError ? error.code : 'INTERNAL_AUTH_ERROR' });
}
module.exports = { SecurityError, deny, safeError };
