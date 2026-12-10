#!/usr/bin/env node

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requiredCheckContexts } from './provision-repository-settings.mjs';
import { loadInventory } from './sync-plugin-standards.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function resolveOptionalDependabotPolicy(inventory, repository) {
  const targets = inventory.repositories.filter((target) => target.repository === repository);
  if (targets.length !== 1) throw new Error(`${repository} must have exactly one portfolio inventory entry.`);

  const target = targets[0];
  if (
    target.enabled !== true ||
    !target.managed_paths.includes('ci') ||
    !target.managed_paths.includes('dependabot') ||
    target.dependency_policy?.auto_merge !== true
  ) {
    return null;
  }

  return {
    schema_version: 1,
    repository,
    release_branch: target.manifest.release_branch || 'main',
    policy: {
      allow_minor: target.dependency_policy.allow_minor,
      sync_pnpm_lock: target.dependency_policy.sync_pnpm_lock,
    },
    required_checks: requiredCheckContexts(target),
  };
}

export function resolveDependabotPolicy(inventory, repository) {
  const policy = resolveOptionalDependabotPolicy(inventory, repository);
  if (!policy) throw new Error(`${repository} is not enrolled in guarded Dependabot auto-merge.`);
  return policy;
}

function parseArguments(argumentsList) {
  if (
    ![2, 3].includes(argumentsList.length) ||
    argumentsList[0] !== '--repository' ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(argumentsList[1]) ||
    (argumentsList.length === 3 && argumentsList[2] !== '--allow-unenrolled')
  ) {
    throw new Error('Usage: dependabot-policy.mjs --repository OWNER/REPOSITORY [--allow-unenrolled]');
  }
  return { allowUnenrolled: argumentsList.length === 3, repository: argumentsList[1] };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { allowUnenrolled, repository } = parseArguments(process.argv.slice(2));
    const inventory = loadInventory(resolve(repositoryRoot, 'portfolio/plugins.json'));
    const policy = resolveOptionalDependabotPolicy(inventory, repository);
    if (!policy && !allowUnenrolled) throw new Error(`${repository} is not enrolled in guarded Dependabot auto-merge.`);
    process.stdout.write(`${JSON.stringify(policy ?? { schema_version: 1, repository, enrolled: false }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
