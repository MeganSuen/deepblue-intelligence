'use strict';
const schema = require('../security/schemas.cjs');
function check(ok, code = 'INVALID_INPUT') { if (!ok) { const e = new Error(code); e.code = code; throw e; } }
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function canonical(value) { return Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}' : JSON.stringify(value); }
function fields(value, allowed) { schema.fields(value, allowed); for (const d of Object.values(Object.getOwnPropertyDescriptors(value))) check(!d.get && !d.set); return value; }
function synthetic(port) { check(port?.mode === 'SYNTHETIC', 'PORT_DISABLED'); return port; }
function now(clock) { synthetic(clock); const n = clock.now(); check(Number.isSafeInteger(n) && n >= 0, 'INVALID_CLOCK'); return n; }
const flags = () => ({ dataClass: 'SYNTHETIC', realSuccess: false, writesPermitted: false, paidCallsPermitted: false });
function plan(kind, data) { return freeze({ ...data, kind, ...flags() }); }
function failure(error, fallback = 'CONTRACT_ERROR') { return freeze({ ok: false, code: /^[A-Z_]{3,64}$/.test(error?.code || '') ? error.code : fallback, ...flags() }); }
function text(value, max, min = 1) { return schema.text(value, max, min); }
function id(value) { return schema.opaque(value); }
function page(rows, input = {}) { fields(input, ['offset', 'limit']); const offset = input.offset ?? 0, limit = input.limit ?? 20; check(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= 50); return { items: rows.slice(offset, offset + limit), total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null, empty: rows.length === 0 }; }
module.exports = { schema, check, freeze, canonical, fields, synthetic, now, flags, plan, failure, text, id, page };
