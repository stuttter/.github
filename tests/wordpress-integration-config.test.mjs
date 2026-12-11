import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createWordPressIntegrationConfig } from '../scripts/configure-wordpress-integration.mjs';

function fixture({ wordpressOrg = true, wordpressOrgSlug } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wordpress-integration-'));
  const pluginDirectory = join(root, 'build', wordpressOrgSlug ?? 'example-plugin');
  mkdirSync(join(root, '.github'), { recursive: true });
  mkdirSync(join(root, 'tests', 'integration'), { recursive: true });
  mkdirSync(pluginDirectory, { recursive: true });
  writeFileSync(join(root, '.github', 'plugin-standard.json'), `${JSON.stringify({
    slug: 'example-plugin',
    ...(wordpressOrgSlug ? { wordpress_org_slug: wordpressOrgSlug, wordpress_org: wordpressOrg } : {}),
  })}\n`);
  writeFileSync(join(root, 'tests', 'integration', 'smoke.php'), '<?php\n');
  return {
    pluginDirectory,
    root,
    cleanup: () => rmSync(root, { force: true, recursive: true }),
  };
}

test('oldest single-site configuration uses declared compatibility floors', () => {
  const value = fixture();
  try {
    const result = createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'oldest',
      wordpress: '6.4',
      php: '7.4',
      topology: 'single-site',
    });

    assert.equal(result.slug, 'example-plugin');
    assert.equal(result.config.core, 'WordPress/WordPress#6.4');
    assert.equal(result.config.phpVersion, '7.4');
    assert.equal(result.config.multisite, false);
    assert.equal(result.config.autoPort, true);
    assert.equal(result.config.testsEnvironment, false);
    assert.deepEqual(result.config.plugins, [realpathSync(value.pluginDirectory)]);
    assert.equal(result.config.lifecycleScripts, undefined);
  } finally {
    value.cleanup();
  }
});

test('integration uses a distinct WordPress.org slug for the built directory', () => {
  const value = fixture({ wordpressOrgSlug: 'directory-plugin' });
  try {
    const result = createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'stable',
      wordpress: 'latest',
      php: '8.4',
      topology: 'single-site',
    });

    assert.equal(result.slug, 'directory-plugin');
    assert.deepEqual(result.config.plugins, [realpathSync(value.pluginDirectory)]);
  } finally {
    value.cleanup();
  }
});

test('integration rejects invalid and inapplicable WordPress.org slug overrides', () => {
  for (const [options, pattern] of [
    [{ wordpressOrgSlug: 'Invalid Slug' }, /invalid wordpress_org_slug/u],
    [{ wordpressOrg: false, wordpressOrgSlug: 'directory-plugin' }, /requires wordpress_org/u],
  ]) {
    const value = fixture(options);
    try {
      assert.throws(() => createWordPressIntegrationConfig({
        repositoryRoot: value.root,
        pluginDirectory: value.pluginDirectory,
        target: 'stable',
        wordpress: 'latest',
        php: '8.4',
        topology: 'single-site',
      }), pattern);
    } finally {
      value.cleanup();
    }
  }
});

test('integration rejects a build directory named after the project slug when an override exists', () => {
  const value = fixture({ wordpressOrgSlug: 'directory-plugin' });
  const projectSlugDirectory = join(value.root, 'build', 'example-plugin');
  mkdirSync(projectSlugDirectory);
  try {
    assert.throws(() => createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: projectSlugDirectory,
      target: 'stable',
      wordpress: 'latest',
      php: '8.4',
      topology: 'single-site',
    }), /effective WordPress\.org slug/u);
  } finally {
    value.cleanup();
  }
});

test('stable and trunk sources are fixed by their trusted matrix target', () => {
  const value = fixture();
  try {
    const stable = createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'stable',
      wordpress: 'latest',
      php: '8.4',
      topology: 'multisite',
    });
    const trunk = createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'trunk',
      wordpress: 'trunk',
      php: '8.4',
      topology: 'multisite',
    });

    assert.equal(stable.config.core, null);
    assert.equal(trunk.config.core, 'WordPress/WordPress#master');
    assert.equal(stable.config.multisite, true);
    assert.throws(() => createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'trunk',
      wordpress: 'feature/attacker-controlled',
      php: '8.4',
      topology: 'multisite',
    }), /must use trunk/u);
  } finally {
    value.cleanup();
  }
});

test('declared WordPress integration fails clearly without the fixed smoke test', () => {
  const value = fixture();
  try {
    rmSync(join(value.root, 'tests', 'integration', 'smoke.php'));
    assert.throws(() => createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'stable',
      wordpress: 'latest',
      php: '8.4',
      topology: 'single-site',
    }), /Declared integration smoke test is missing at tests\/integration\/smoke\.php/u);
  } finally {
    value.cleanup();
  }
});

test('declared WordPress integration rejects a symbolic-link smoke test', () => {
  const value = fixture();
  try {
    const smoke = join(value.root, 'tests', 'integration', 'smoke.php');
    const outside = join(value.root, 'outside.php');
    rmSync(smoke);
    writeFileSync(outside, '<?php\n');
    symlinkSync(outside, smoke);
    assert.throws(() => createWordPressIntegrationConfig({
      repositoryRoot: value.root,
      pluginDirectory: value.pluginDirectory,
      target: 'stable',
      wordpress: 'latest',
      php: '8.4',
      topology: 'single-site',
    }), /must be a regular file/u);
  } finally {
    value.cleanup();
  }
});
