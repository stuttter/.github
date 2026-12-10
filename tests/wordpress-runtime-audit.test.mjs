import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  readTextSources,
  validateRuntimeAudit,
  validateRuntimeAuditExit,
  validateRuntimeCompatibility,
  validateRuntimeContract,
} from '../scripts/audit-wordpress-runtime.mjs';

function runtimeFixture() {
  return {
    lock: {
      packages: {
        'node_modules/@simple-git/argv-parser': { version: '2.0.1' },
        'node_modules/@wordpress/env': { version: '11.16.0' },
        'node_modules/body-parser': { version: '1.20.9' },
        'node_modules/cross-spawn': { version: '7.1.2' },
        'node_modules/got': { version: '11.8.6' },
        'node_modules/cacheable-request': { version: '7.0.4' },
        'node_modules/express': { version: '4.22.3' },
        'node_modules/fast-xml-parser': { version: '5.12.1' },
        'node_modules/fast-uri': { version: '3.1.9' },
        'node_modules/glob': { version: '14.0.7' },
        'node_modules/http-cache-semantics': { version: '4.3.0' },
        'node_modules/isomorphic-git': { version: '1.38.8' },
        'node_modules/js-yaml': { version: '4.3.2' },
        'node_modules/minimatch': { version: '11.0.10' },
        'node_modules/proxy-addr': { version: '2.0.8' },
        'node_modules/qs': { version: '6.17.1' },
        'node_modules/rimraf': { version: '6.1.3' },
        'node_modules/simple-git': { version: '4.0.2' },
        'node_modules/ws': { version: '8.23.1' },
      },
    },
    sources: {
      'wordpress.js': "const got = require('got');\nconst versions = await got('https://api.wordpress.org/').json();",
      'download-sources.js': "const got = require('got');\nconst { rimraf } = require( 'rimraf' );\nconst { simpleGit: SimpleGit } = require( 'simple-git' );\nconst responseStream = got.stream(source.url);",
      'config/parse-config.js': 'module.exports = {};',
      'commands/start.js': "const { rimraf } = require( 'rimraf' );",
      'runtime/docker/index.js': "const { rimraf } = require( 'rimraf' );",
      'runtime/docker/download-wp-phpunit.js': "const { simpleGit: SimpleGit } = require( 'simple-git' );",
      'runtime/playground/index.js': "const { rimraf } = require( 'rimraf' );\nrequire.resolve( '@wp-playground/cli/package.json' );",
    },
  };
}

test('accepts a complete audit with no vulnerabilities', () => {
  const report = {
    vulnerabilities: {},
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
  };
  assert.deepEqual(validateRuntimeAudit(report), []);
  assert.equal(validateRuntimeAuditExit(0, report, []), true);
  assert.equal(validateRuntimeAuditExit(1, report, []), false);
});

test('rejects every reported vulnerable package', () => {
  const report = {
    vulnerabilities: {
      'example-package': { severity: 'moderate', via: [] },
      'transitive-package': { severity: 'high', via: ['example-package'] },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 1, high: 1, critical: 0, total: 2 } },
  };
  assert.deepEqual(
    validateRuntimeAudit(report),
    ['npm audit reported vulnerable packages: example-package, transitive-package.'],
  );
});

test('rejects incomplete audit reports', () => {
  for (const report of [null, {}, { vulnerabilities: {} }, { vulnerabilities: {}, metadata: { vulnerabilities: {} } }]) {
    assert.deepEqual(validateRuntimeAudit(report), ['npm audit did not return a complete vulnerability report.']);
  }
});

test('rejects linked automation sources', () => {
  const directory = mkdtempSync(join(tmpdir(), 'wordpress-runtime-sources-'));
  try {
    writeFileSync(join(directory, 'target.yml'), 'name: target\n');
    symlinkSync('target.yml', join(directory, 'linked.yml'));
    assert.throws(
      () => readTextSources(directory),
      /Automation source must be a regular file or directory/u,
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test('accepts only the reviewed uncached wp-env runtime contract', () => {
  const { lock, sources } = runtimeFixture();
  assert.deepEqual(validateRuntimeContract(lock, sources), []);
});

test('rejects runtime version or request-path drift', () => {
  const { lock, sources } = runtimeFixture();
  lock.packages['node_modules/http-cache-semantics'].version = '4.4.0';
  sources['download-sources.js'] += '\nconst options = { cache: store };';
  const errors = validateRuntimeContract(lock, sources);
  assert.match(errors.join('\n'), /http-cache-semantics is not locked/u);
  assert.match(errors.join('\n'), /uncached got request paths/u);
});

test('rejects a missing or legacy simple-git compatibility import', () => {
  const { lock, sources } = runtimeFixture();
  sources['download-sources.js'] = sources['download-sources.js'].replace(
    "const { simpleGit: SimpleGit } = require( 'simple-git' );",
    "const SimpleGit = require( 'simple-git' );",
  );
  const errors = validateRuntimeContract(lock, sources);
  assert.match(errors.join('\n'), /simple-git 4 compatibility patch/u);
});

test('rejects nested overrides of reviewed runtime packages', () => {
  const { lock, sources } = runtimeFixture();
  lock.packages['node_modules/@wordpress/env/node_modules/got'] = { version: '11.8.5' };
  const errors = validateRuntimeContract(lock, sources);
  assert.match(errors.join('\n'), /got must be installed only at its reviewed top-level lockfile path/u);
});

test('rejects a missing runtime lockfile without throwing', () => {
  const { sources } = runtimeFixture();
  assert.doesNotThrow(() => validateRuntimeContract(undefined, sources));
  assert.match(
    validateRuntimeContract(undefined, sources).join('\n'),
    /@wordpress\/env must be installed only at its reviewed top-level lockfile path/u,
  );
});

test('rejects legacy rimraf imports', () => {
  const { lock, sources } = runtimeFixture();
  sources['commands/start.js'] = "const rimraf = require( 'rimraf' );";
  assert.match(
    validateRuntimeContract(lock, sources).join('\n'),
    /rimraf 6 named asynchronous API/u,
  );
});

test('rejects a Playground dependency reference outside the inactive runtime', () => {
  const { lock, sources } = runtimeFixture();
  sources['runtime/docker/index.js'] += "\nrequire( '@wp-playground/storage' );";
  assert.match(
    validateRuntimeContract(lock, sources).join('\n'),
    /isolates Playground dependencies/u,
  );
});

test('runtime compatibility smoke fails closed without the reviewed packages', () => {
  assert.match(
    validateRuntimeCompatibility(process.cwd()).join('\n'),
    /runtime compatibility smoke failed/u,
  );
});
