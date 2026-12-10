import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/wordpress-plugin-ci.yml', import.meta.url), 'utf8');
const runtime = JSON.parse(readFileSync(new URL('../runtime/wordpress/package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../runtime/wordpress/package-lock.json', import.meta.url), 'utf8'));

test('integration selection comes only from immutable central inventory', () => {
  assert.equal((workflow.match(/integration-check-policy\.mjs --repository "\$\{TARGET_REPOSITORY\}" --project-root \./gu) || []).length, 2);
  assert.match(workflow, /matrix: \$\{\{ fromJSON\(needs\.metadata\.outputs\.integration_matrix\) \}\}/u);
  assert.doesNotMatch(workflow, /plugin-standard[^\n]*(?:command|script|smoke)/u);
});

test('metadata rejects a local manifest that drifts from immutable policy', () => {
  assert.match(workflow, /POLICY_REF: \$\{\{ job\.workflow_sha \}\}/u);
  assert.match(workflow, /verify-manifest-policy\.mjs --repository "\$\{TARGET_REPOSITORY\}" --project-root \. --policy-ref "\$\{POLICY_REF\}"/u);
});

test('reusable CI defaults do not schedule PHP below the fleet baseline', () => {
  assert.match(workflow, /default: '\["7\.4", "8\.0", "8\.2", "8\.4"\]'/u);
  assert.doesNotMatch(workflow, /default: '[^'\n]*7\.2/u);
});

test('Plugin Check scans the deterministic build without repository wp-env configuration', () => {
  assert.match(workflow, /WordPress\/plugin-check-action@10857da14b6c2246d15402b3e69f777edcf8c12e # v1\.1\.9/u);
  assert.match(workflow, /prepare-plugin-build\.sh/u);
  assert.match(workflow, /build-dir: \$\{\{ steps\.plugin-check-build\.outputs\.plugin_directory \}\}/u);
  assert.match(workflow, /\.wp-env\.json \.wp-env\.override\.json/u);
  assert.match(workflow, /repo-token: ''/u);
});

test('real WordPress cells use a fixed smoke path and no configured command', () => {
  const job = workflow.slice(
    workflow.indexOf('\n  wordpress-integration:'),
    workflow.indexOf('\n  artifact:'),
  );
  const runner = readFileSync(new URL('../scripts/run-wordpress-integration.sh', import.meta.url), 'utf8');
  assert.match(job, /Run repository smoke test in real WordPress/u);
  assert.match(job, /run-wordpress-integration\.sh/u);
  assert.match(job, /config="\$\{GITHUB_WORKSPACE\}\/wp-env-integration\.json"/u);
  assert.match(job, /override_config="\$\{GITHUB_WORKSPACE\}\/wp-env-integration\.override\.json"/u);
  assert.match(job, /-e "\$\{override_config\}" \|\| -L "\$\{override_config\}"/u);
  assert.match(job, /WordPress integration requires a centrally generated root configuration/u);
  assert.match(runner, /start --update --runtime=docker --scripts=false --config=/u);
  assert.equal((runner.match(/^"\$\{wp_env\}" start --update --runtime=docker --scripts=false --config="\$\{config\}"$/gmu) ?? []).length, 1);
  assert.doesNotMatch(runner, /playground/iu);
  assert.equal((workflow.match(/run-wordpress-integration\.sh/gu) ?? []).length, 1);
  assert.equal((workflow.match(/\.portfolio-standard\/runtime\/wordpress\/node_modules\/\.bin\/wp-env/gu) ?? []).length, 1);
  assert.doesNotMatch(workflow, /wp-playground/iu);
  assert.doesNotMatch(job, /config="\$\{RUNNER_TEMP\}\/wp-env-integration\.json"/u);
  assert.doesNotMatch(job, /matrix\.(?:command|script|path)/u);

  assert.match(runner, /wp eval-file wp-content\/portfolio-integration-tests\/smoke\.php/u);
  assert.equal((runner.match(/^\s*"\$\{wp_env\}" destroy --force --scripts=false --config="\$\{config\}" \|\| true$/gmu) ?? []).length, 1);
  assert.doesNotMatch(runner, /(?:eval|bash -c).*\$\{/u);
});

test('integration and Plugin Check are credential-free artifact gates', () => {
  assert.equal((workflow.match(/permissions: \{\}/gu) || []).length, 2);
  assert.match(workflow, /needs: \[metadata, syntax, quality, project-checks, plugin-check, wordpress-integration\]/u);
});

test('repository dispatch keeps the complete non-PR CI matrix active', () => {
  assert.doesNotMatch(workflow, /^    if:.*github\.event_name/gmu);
  assert.equal((workflow.match(/^        if: \$\{\{ github\.event_name == 'pull_request' \|\| github\.event_name == 'workflow_dispatch' \}\}/gmu) || []).length, 3);
  assert.match(workflow, /Validate trusted Dependabot workflow dispatch/u);
  assert.match(workflow, /\.base\.sha == \$base and/u);
  assert.match(workflow, /\.head\.sha == \$head/u);
  assert.match(workflow, /needs: \[metadata, syntax, quality, project-checks, plugin-check, wordpress-integration\]/u);
});

test('wp-env is exact, locked, and carries the audited transitive overrides', () => {
  assert.equal(runtime.dependencies['@wordpress/env'], '11.16.0');
  assert.equal(runtime.overrides['body-parser'], '1.20.9');
  assert.equal(runtime.overrides['cross-spawn'], '7.1.2');
  assert.equal(runtime.overrides.express, '4.22.3');
  assert.equal(runtime.overrides['fast-xml-parser'], '5.12.1');
  assert.equal(runtime.overrides['fast-uri'], '3.1.9');
  assert.equal(runtime.overrides.glob, '14.0.7');
  assert.equal(runtime.overrides['js-yaml'], '4.3.2');
  assert.equal(runtime.overrides.minimatch, '11.0.10');
  assert.equal(runtime.overrides['proxy-addr'], '2.0.8');
  assert.equal(runtime.overrides.qs, '6.17.1');
  assert.equal(runtime.overrides.rimraf, '6.1.3');
  assert.equal(runtime.overrides['simple-git'], '4.0.2');
  assert.equal(runtime.overrides.ws, '8.23.1');
  assert.equal(runtime.overrides['isomorphic-git'], '1.38.8');
  assert.equal(lock.packages['node_modules/@simple-git/argv-parser'].version, '2.0.1');
  assert.equal(lock.packages['node_modules/@wordpress/env'].version, '11.16.0');
  assert.equal(lock.packages['node_modules/body-parser'].version, '1.20.9');
  assert.equal(lock.packages['node_modules/cross-spawn'].version, '7.1.2');
  assert.equal(lock.packages['node_modules/express'].version, '4.22.3');
  assert.equal(lock.packages['node_modules/fast-xml-parser'].version, '5.12.1');
  assert.equal(lock.packages['node_modules/fast-uri'].version, '3.1.9');
  assert.equal(lock.packages['node_modules/glob'].version, '14.0.7');
  assert.equal(lock.packages['node_modules/js-yaml'].version, '4.3.2');
  assert.equal(lock.packages['node_modules/minimatch'].version, '11.0.10');
  assert.equal(lock.packages['node_modules/proxy-addr'].version, '2.0.8');
  assert.equal(lock.packages['node_modules/qs'].version, '6.17.1');
  assert.equal(lock.packages['node_modules/rimraf'].version, '6.1.3');
  assert.equal(lock.packages['node_modules/simple-git'].version, '4.0.2');
  assert.equal(lock.packages['node_modules/ws'].version, '8.23.1');
  assert.equal(lock.packages['node_modules/@wp-playground/storage'].version, '3.1.53');
  assert.equal(lock.packages['node_modules/@wp-playground/storage'].dependencies['isomorphic-git'], '1.37.6');
  assert.equal(lock.packages['node_modules/isomorphic-git'].version, '1.38.8');
  assert.equal(lock.packages['node_modules/@wp-playground/storage/node_modules/isomorphic-git'], undefined);
  assert.equal(lock.packages['node_modules/http-cache-semantics'].version, '4.3.0');
  assert.match(lock.packages['node_modules/@wordpress/env'].integrity, /^sha512-/u);
  assert.match(workflow, /node \.\.\/\.\.\/scripts\/patch-wordpress-env\.mjs node_modules\/@wordpress\/env\/lib/u);

  for (const [path, dependency] of Object.entries(lock.packages)) {
    if (path === '') continue;
    assert.match(dependency.resolved, /^https:\/\/registry\.npmjs\.org\//u, path);
    assert.match(dependency.integrity, /^sha512-/u, path);
  }
});

test('the runtime audit remains a fail-closed central policy check', () => {
  const standards = readFileSync(new URL('../.github/workflows/standards-ci.yml', import.meta.url), 'utf8');
  assert.match(standards, /node scripts\/patch-wordpress-env\.mjs runtime\/wordpress\/node_modules\/@wordpress\/env\/lib/u);
  assert.match(standards, /node scripts\/audit-wordpress-runtime\.mjs/u);
  assert.doesNotMatch(standards, /npm audit --audit-level=moderate --prefix runtime\/wordpress/u);
});
