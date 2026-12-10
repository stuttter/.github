import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveDependabotPolicy } from '../scripts/dependabot-policy.mjs';

const reusable = readFileSync(new URL('../.github/workflows/wordpress-plugin-dependabot-automerge.yml', import.meta.url), 'utf8');

const target = {
  repository: 'stuttter/example-plugin',
  enabled: true,
  managed_paths: ['ci', 'dependabot'],
  dependency_policy: { auto_merge: true, allow_minor: true, sync_pnpm_lock: false },
  checks: { phpunit: false },
  integration: {},
  manifest: {
    release_branch: 'master',
    minimum_php: '7.4',
    minimum_wordpress: '6.4',
    php_matrix: ['7.4', '8.4'],
  },
};

test('resolves only an explicitly enrolled repository policy', () => {
  const policy = resolveDependabotPolicy({ repositories: [target] }, target.repository);
  assert.deepEqual(policy.policy, { allow_minor: true, sync_pnpm_lock: false });
  assert.equal(policy.release_branch, 'master');
  assert.equal(policy.gate_check, 'Dependabot auto-merge / Guarded dependency merge');
  assert.ok(policy.required_checks.includes(policy.gate_check));
  assert.ok(policy.required_checks.includes('validate / Metadata'));
  assert.ok(policy.required_checks.includes('validate / Production artifact'));

  const disabled = structuredClone(target);
  disabled.dependency_policy.auto_merge = false;
  assert.throws(
    () => resolveDependabotPolicy({ repositories: [disabled] }, disabled.repository),
    /not enrolled in guarded Dependabot auto-merge/,
  );
});

test('trusted merge workflow never executes the dependency branch or bypasses protection', () => {
  assert.match(reusable, /workflow_call:/);
  assert.match(reusable, /classify-dependabot-update\.mjs/);
  assert.match(reusable, /--match-head-commit "\$\{EXPECTED_HEAD_SHA\}"/);
  assert.match(reusable, /--auto/);
  assert.match(reusable, /--disable-auto/);
  assert.match(reusable, /checks: write/);
  assert.match(reusable, /Open guarded merge gate/);
  assert.match(reusable, /mergeable_state == "blocked"/);
  assert.match(reusable, /rules\/branches\/\$\{encoded_branch\}/);
  assert.match(reusable, /\.app\.id == 15368/);
  assert.match(reusable, /post-merge:/);
  assert.match(reusable, /event=push&head_sha=\$\{MERGE_COMMIT\}/);
  assert.match(reusable, /\.commit\.verification\.verified/);
  assert.match(reusable, /reviewThreads\(first:100\)/);
  assert.doesNotMatch(reusable, /pull_request_target/);
  assert.doesNotMatch(reusable, /branches\/\$\{encoded_branch\}\/protection/);
  assert.doesNotMatch(reusable, /--admin/);
  assert.doesNotMatch(reusable, /npm (?:ci|install)|composer install/);
});
