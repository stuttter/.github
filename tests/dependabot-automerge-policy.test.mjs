import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveDependabotPolicy } from '../scripts/dependabot-policy.mjs';

const reusable = readFileSync(new URL('../.github/workflows/wordpress-plugin-dependabot-automerge.yml', import.meta.url), 'utf8');
const caller = readFileSync(new URL('../fleet/templates/dependabot-automerge.yml', import.meta.url), 'utf8');
const ciCaller = readFileSync(new URL('../fleet/templates/ci.yml', import.meta.url), 'utf8');
const ciReusable = readFileSync(new URL('../.github/workflows/wordpress-plugin-ci.yml', import.meta.url), 'utf8');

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
  assert.doesNotMatch(reusable, /\n\s+--auto\s/);
  assert.doesNotMatch(reusable, /--disable-auto/);
  assert.match(reusable, /checks: read/);
  assert.match(reusable, /mergeable_state == "clean"/);
  assert.match(reusable, /rules\/branches\/\$\{encoded_branch\}/);
  assert.match(reusable, /\.app\.id == 15368/);
  assert.match(reusable, /\.author\.login == "dependabot\[bot\]"/);
  assert.match(reusable, /\.committer\.login == "web-flow"/);
  assert.match(reusable, /post-merge:/);
  assert.match(reusable, /event_type:"dependabot-post-merge-ci"/);
  assert.match(reusable, /event=repository_dispatch/);
  assert.match(reusable, /\.display_title == \$title/);
  assert.match(reusable, /\.head_sha == \$sha/);
  assert.match(reusable, /raw\.githubusercontent\.com\/stuttter\/\.github\/main\/portfolio\/plugins\.json/);
  assert.match(reusable, /--max-filesize 1048576/);
  assert.match(reusable, /needs\.enrollment\.outputs\.active == 'true'/);
  assert.match(reusable, /CURRENT_ALLOW_MINOR/);
  assert.match(reusable, /CURRENT_RELEASE_BRANCH/);
  assert.match(reusable, /current-portfolio-before-merge\.json/);
  assert.match(reusable, /\.commit\.verification\.verified/);
  assert.match(reusable, /reviewThreads\(first:100\)/);
  assert.match(reusable, /Wait for earlier dependency evaluations/);
  assert.match(reusable, /actions\/workflows\/dependabot-automerge\.yml\/runs\?per_page=100/);
  assert.match(reusable, /\.status != "completed"/);
  assert.match(reusable, /CURRENT_RUN_ATTEMPT/);
  assert.match(reusable, /\.id < \$current/);
  assert.match(reusable, /\$report\[0\]\.changed_files \| type/);
  assert.match(reusable, /commits\/\$\{encoded_branch\}.*EXPECTED_BASE_SHA/s);
  assert.doesNotMatch(reusable, /concurrency:/);
  assert.doesNotMatch(caller, /concurrency:/);
  assert.match(reusable, /merged_by\.login == "github-actions\[bot\]"/);
  assert.match(reusable, /lacks successful exact-commit post-merge Plugin CI/);
  assert.doesNotMatch(reusable, /\.allow_auto_merge == true/);
  assert.match(caller, /workflow_run\.actor\.login == 'dependabot\[bot\]'/);
  assert.match(caller, /head\.repo\.id == github\.event\.repository\.id/);
  assert.match(ciCaller, /repository_dispatch:/);
  assert.match(ciCaller, /dependabot-post-merge-ci/);
  assert.doesNotMatch(ciCaller, /checkout-ref/);
  assert.doesNotMatch(ciReusable, /checkout-ref/);
  assert.doesNotMatch(reusable, /pull_request_target/);
  assert.doesNotMatch(reusable, /Open guarded merge gate/);
  assert.doesNotMatch(reusable, /branches\/\$\{encoded_branch\}\/protection/);
  assert.doesNotMatch(reusable, /--admin/);
  assert.doesNotMatch(reusable, /npm (?:ci|install)|composer install/);
});
