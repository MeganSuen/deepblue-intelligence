'use strict';

const { isDeepStrictEqual: equal } = require('node:util');
const { requireCondition } = require('./release.cjs');

const draft = 'https://json-schema.org/draft/2020-12/schema';
const types = {
  array: Array.isArray,
  object: value => value !== null && typeof value === 'object' && !Array.isArray(value),
  string: value => typeof value === 'string',
  boolean: value => typeof value === 'boolean',
  null: value => value === null
};

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

// The bundled 3.1.0 schemas use this offline subset of Draft 2020-12.
// Deliberately stop on unsupported keywords or formats before validating any value.
const keywords = new Set(['$schema', 'type', 'required', 'properties', 'additionalProperties',
  'dependentRequired', 'if', 'then', 'enum', 'const', 'format', 'minLength', 'pattern',
  'items', 'minItems', 'uniqueItems']);

function compile(schema) {
  const supports = ok => requireCondition(ok, 'UNSUPPORTED_KB_SCHEMA');
  supports(types.object(schema) && Object.keys(schema).every(key => keywords.has(key)));
  if ('$schema' in schema) supports(schema.$schema === draft);
  const accepted = schema.type === undefined ? [] : [schema.type].flat();
  supports(accepted.every(type => Object.hasOwn(types, type)));
  if ('format' in schema) supports(schema.format === 'date');
  const fields = new Map(Object.entries(schema.properties ?? {}).map(([key, sub]) => [key, compile(sub)]));
  const extras = typeof schema.additionalProperties === 'object' ? compile(schema.additionalProperties) : null;
  const item = schema.items && compile(schema.items);
  const condition = schema.if && compile(schema.if);
  const then = schema.then && compile(schema.then);
  const pattern = schema.pattern && new RegExp(schema.pattern, 'u');
  return value => {
    if (accepted.length && !accepted.some(type => types[type](value))) return false;
    if ('enum' in schema && !schema.enum.some(option => equal(option, value))) return false;
    if ('const' in schema && !equal(schema.const, value)) return false;
    if (condition && then && condition(value) && !then(value)) return false;
    if (typeof value === 'string' && ((schema.format === 'date' && !date(value)) ||
        (schema.minLength !== undefined && [...value].length < schema.minLength) || (pattern && !pattern.test(value)))) return false;
    if (Array.isArray(value)) {
      if (schema.minItems !== undefined && value.length < schema.minItems) return false;
      if (item && !value.every(item)) return false;
      if (schema.uniqueItems && value.some((entry, index) => value.slice(0, index).some(prior => equal(prior, entry)))) return false;
    }
    if (types.object(value)) {
      if (!(schema.required ?? []).every(key => Object.hasOwn(value, key))) return false;
      for (const [key, required] of Object.entries(schema.dependentRequired ?? {})) {
        if (Object.hasOwn(value, key) && !required.every(name => Object.hasOwn(value, name))) return false;
      }
      for (const [key, entry] of Object.entries(value)) {
        const validator = fields.get(key);
        if (validator ? !validator(entry) : schema.additionalProperties === false || (extras && !extras(entry))) return false;
      }
    }
    return true;
  };
}

module.exports = { compile, date };
