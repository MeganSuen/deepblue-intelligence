'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { hash, parse, readBounded, digestPattern, requireCondition: check } = require('../simbank/release.cjs');

function createAcceptance(plan, datasetDigest, manifestDigest) {
  check(plan?.datasetSha256 === datasetDigest && plan?.manifestSha256 === manifestDigest &&
    Array.isArray(plan.scenarios) && plan.scenarios.length === 2, 'MODEL_ACCEPTANCE_SCOPE_MISMATCH');
  const [enterprise, policy] = plan.scenarios;
  check(enterprise?.id !== policy?.id, 'MODEL_ACCEPTANCE_SCOPE_MISMATCH');
  for (const [scenario, questionCount] of [[enterprise, 2], [policy, 1]]) {
    check(/^[a-zA-Z0-9_-]{1,70}$/.test(scenario?.id ?? '') && typeof scenario.fields?.title === 'string' &&
      typeof scenario.fields?.summary === 'string' && Object.keys(scenario.fields).length === 2 &&
      Array.isArray(scenario.questions) && scenario.questions.length === questionCount &&
      scenario.questions.every(question => typeof question === 'string' && question.trim() === question && question.length > 0 && question.length <= 200) &&
      Array.isArray(scenario.references) && scenario.references.length >= 1 && scenario.references.length <= 2 &&
      scenario.references.every(ref => [ref?.query, ref?.id, ref?.text].every(value => typeof value === 'string' && value.length > 0 && value.length <= 180)) &&
      Array.isArray(scenario.signals) && scenario.signals.length <= 4 &&
      scenario.signals.every(key => /^[a-z0-9_]+$/.test(key)), 'MODEL_ACCEPTANCE_SCOPE_MISMATCH');
  }
  const steps = [
    ['chat', enterprise, enterprise.questions[0]], ['chat', enterprise, enterprise.questions[1], true],
    ['lead', enterprise, ''], ['chat', policy, policy.questions[0]], ['lead', policy, '']
  ];
  return {
    scope: new Map(plan.scenarios.map(item => [item.id, item])),
    authorize({ kind, sourceId, question, prior, attempt }) {
      const step = steps[attempt];
      check(step && step[0] === kind && step[1].id === sourceId && step[2] === question &&
        (step[3] ? prior?.sourceId === sourceId && prior?.question === enterprise.questions[0]
          : !prior || (kind === 'lead' && prior.sourceId === sourceId)), 'MODEL_SCOPE_DENIED');
    }
  };
}

function loadAcceptance(root, datasetDigest, pack, env = process.env) {
  const expected = env.DEEPBLUE_AGENT_ACCEPTANCE_SHA256;
  check(typeof expected === 'string' && digestPattern.test(expected), 'MODEL_ACCEPTANCE_APPROVAL_REQUIRED');
  const relative = 'tmp/agent-live/acceptance.json';
  const git = args => execFileSync('git', ['--no-optional-locks', ...args], { cwd: root, encoding: 'utf8' }).trim();
  check(!git(['ls-files', '--', relative]) && git(['check-ignore', '--', relative]) === relative, 'MODEL_ACCEPTANCE_NOT_ISOLATED');
  const file = path.join(root, relative);
  check(fs.realpathSync(file) === file && (fs.lstatSync(file).mode & 0o077) === 0 &&
    (fs.lstatSync(path.dirname(file)).mode & 0o077) === 0, 'MODEL_ACCEPTANCE_NOT_ISOLATED');
  const bytes = readBounded(file, 12000);
  check(hash(bytes) === expected, 'MODEL_ACCEPTANCE_SCOPE_MISMATCH');
  return {
    ...createAcceptance(parse(bytes), datasetDigest, pack.identity.manifest_sha256),
    activate() {
      fs.writeFileSync(path.join(path.dirname(file), 'activated-' + expected), 'Five-call acceptance started.\n', {
        flag: 'wx', mode: 0o600
      });
    }
  };
}

module.exports = { createAcceptance, loadAcceptance };
