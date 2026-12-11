#!/usr/bin/env node

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCompatibilityBaseline } from './compatibility-policy.mjs';
import { validateProjectChecks } from './project-check-policy.mjs';
import { validateIntegrationPolicy } from './integration-check-policy.mjs';

const managedMarker = '# Managed by stuttter/.github fleet standards. Do not edit locally.';
const managedSkillPath = '.github/skills/code-review/SKILL.md';
const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function isUriReference(value) {
  if (typeof value !== 'string') return false;
  try {
    new URL(value, 'https://schema.invalid/');
    return true;
  } catch {
    return false;
  }
}

export function validateManifest(manifest, context = 'manifest') {
  const required = ['slug', 'main_file', 'risk', 'minimum_php', 'minimum_wordpress', 'tested_wordpress', 'wordpress_org', 'multisite'];
  const optional = ['$schema', 'wordpress_org_slug', 'release_branch', 'php_matrix'];
  const errors = [];

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return [`${context} must be an object.`];
  }

  for (const key of required) {
    if (!(key in manifest)) errors.push(`${context} is missing ${key}.`);
  }
  for (const key of Object.keys(manifest)) {
    if (![...required, ...optional].includes(key)) errors.push(`${context} has unsupported key ${key}.`);
  }
  if (typeof manifest.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.slug)) errors.push(`${context} slug is invalid.`);
  if ('wordpress_org_slug' in manifest && (typeof manifest.wordpress_org_slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.wordpress_org_slug))) errors.push(`${context} wordpress_org_slug is invalid.`);
  if ('$schema' in manifest && !isUriReference(manifest.$schema)) errors.push(`${context} $schema must be a URI reference.`);
  if (typeof manifest.main_file !== 'string' || !/^[^/]+\.php$/.test(manifest.main_file)) errors.push(`${context} main_file is invalid.`);
  if (!['standard', 'elevated', 'critical'].includes(manifest.risk)) errors.push(`${context} risk is invalid.`);
  for (const key of ['minimum_php', 'minimum_wordpress', 'tested_wordpress']) {
    if (typeof manifest[key] !== 'string' || !/^\d+\.\d+$/.test(manifest[key])) errors.push(`${context} ${key} is invalid.`);
  }
  for (const key of ['wordpress_org', 'multisite']) {
    if (typeof manifest[key] !== 'boolean') errors.push(`${context} ${key} must be boolean.`);
  }
  if ('wordpress_org_slug' in manifest && manifest.wordpress_org !== true) errors.push(`${context} wordpress_org_slug requires wordpress_org.`);
  if ('release_branch' in manifest && (typeof manifest.release_branch !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(manifest.release_branch))) errors.push(`${context} release_branch is invalid.`);
  if ('php_matrix' in manifest) {
    if (!Array.isArray(manifest.php_matrix) || manifest.php_matrix.length === 0 || new Set(manifest.php_matrix).size !== manifest.php_matrix.length || manifest.php_matrix.some((version) => typeof version !== 'string' || !/^\d+\.\d+$/.test(version))) {
      errors.push(`${context} php_matrix is invalid.`);
    } else {
      const sorted = [...manifest.php_matrix].sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
      if (!manifest.php_matrix.includes(manifest.minimum_php)) errors.push(`${context} php_matrix must include minimum_php.`);
      if (manifest.php_matrix[0] !== manifest.minimum_php) errors.push(`${context} php_matrix must begin with minimum_php.`);
      if (JSON.stringify(sorted) !== JSON.stringify(manifest.php_matrix)) errors.push(`${context} php_matrix must be ordered from oldest to newest.`);
    }
  }
  return errors;
}

export function loadInventory(path) {
  const inventory = JSON.parse(readFileSync(path, 'utf8'));
  const errors = [];
  const allowedRoot = new Set(['$schema', 'repositories']);

  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)) throw new Error('Portfolio inventory must be an object.');
  for (const key of Object.keys(inventory)) if (!allowedRoot.has(key)) errors.push(`Inventory has unsupported key ${key}.`);
  if ('$schema' in inventory && !isUriReference(inventory.$schema)) errors.push('Inventory $schema must be a URI reference.');
  if (!Array.isArray(inventory.repositories)) errors.push('Inventory repositories must be an array.');

  const seen = new Set();
  const wordpressOrgSlugs = new Map();
  for (const [index, item] of (inventory.repositories || []).entries()) {
    const context = `repositories[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${context} must be an object.`);
      continue;
    }
    for (const key of Object.keys(item)) if (!['repository', 'enabled', 'managed_paths', 'manifest', 'checks', 'integration', 'protection', 'dependency_policy', 'owner_policy', 'release_credentials', 'compatibility_exception'].includes(key)) errors.push(`${context} has unsupported key ${key}.`);
    if (typeof item.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(item.repository)) errors.push(`${context} repository is invalid.`);
    const repositoryIdentity = typeof item.repository === 'string' ? item.repository.toLowerCase() : item.repository;
    if (seen.has(repositoryIdentity)) errors.push(`${context} duplicates ${item.repository}.`);
    seen.add(repositoryIdentity);
    if (typeof item.enabled !== 'boolean') errors.push(`${context} enabled must be boolean.`);
    if ('owner_policy' in item && item.owner_policy !== 'jjj-maintainer') errors.push(`${context}.owner_policy is invalid.`);
    if (item.owner_policy === 'jjj-maintainer' && !/^JJJ\//u.test(item.repository || '')) errors.push(`${context}.owner_policy requires a JJJ-owned repository.`);
    if ('release_credentials' in item && !['stuttter-organization', 'repository'].includes(item.release_credentials)) errors.push(`${context}.release_credentials is invalid.`);
    if (item.release_credentials === 'repository' && item.owner_policy !== 'jjj-maintainer') errors.push(`${context}.release_credentials may use repository scope only for an explicit JJJ-owned exception.`);
    if (item.enabled === true && item.owner_policy === 'jjj-maintainer' && item.managed_paths?.includes('release') && item.manifest?.wordpress_org === true && item.release_credentials !== 'repository') errors.push(`${context}.release_credentials must use repository scope for an enabled JJJ-owned WordPress.org release target.`);
    if ('compatibility_exception' in item) {
      const exception = item.compatibility_exception;
      if (!exception || typeof exception !== 'object' || Array.isArray(exception)) {
        errors.push(`${context}.compatibility_exception must be an object.`);
      } else {
        for (const key of Object.keys(exception)) if (!['minimum_wordpress', 'reason'].includes(key)) errors.push(`${context}.compatibility_exception has unsupported key ${key}.`);
        if (typeof exception.minimum_wordpress !== 'string' || !/^\d+\.\d+$/u.test(exception.minimum_wordpress)) errors.push(`${context}.compatibility_exception.minimum_wordpress is invalid.`);
        if (typeof exception.reason !== 'string' || exception.reason.trim().length < 20) errors.push(`${context}.compatibility_exception.reason is too short.`);
      }
    }
    const managedPaths = ['ci', 'release', 'dependabot'];
    if (!Array.isArray(item.managed_paths) || new Set(item.managed_paths).size !== item.managed_paths.length || item.managed_paths.some((path) => !managedPaths.includes(path))) {
      errors.push(`${context} managed_paths is invalid.`);
    }
    if (item.managed_paths?.includes('release') && item.manifest?.wordpress_org !== true) errors.push(`${context} cannot manage a WordPress.org release caller when wordpress_org is false.`);
    if (item.manifest?.wordpress_org === true) {
      const wordpressOrgSlug = item.manifest.wordpress_org_slug ?? item.manifest.slug;
      if (typeof wordpressOrgSlug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(wordpressOrgSlug)) {
        const existingRepository = wordpressOrgSlugs.get(wordpressOrgSlug);
        if (existingRepository) errors.push(`${context}.manifest effective WordPress.org slug ${wordpressOrgSlug} duplicates ${existingRepository}.`);
        else wordpressOrgSlugs.set(wordpressOrgSlug, item.repository);
      }
    }
    if ('dependency_policy' in item) {
      const policy = item.dependency_policy;
      const allowed = new Set(['auto_merge', 'allow_minor', 'sync_pnpm_lock']);
      if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
        errors.push(`${context}.dependency_policy must be an object.`);
      } else {
        for (const key of Object.keys(policy)) if (!allowed.has(key)) errors.push(`${context}.dependency_policy has unsupported key ${key}.`);
        for (const key of allowed) if (typeof policy[key] !== 'boolean') errors.push(`${context}.dependency_policy.${key} must be boolean.`);
        if (policy.auto_merge === true && item.enabled === true && (!item.managed_paths?.includes('ci') || !item.managed_paths?.includes('dependabot'))) {
          errors.push(`${context}.dependency_policy.auto_merge requires fleet-managed CI and Dependabot configuration when the target is enabled.`);
        }
        if (policy.sync_pnpm_lock === true) {
          const nodeFiles = new Set(item.checks?.node?.files?.map(({ path }) => path) || []);
          if (typeof item.checks?.node?.pnpm !== 'string' || !nodeFiles.has('package-lock.json') || !nodeFiles.has('pnpm-lock.yaml')) {
            errors.push(`${context}.dependency_policy.sync_pnpm_lock requires the pinned pnpm toolchain and both centrally hashed lockfiles.`);
          }
        }
      }
    }
    errors.push(...validateIntegrationPolicy(item.integration, `${context}.integration`));
    errors.push(...validateManifest(item.manifest, `${context}.manifest`));
    errors.push(...validateCompatibilityBaseline(item, context));
    errors.push(...validateProjectChecks(item.checks, `${context}.checks`, item.manifest?.multisite === true));
    if ('protection' in item) {
      if (!item.protection || typeof item.protection !== 'object' || Array.isArray(item.protection)) {
        errors.push(`${context}.protection must be an object when declared.`);
      } else {
        for (const key of Object.keys(item.protection)) if (key !== 'extra_required_checks') errors.push(`${context}.protection has unsupported key ${key}.`);
        const extra = item.protection.extra_required_checks;
        if (!Array.isArray(extra) || new Set(extra).size !== extra.length || extra.some((check) => typeof check !== 'string' || check.length === 0 || /[\r\n]/u.test(check))) {
          errors.push(`${context}.protection.extra_required_checks is invalid.`);
        }
      }
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return inventory;
}

function render(template, values) {
  return template.replace(/{{([a-z_]+)}}/g, (_match, key) => {
    if (!(key in values)) throw new Error(`Template variable ${key} is not defined.`);
    return values[key];
  });
}

function comparableManifest(manifest) {
  return Object.fromEntries(Object.entries(manifest).filter(([key]) => key !== '$schema').sort(([left], [right]) => left.localeCompare(right)));
}

function manifestWithWordPressOrgSlugIntroduction(actual, expected, source) {
  if (source !== `${JSON.stringify(actual, null, 2)}\n`) return null;
  const actualComparable = comparableManifest(actual);
  const expectedComparable = comparableManifest(expected);
  if (!('wordpress_org_slug' in expectedComparable) || 'wordpress_org_slug' in actualComparable) return null;
  const { wordpress_org_slug: _wordpressOrgSlug, ...expectedWithoutWordPressOrgSlug } = expectedComparable;
  if (JSON.stringify(actualComparable) !== JSON.stringify(expectedWithoutWordPressOrgSlug)) return null;

  const introduced = {};
  for (const [key, value] of Object.entries(actual)) {
    introduced[key] = value;
    if (key === 'slug') introduced.wordpress_org_slug = expected.wordpress_org_slug;
  }
  return introduced;
}

function safeManagedPath(root, relativePath) {
  const canonicalRoot = realpathSync(root);
  const path = resolve(canonicalRoot, relativePath);
  const fromRoot = relative(canonicalRoot, path);

  if (fromRoot === '' || fromRoot === '..' || fromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(fromRoot)) {
    return { path, reason: 'managed path resolves outside the repository root' };
  }

  let current = canonicalRoot;
  for (const component of fromRoot.split(/[\\/]/)) {
    current = join(current, component);
    try {
      const status = lstatSync(current);
      if (status.isSymbolicLink()) {
        return { path, reason: `managed path contains symbolic link: ${relative(canonicalRoot, current)}` };
      }
      if (current !== path && !status.isDirectory()) {
        return { path, reason: `managed path parent is not a directory: ${relative(canonicalRoot, current)}` };
      }
      if (current === path && !status.isFile()) {
        return { path, reason: 'managed path exists but is not a regular file' };
      }
    } catch (error) {
      if (error.code === 'ENOENT') break;
      throw error;
    }
  }

  return { path, reason: null };
}

function writeManagedFile(root, relativePath, desired) {
  const initial = safeManagedPath(root, relativePath);
  if (initial.reason) throw new Error(`${relativePath}: ${initial.reason}.`);

  const parent = dirname(initial.path);
  mkdirSync(parent, { recursive: true });

  const verified = safeManagedPath(root, relativePath);
  if (verified.reason) {
    throw new Error(`${relativePath}: ${verified.reason}.`);
  }

  const temporaryDirectory = mkdtempSync(join(parent, '.fleet-sync-'));
  const temporaryPath = join(temporaryDirectory, 'managed-file');
  try {
    writeFileSync(temporaryPath, desired, { flag: 'wx' });
    renameSync(temporaryPath, verified.path);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export function desiredFiles(root, target, policyRef) {
  const { manifest } = target;
  const releaseBranch = manifest.release_branch || 'main';
  const phpMatrix = manifest.php_matrix || [manifest.minimum_php];
  const values = {
    policy_ref: policyRef,
    release_branch: releaseBranch,
    php_matrix_json: JSON.stringify(phpMatrix),
    quality_php_version: [...phpMatrix].sort((left, right) => left.localeCompare(right, undefined, { numeric: true })).at(-1),
  };
  const template = (name) => readFileSync(resolve(scriptRoot, 'fleet/templates', name), 'utf8');
  const files = new Map([
    ['.github/plugin-standard.json', `${JSON.stringify({ $schema: 'https://raw.githubusercontent.com/stuttter/.github/main/schema/plugin-standard.schema.json', ...manifest }, null, 2)}\n`],
  ]);
  if (target.enabled) files.set(managedSkillPath, readFileSync(resolve(scriptRoot, managedSkillPath), 'utf8'));
  const managed = new Set(target.managed_paths);
  const managesDependabotAutoMerge = target.enabled === true &&
    managed.has('ci') &&
    managed.has('dependabot') &&
    target.dependency_policy?.auto_merge === true;
  if (managed.has('ci')) files.set('.github/workflows/ci.yml', render(template('ci.yml'), values));
  if (managed.has('release')) files.set('.github/workflows/release.yml', render(template('release.yml'), values));
  if (managed.has('dependabot')) {
    const hasComposer = existsSync(resolve(root, 'composer.json'));
    const hasNpm = existsSync(resolve(root, 'package.json'));
    const suffix = hasComposer && hasNpm ? '-composer-npm' : hasComposer ? '-composer' : hasNpm ? '-npm' : '';
    files.set('.github/dependabot.yml', template(`dependabot${suffix}.yml`));
    if (managesDependabotAutoMerge) {
      files.set('.github/workflows/dependabot-automerge.yml', render(template('dependabot-automerge.yml'), values));
    }
  }
  return files;
}

export function synchronize({ root, target, policyRef, mode = 'audit' }) {
  if (!['audit', 'apply'].includes(mode)) throw new Error(`Unsupported mode: ${mode}.`);
  if (typeof policyRef !== 'string' || !/^[0-9a-f]{40}$/.test(policyRef)) throw new Error('policyRef must be the full commit SHA of the fleet policy checkout.');
  const changes = [];
  const conflicts = [];
  const removals = [];
  const writes = [];

  for (const [relativePath, desired] of desiredFiles(root, target, policyRef)) {
    const safety = safeManagedPath(root, relativePath);
    const { path } = safety;
    if (safety.reason) {
      conflicts.push({ path: relativePath, reason: safety.reason });
      continue;
    }
    if (!existsSync(path)) {
      changes.push({ path: relativePath, action: 'add' });
      writes.push({ relativePath, desired });
      continue;
    }

    const current = readFileSync(path, 'utf8');
    if (relativePath === '.github/plugin-standard.json') {
      let actual;
      try {
        actual = JSON.parse(current);
      } catch (error) {
        conflicts.push({ path: relativePath, reason: `invalid JSON: ${error.message}` });
        continue;
      }
      const errors = validateManifest(actual, relativePath);
      if (errors.length) {
        conflicts.push({ path: relativePath, reason: errors.join(' ') });
      } else if (JSON.stringify(comparableManifest(actual)) !== JSON.stringify(comparableManifest(target.manifest))) {
        const introduced = manifestWithWordPressOrgSlugIntroduction(actual, target.manifest, current);
        if (introduced) {
          changes.push({ path: relativePath, action: 'update' });
          writes.push({ relativePath, desired: `${JSON.stringify(introduced, null, 2)}\n` });
        } else {
          conflicts.push({ path: relativePath, reason: 'repository manifest differs from the portfolio inventory; reconcile it deliberately' });
        }
      }
      continue;
    }

    if (current === desired) continue;
    const hasManagedMarker = relativePath === managedSkillPath
      ? current.startsWith(`---\n${managedMarker}\n`)
      : current.startsWith(`${managedMarker}\n`);
    if (!hasManagedMarker) {
      conflicts.push({ path: relativePath, reason: 'existing repository-owned file has no fleet-managed marker' });
      continue;
    }
    changes.push({ path: relativePath, action: 'update' });
    writes.push({ relativePath, desired });
  }

  const managesDependabotAutoMerge = target.enabled === true &&
    target.managed_paths.includes('ci') &&
    target.managed_paths.includes('dependabot') &&
    target.dependency_policy?.auto_merge === true;
  if (!managesDependabotAutoMerge) {
    const relativePath = '.github/workflows/dependabot-automerge.yml';
    const safety = safeManagedPath(root, relativePath);
    if (safety.reason) {
      conflicts.push({ path: relativePath, reason: safety.reason });
    } else if (existsSync(safety.path)) {
      const current = readFileSync(safety.path, 'utf8');
      if (current.startsWith(`${managedMarker}\n`)) {
        changes.push({ path: relativePath, action: 'remove' });
        removals.push(relativePath);
      }
    }
  }

  if (mode === 'apply' && conflicts.length === 0) {
    for (const { relativePath, desired } of writes) {
      writeManagedFile(root, relativePath, desired);
    }
    for (const relativePath of removals) {
      const safety = safeManagedPath(root, relativePath);
      if (safety.reason) throw new Error(`${relativePath}: ${safety.reason}.`);
      const current = readFileSync(safety.path, 'utf8');
      if (!current.startsWith(`${managedMarker}\n`)) throw new Error(`${relativePath}: retired workflow has no fleet-managed marker.`);
      rmSync(safety.path);
    }
  }

  return { repository: target.repository, mode, changes, conflicts, clean: changes.length === 0 && conflicts.length === 0 };
}

function parseArguments(argv) {
  const options = { mode: 'audit', inventory: resolve(scriptRoot, 'portfolio/plugins.json') };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!['--mode', '--inventory', '--repository', '--repo-dir', '--policy-ref'].includes(argument)) throw new Error(`Unknown argument: ${argument}.`);
    if (!argv[index + 1]) throw new Error(`${argument} requires a value.`);
    options[argument.slice(2).replace('-', '_')] = argv[index + 1];
    index += 1;
  }
  if (!options.repository || !options.repo_dir || !options.policy_ref) throw new Error('--repository, --repo-dir, and --policy-ref are required.');
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const inventory = loadInventory(resolve(options.inventory));
    const target = inventory.repositories.find((item) => item.repository === options.repository && item.enabled);
    if (!target) throw new Error(`${options.repository} is not an enabled portfolio target.`);
    const result = synchronize({ root: resolve(options.repo_dir), target, policyRef: options.policy_ref, mode: options.mode });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.conflicts.length ? 2 : options.mode === 'audit' && result.changes.length ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
