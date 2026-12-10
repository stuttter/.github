import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveDependabotPolicy } from '../scripts/dependabot-policy.mjs';

const reusable = readFileSync(new URL('../.github/workflows/wordpress-plugin-dependabot-automerge.yml', import.meta.url), 'utf8');
const caller = readFileSync(new URL('../fleet/templates/dependabot-automerge.yml', import.meta.url), 'utf8');
const refreshReusable = readFileSync(new URL('../.github/workflows/wordpress-plugin-dependabot-refresh.yml', import.meta.url), 'utf8');
const refreshCaller = readFileSync(new URL('../fleet/templates/dependabot-refresh.yml', import.meta.url), 'utf8');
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
  assert.match(reusable, /prior_run_id=.*max \/\/ 0/s);
  assert.match(reusable, /\.id > \$prior_id/);
  assert.match(reusable, /event=repository_dispatch/);
  assert.match(reusable, /\.display_title == \$title/);
  assert.match(reusable, /\.head_sha == \$sha/);
  assert.match(reusable, /raw\.githubusercontent\.com\/stuttter\/\.github\/main\/portfolio\/plugins\.json/);
  assert.match(reusable, /--max-filesize 1048576/);
  assert.match(reusable, /needs\.enrollment\.outputs\.active == 'true'/);
  assert.match(reusable, /CURRENT_ALLOW_MINOR/);
  assert.match(reusable, /CURRENT_RELEASE_BRANCH/);
  assert.match(reusable, /release_branch=\\\(\.manifest\.release_branch \/\/ "main"\)/);
  assert.doesNotMatch(reusable, /release_branch=\\\(\.manifest\.release_branch \/\/ \\"main\\"\)/);
  assert.match(reusable, /current-portfolio-before-merge\.json/);
  assert.match(reusable, /\.commit\.verification\.verified/);
  assert.match(reusable, /reviewThreads\(first:100\)/);
  assert.match(reusable, /concurrency:\n  group: wordpress-plugin-dependabot-automerge\n  queue: max/);
  assert.match(reusable, /Evaluate exact dependency head[\s\S]*timeout-minutes: 30/);
  assert.match(reusable, /\$report\[0\]\.changed_files \| type/);
  assert.match(reusable, /commits\/\$\{encoded_branch\}.*EXPECTED_BASE_SHA/s);
  assert.match(reusable, /\(\.parents \| length\) == 1/);
  assert.match(reusable, /\.parents\[0\]\.sha == \$base/);
  assert.doesNotMatch(caller, /concurrency:/);
  assert.match(reusable, /merged_by\.login == "github-actions\[bot\]"/);
  assert.match(reusable, /Recovery: pull request/);
  assert.match(reusable, /\.state == "closed" and\s+\.merged == true and\s+\.merged_by\.login == "github-actions\[bot\]"/s);
  assert.match(reusable, /event_type:"dependabot-refresh"/);
  assert.match(reusable, /lacks successful exact-commit post-merge Plugin CI/);
  assert.doesNotMatch(reusable, /\.allow_auto_merge == true/);
  assert.match(caller, /workflow_run\.actor\.login == 'dependabot\[bot\]'/);
  assert.match(caller, /head\.repo\.id == github\.event\.repository\.id/);
  assert.match(caller, /workflow_run\.event == 'workflow_dispatch'/);
  assert.match(caller, /startsWith\(github\.event\.workflow_run\.display_title/);
  assert.match(caller, /endsWith\(github\.event\.workflow_run\.display_title/);
  assert.match(ciCaller, /repository_dispatch:/);
  assert.match(ciCaller, /dependabot-post-merge-ci/);
  assert.match(ciCaller, /workflow_dispatch:/);
  assert.match(ciCaller, /dependabot-pr-number:/);
  assert.match(ciCaller, /dependabot-base-sha:/);
  assert.match(ciCaller, /dependabot-head-sha:/);
  assert.match(ciCaller, /Plugin CI for Dependabot update #\{0\} at \{1\}\.\.\{2\}/);
  assert.match(ciReusable, /Validate trusted Dependabot workflow dispatch/);
  assert.match(ciReusable, /\.base\.sha == \$base/);
  assert.match(ciReusable, /\.head\.sha == \$head/);
  assert.match(refreshCaller, /repository_dispatch:/);
  assert.match(refreshCaller, /dependabot-refresh/);
  assert.match(refreshCaller, /actions: write/);
  assert.match(refreshCaller, /contents: write/);
  assert.doesNotMatch(caller, /actions: write/);
  assert.match(refreshReusable, /updatePullRequestBranch/);
  assert.match(refreshReusable, /updateMethod:REBASE/);
  assert.match(refreshReusable, /pulls\/\$\{pull_request_number\}\/files\?per_page=100/);
  assert.match(refreshReusable, /outside the Composer and npm dependency-file boundary/);
  assert.match(refreshReusable, /endswith\("\/composer\.lock"\)/);
  assert.match(refreshReusable, /actions\/workflows\/ci\.yml\/dispatches/);
  assert.match(refreshReusable, /dependabot-base-sha/);
  assert.match(refreshReusable, /dependabot-head-sha/);
  assert.match(refreshReusable, /group: wordpress-plugin-dependabot-automerge/);
  assert.match(refreshReusable, /\.rebaseable \/\/ ""/);
  assert.match(refreshReusable, /GitHub rejected the rebase request for unchanged pull request/);
  assert.doesNotMatch(refreshReusable, /could not be rebased cleanly/);
  assert.doesNotMatch(refreshReusable, /@dependabot/);
  assert.doesNotMatch(ciCaller, /checkout-ref/);
  assert.doesNotMatch(ciReusable, /checkout-ref/);
  assert.doesNotMatch(reusable, /pull_request_target/);
  assert.doesNotMatch(reusable, /Open guarded merge gate/);
  assert.doesNotMatch(reusable, /branches\/\$\{encoded_branch\}\/protection/);
  assert.doesNotMatch(reusable, /--admin/);
  assert.doesNotMatch(reusable, /npm (?:ci|install)|composer install/);
});
