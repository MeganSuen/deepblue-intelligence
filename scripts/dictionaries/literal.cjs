'use strict';

// Frozen exports use only objects of strings and string arrays. Consume that
// grammar directly so loading an export cannot execute legacy JavaScript.
function readRecords(bytes, visit) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const tokenPattern = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'[^'\\\r\n]*'|[A-Za-z_$][\w$]*|[.=[\]{},:;]/gy;
  let token;
  function advance() {
    let match;
    do {
      if (tokenPattern.lastIndex === source.length) {
        token = undefined;
        return;
      }
      match = tokenPattern.exec(source);
      if (!match) throw new Error('INVALID_DICTIONARY_LITERAL');
      token = match[0];
    } while (/^[\s/]/u.test(token));
  }
  function take(expected) {
    if (token !== expected) throw new Error('INVALID_DICTIONARY_LITERAL');
    advance();
  }
  function string() {
    if (token?.startsWith('"')) {
      const value = JSON.parse(token);
      advance();
      return value;
    }
    if (!token?.startsWith("'")) throw new Error('INVALID_DICTIONARY_LITERAL');
    const value = token.slice(1, -1);
    advance();
    return value;
  }
  function list(close, parseItem) {
    while (token !== close) {
      parseItem();
      if (token === close) break;
      take(',');
    }
    take(close);
  }
  advance();
  for (const part of ['module', '.', 'exports', '=', '[']) take(part);
  let count = 0;
  list(']', () => {
    take('{');
    const row = Object.create(null);
    list('}', () => {
      let key;
      if (/^[A-Za-z_$]/.test(token ?? '')) {
        key = token;
        advance();
      } else {
        key = string();
      }
      if (Object.hasOwn(row, key)) throw new Error('INVALID_DICTIONARY_LITERAL');
      take(':');
      if (token === '[') {
        take('[');
        row[key] = [];
        list(']', () => row[key].push(string()));
      } else {
        row[key] = string();
      }
    });
    visit(row, ++count);
  });
  take(';');
  if (token !== undefined) throw new Error('INVALID_DICTIONARY_LITERAL');
  return count;
}

module.exports = { readRecords };
