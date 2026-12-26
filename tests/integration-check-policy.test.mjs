import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  resolveIntegrationPolicy,
  validateIntegrationPolicy,
  verifyWordPressSmoke,
} from '../scripts/integration-check-policy.mjs';

const smokePath = 'tests/integration/smoke.php';
const smokeSource = '<?php\n';
const wordpress = () => ({
  path: smokePath,
  sha256: createHash('sha256').update(smokeSource).digest('hex'),
});

function target(repository, integration = {}, multisite = false) {
  return {
    repository,
    integration,
    manifest: {
      minimum_php: '7.4',
      minimum_wordpress: '6.4',
      multisite,
    },
  };
}

test('undeclared integration produces one inert matrix cell', () => {
  const policy = resolveIntegrationPolicy({ repositories: [target('example/plugin')] }, 'example/plugin');

  assert.equal(policy.pluginCheck, false);
  assert.deepEqual(policy.matrix.include, [{
    name: 'WordPress integration not declared',
    target: 'disabled',
    wordpress: '',
    php: '',
    topology: 'disabled',
  }]);
});

test('single-site policy schedules oldest, stable, and trunk', () => {
  const policy = resolveIntegrationPolicy({
    repositories: [target('example/plugin', { plugin_check: true, wordpress: wordpress() })],
  }, 'example/plugin');

  assert.equal(policy.pluginCheck, true);
  assert.deepEqual(policy.matrix.include.map(({ target: name }) => name), ['oldest', 'stable', 'trunk']);
  assert.deepEqual(policy.matrix.include.map(({ wordpress }) => wordpress), ['6.4', 'latest', 'trunk']);
  assert.deepEqual(policy.matrix.include.map(({ php }) => php), ['7.4', '8.4', '8.4']);
  assert.ok(policy.matrix.include.every(({ topology }) => topology === 'single-site'));
});

test('multisite declaration controls every WordPress integration cell', () => {
  const policy = resolveIntegrationPolicy({
    repositories: [target('example/network-plugin', { wordpress: wordpress() }, true)],
  }, 'example/network-plugin');

  assert.ok(policy.matrix.include.every(({ topology }) => topology === 'multisite'));
});

test('integration policy rejects arbitrary keys and false declarations', () => {
  assert.match(validateIntegrationPolicy({ command: 'npm run surprise' }).join('\n'), /unsupported key command/u);
  assert.match(validateIntegrationPolicy({ wordpress: false }).join('\n'), /wordpress must be an object when declared/u);
  assert.match(validateIntegrationPolicy({ wordpress: { path: '../smoke.php', sha256: 'a'.repeat(64) } }).join('\n'), /path must be tests\/integration\/smoke\.php/u);
  assert.match(validateIntegrationPolicy({ wordpress: { path: smokePath, sha256: 'A'.repeat(64) } }).join('\n'), /lowercase SHA-256/u);
  assert.match(validateIntegrationPolicy(null).join('\n'), /must be an object/u);
});

test('WordPress smoke enrollment verifies the exact regular payload', () => {
  const root = mkdtempSync(join(tmpdir(), 'integration-policy-'));
  const integration = join(root, 'tests', 'integration');
  mkdirSync(integration, { recursive: true });
  writeFileSync(join(integration, 'smoke.php'), smokeSource);
  try {
    assert.doesNotThrow(() => verifyWordPressSmoke(root, wordpress()));
    writeFileSync(join(integration, 'smoke.php'), '<?php // changed\n');
    assert.throws(() => verifyWordPressSmoke(root, wordpress()), /does not match its centrally approved SHA-256/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('WordPress smoke enrollment rejects missing files and symbolic links', () => {
  const root = mkdtempSync(join(tmpdir(), 'integration-policy-'));
  const integration = join(root, 'tests', 'integration');
  mkdirSync(integration, { recursive: true });
  try {
    assert.throws(() => verifyWordPressSmoke(root, wordpress()), /is missing/u);
    const outside = join(root, 'outside.php');
    writeFileSync(outside, smokeSource);
    symlinkSync(outside, join(integration, 'smoke.php'));
    assert.throws(() => verifyWordPressSmoke(root, wordpress()), /no symbolic-link components/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('integration policy requires one exact inventory identity', () => {
  const inventory = { repositories: [target('example/plugin')] };
  assert.throws(() => resolveIntegrationPolicy(inventory, 'example/missing'), /exactly one portfolio entry/u);
  inventory.repositories.push(target('example/plugin'));
  assert.throws(() => resolveIntegrationPolicy(inventory, 'example/plugin'), /exactly one portfolio entry/u);
});

test('integration resolution rejects enabled repositories below fleet baselines', () => {
  const legacy = target('example/legacy', { wordpress: wordpress() });
  legacy.enabled = true;
  legacy.manifest.minimum_wordpress = '6.3';

  assert.throws(
    () => resolveIntegrationPolicy({ repositories: [legacy] }, legacy.repository),
    /minimum_wordpress must be 6\.4 or newer/u,
  );

  legacy.manifest.minimum_wordpress = '6.4';
  legacy.manifest.minimum_php = '7.3';
  assert.throws(
    () => resolveIntegrationPolicy({ repositories: [legacy] }, legacy.repository),
    /minimum_php must be 7\.4 or newer/u,
  );
});

test('only reviewed WordPress integration pilots are enrolled', () => {
  const inventory = JSON.parse(readFileSync(new URL('../portfolio/plugins.json', import.meta.url), 'utf8'));
  const userAvatars = inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-avatars');
  const userPreferences = inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-preferences');
  const prettyFilters = inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-pretty-filters');
  const termOrder = inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-term-order');
  const enrolled = inventory.repositories
    .filter(({ integration }) => integration.plugin_check || integration.wordpress)
    .map(({ repository }) => repository);

  assert.deepEqual(enrolled, [
    'stuttter/wp-user-groups',
    'stuttter/wp-user-signups',
    'stuttter/wp-media-categories',
    'stuttter/wp-user-activity',
    'stuttter/wp-heart-throb',
    'stuttter/wp-user-profiles',
    'stuttter/wp-user-avatars',
    'stuttter/wp-user-preferences',
    'stuttter/wp-pretty-filters',
    'stuttter/wp-term-images',
    'stuttter/wp-term-order',
    'stuttter/wp-term-icons',
    'stuttter/ludicrousdb',
    'JJJ/post-type-switcher',
    'JJJ/ab-testing-for-wp',
  ]);
  assert.equal(prettyFilters.integration.plugin_check, true);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-groups').integration.plugin_check, true);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-groups').integration.wordpress.sha256, '4f0069c407dcc34f19ec2bf06ce7690fae5b14e9fb1a94268519509f7a460e80');
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-media-categories').integration.wordpress.sha256, '4a7e89f6edb6d0d2cf11159eeed7826f08eaf8bddf7ba0b2df9b216b0a53d3c0');
  assert.equal(
    inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-media-categories').checks.phpunit.files.find(({ path }) => path === 'tests/bootstrap.php').sha256,
    'cdc13526cbf8024198363bf37d66d21784794eaa2c780dc4dd2ccdda131c5510',
  );
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-heart-throb').integration.plugin_check, true);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-heart-throb').integration.wordpress.sha256, '545d184272e808762d34ae3072cb7a247e496149b168c9ed348053904c198952');
  assert.equal(userAvatars.enabled, true);
  assert.deepEqual(userAvatars.managed_paths, ['ci', 'release', 'dependabot']);
  assert.equal(userAvatars.checks.phpunit.config, 'phpunit.xml.dist');
  assert.deepEqual(userAvatars.checks.phpunit.files, [
    { path: 'composer.json', sha256: '5ffe6daae0e5940b67b91f38a7dbe6ca886ad23085f9b3b2f3d4d0eaf0cde18f' },
    {
      path: 'composer.lock',
      sha256: [
        '9ae600f16919b7426ab731dd4c0a8020bef6b497a3155f4ce531f1cb17c9ef9b',
        'c43b027cf619f66f2ba0266b9895a8983c18990b0e4d6f7216f93d646a5480ec',
      ],
    },
    { path: 'phpunit.xml.dist', sha256: '1f1877783a07ed91172dfbb0c7ce9b42c7246f5c4b5dcd7ee1d479528fe09861' },
    {
      path: 'tests/bootstrap.php',
      sha256: [
        'de8260c144962655cb80ca3181dc4c4eff5c8f72c655c762db0f371678de4c16',
        '750806d090b284f0214b925a4ea0a3bd9d484cd8ff7f51bd270225c20ef7e775',
      ],
    },
  ]);
  assert.equal(userAvatars.integration.plugin_check, true);
  assert.deepEqual(userAvatars.integration.wordpress, {
    path: 'tests/integration/smoke.php',
    sha256: 'c582368d0ddd908e6c627a12421eb1f98e7f6e2b38ffb22c4f4dd2542b4f99a6',
  });
  assert.equal(userAvatars.manifest.slug, 'wp-user-avatars');
  assert.equal(userAvatars.manifest.main_file, 'wp-user-avatars.php');
  assert.equal(userAvatars.manifest.risk, 'elevated');
  assert.equal(userAvatars.manifest.multisite, true);
  assert.equal(userAvatars.manifest.minimum_php, '7.4');
  assert.equal(userAvatars.manifest.minimum_wordpress, '6.4');
  assert.equal(userAvatars.manifest.tested_wordpress, '7.2');
  assert.equal(userAvatars.manifest.wordpress_org, true);
  assert.equal(userAvatars.manifest.release_branch, 'master');
  assert.deepEqual(userAvatars.manifest.php_matrix, ['7.4', '8.0', '8.2', '8.4']);
  assert.equal(userPreferences.enabled, true);
  assert.deepEqual(userPreferences.managed_paths, ['ci', 'release', 'dependabot']);
  assert.equal(userPreferences.checks.phpunit.config, 'phpunit.xml.dist');
  assert.deepEqual(userPreferences.checks.phpunit.files, [
    {
      path: 'composer.json',
      sha256: [
        'd0a976dca1e9617f98cd67e30697a020ed94a3e8f56182818ac0d001f227b589',
        'a4222ba13d43cf31f586c8dd268dcb2ed9dd8af119ddefd138aafb6f3fef0f99',
      ],
    },
    {
      path: 'composer.lock',
      sha256: [
        'd12d11b0c3b916678c1b3cdf7bbe10f02fc94d28a2988aa5301e33d7da1facc0',
        'd22620e17b8dbfe541087504d8f3b0ae8897d4171c2ccd2f910be52baa567904',
        'bacad4e2c0ba50eb98e66d7e030c6dea379152e9811e76c652fd0b8dad3e4e24',
      ],
    },
    { path: 'phpunit.xml.dist', sha256: 'c23c3afa83ae468cd04eb74991e71e9a69f95bf8520a54d9c5689b28e302a365' },
    { path: 'tests/bootstrap.php', sha256: '45ef4fbfb2c85f4bab2c7bcd38218c59b01742d1fe86e61e30f1058f66134f8a' },
  ]);
  assert.equal(userPreferences.integration.plugin_check, true);
  assert.deepEqual(userPreferences.integration.wordpress, {
    path: 'tests/integration/smoke.php',
    sha256: 'a251e11c31c3396bd40b00aea881b327cdad1222250d8289acefa70639a8080f',
  });
  assert.equal(userPreferences.manifest.slug, 'wp-user-preferences');
  assert.equal(userPreferences.manifest.wordpress_org_slug, 'user-preferences');
  assert.equal(userPreferences.manifest.main_file, 'wp-user-preferences.php');
  assert.equal(userPreferences.manifest.risk, 'standard');
  assert.equal(userPreferences.manifest.multisite, true);
  assert.equal(userPreferences.manifest.minimum_php, '7.4');
  assert.equal(userPreferences.manifest.minimum_wordpress, '6.4');
  assert.equal(userPreferences.manifest.tested_wordpress, '7.2');
  assert.equal(userPreferences.manifest.wordpress_org, true);
  assert.equal(userPreferences.manifest.release_branch, 'master');
  assert.deepEqual(userPreferences.manifest.php_matrix, ['7.4', '8.0', '8.2', '8.4']);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-activity').integration.plugin_check, true);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-activity').integration.wordpress.sha256, '07399613862540df68f590baf7e16a72c87e3f087db7a357f292f295cec3ba03');
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-user-profiles').integration.wordpress.sha256, 'a32d331491c3966f665f353f8f604ff50a2d304561ebc7b9db0949d4fffc4dbd');
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-term-images').integration.wordpress.sha256, '82499b17421227debad39b4ce094f2fd9e0de16409ea9de19400426619f7b377');
  assert.equal(termOrder.enabled, true);
  assert.deepEqual(termOrder.managed_paths, ['ci', 'release', 'dependabot']);
  assert.equal(termOrder.integration.plugin_check, true);
  assert.deepEqual(termOrder.integration.wordpress, {
    path: 'tests/integration/smoke.php',
    sha256: '1b6bd0ca462881c60e64edf737dd7a51f31436a596cb81d7a229bf58e29b5e67',
  });
  assert.equal(termOrder.manifest.risk, 'elevated');
  assert.equal(termOrder.manifest.multisite, false);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-term-icons').enabled, true);
  assert.deepEqual(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-term-icons').managed_paths, ['ci', 'release', 'dependabot']);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-term-icons').integration.plugin_check, true);
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/wp-term-icons').integration.wordpress.sha256, '7a3fdacd4090f4dbf0f2e2f7ca0b1c1e49357c8aa1476086c8bde86843396def');
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/ludicrousdb').integration.wordpress.sha256, '54165590f956e33777e16262b42823323a9719a1e4b7593745ab5911aedf1b53');
  assert.equal(inventory.repositories.find(({ repository }) => repository === 'stuttter/ludicrousdb').manifest.wordpress_org, false);
  assert.equal(resolveIntegrationPolicy(inventory, 'stuttter/wp-media-categories').matrix.include[0].topology, 'single-site');
  assert.equal(resolveIntegrationPolicy(inventory, 'stuttter/wp-user-groups').matrix.include[0].topology, 'multisite');
  assert.equal(resolveIntegrationPolicy(inventory, 'stuttter/wp-user-activity').matrix.include[0].topology, 'multisite');
  assert.equal(resolveIntegrationPolicy(inventory, 'stuttter/wp-term-order').matrix.include[0].topology, 'single-site');
  assert.equal(resolveIntegrationPolicy(inventory, 'stuttter/ludicrousdb').matrix.include[0].topology, 'multisite');
  const termImages = resolveIntegrationPolicy(inventory, 'stuttter/wp-term-images');
  assert.equal(termImages.pluginCheck, true);
  assert.deepEqual(termImages.matrix.include[0], {
    name: 'WordPress 6.4 / PHP 7.4 / single-site',
    target: 'oldest',
    wordpress: '6.4',
    php: '7.4',
    topology: 'single-site',
  });
});

test('enabled plugins retain their reviewed WordPress compatibility declarations', () => {
  const inventory = JSON.parse(readFileSync(new URL('../portfolio/plugins.json', import.meta.url), 'utf8'));
  const enabled = inventory.repositories.filter(({ enabled: isEnabled }) => isEnabled);
  const userSignups = enabled.find(({ repository }) => repository === 'stuttter/wp-user-signups');
  const multiNetwork = enabled.find(({ repository }) => repository === 'stuttter/wp-multi-network');

  assert.equal(enabled.length, 18);
  const testing = enabled.find(({ repository }) => repository === 'JJJ/ab-testing-for-wp');
  assert.equal(testing.manifest.tested_wordpress, '5.4');
  assert.equal(testing.manifest.minimum_wordpress, '5.0');
  assert.equal(testing.compatibility_exception.minimum_wordpress, '5.0');
  assert.equal(testing.manifest.minimum_php, '7.4');
  assert.equal(testing.owner_policy, 'jjj-maintainer');
  assert.equal(testing.release_credentials, 'repository');
  assert.deepEqual(testing.protection.extra_required_checks, ['Check source', 'E2E tests']);
  assert.equal(testing.checks.node.script, 'build:check');
  assert.equal(testing.integration.plugin_check, true);
  for (const target of enabled) {
    if (target !== testing) assert.equal(target.manifest.tested_wordpress, '7.2', target.repository);
  }
  assert.deepEqual(userSignups.protection.extra_required_checks, [
    'WordPress 6.4 / PHP 7.4 / single-site',
    'WordPress 7.2 / PHP 8.4 / single-site',
    'WordPress 7.2 / PHP 8.4 / multisite',
  ]);
  assert.equal(multiNetwork.manifest.tested_wordpress, '7.2');
});
