#!/usr/bin/env node

import { isDeepStrictEqual, TextDecoder } from 'node:util';
import {
	readFileSync,
	readdirSync,
	lstatSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const standardRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PROTECTED_PATHS = [
	'.github/',
	'AGENTS.md',
	'SECURITY.md',
	'scripts/',
	'phpunit.xml',
	'phpcs.xml',
	'phpstan.neon',
];

const ALLOWED_FILES = {
	composer: new Set(['composer.json', 'composer.lock']),
	npm: new Set(['package.json', 'package-lock.json']),
};

const PNPM_LOCKFILE = 'pnpm-lock.yaml';

function plainObject(value) {
	return value !== null && typeof value === 'object' && ! Array.isArray(value);
}

function hasOnlyKeys(value, keys) {
	return plainObject(value) && Object.keys(value).every((key) => keys.has(key));
}

function cloneWithout(object, keys) {
	const copy = structuredClone(object);
	for (const key of keys) {
		delete copy[key];
	}
	return copy;
}

function readJson(root, path, errors) {
	try {
		const status = lstatSync(join(root, path));
		if (! status.isFile() || status.isSymbolicLink()) {
			errors.push({ code: 'unsafe_required_path', path, message: `${path} must be a regular file and cannot be a symbolic link.` });
			return null;
		}
		const value = JSON.parse(readFileSync(join(root, path), 'utf8'));
		if (! plainObject(value)) {
			throw new Error('top-level value must be an object');
		}
		return value;
	} catch (error) {
		errors.push({ code: 'invalid_json', path, message: `${path}: ${error.message}` });
		return null;
	}
}

function readText(root, path, errors) {
	try {
		const status = lstatSync(join(root, path));
		if (! status.isFile() || status.isSymbolicLink()) {
			errors.push({ code: 'unsafe_required_path', path, message: `${path} must be a regular file and cannot be a symbolic link.` });
			return null;
		}
		return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(join(root, path)));
	} catch (error) {
		errors.push({ code: 'invalid_lockfile', path, message: `${path}: ${error.message}` });
		return null;
	}
}

function inventory(root) {
	const entries = new Map();

	function visit(directory) {
		for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (directory === root && entry.name === '.git') {
				continue;
			}

			const absolute = join(directory, entry.name);
			const path = relative(root, absolute).split(sep).join('/');
			const stat = lstatSync(absolute);

			if (stat.isSymbolicLink()) {
				entries.set(path, { type: 'symlink' });
			} else if (stat.isDirectory()) {
				entries.set(path, { type: 'directory' });
				visit(absolute);
			} else if (stat.isFile()) {
				entries.set(path, { type: 'file', body: readFileSync(absolute), executable: Boolean(stat.mode & 0o111) });
			} else {
				entries.set(path, { type: 'special' });
			}
		}
	}

	visit(root);
	return entries;
}

function changedPaths(base, head) {
	const paths = [...new Set([...base.keys(), ...head.keys()])].sort();
	return paths.filter((path) => {
		const before = base.get(path);
		const after = head.get(path);
		if (! before || ! after || before.type !== after.type) {
			return true;
		}
		return before.type === 'file' && (before.executable !== after.executable || ! before.body.equals(after.body));
	});
}

function parseVersion(value) {
	if (typeof value !== 'string') return null;
	const match = value.match(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
	return match ? match.slice(1).map(Number) : null;
}

function versionLevel(from, to) {
	const oldVersion = parseVersion(from);
	const newVersion = parseVersion(to);
	if (! oldVersion || ! newVersion) {
		return null;
	}
	if (newVersion[0] !== oldVersion[0]) {
		return newVersion[0] > oldVersion[0] ? 'major' : 'downgrade';
	}
	if (newVersion[1] !== oldVersion[1]) {
		return newVersion[1] > oldVersion[1] ? 'minor' : 'downgrade';
	}
	if (newVersion[2] !== oldVersion[2]) {
		return newVersion[2] > oldVersion[2] ? 'patch' : 'downgrade';
	}
	return 'same';
}

function safeSpecifierClause(specifier, concrete) {
	const wildcard = specifier.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.\*$/);
	if (wildcard && concrete) {
		return concrete[0] === Number(wildcard[1]) && concrete[1] === Number(wildcard[2]);
	}
	const match = specifier.match(/^([~^]?)(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/);
	if (! match || ! concrete) return null;
	const [, operator, major, minor, patch] = match;
	const requested = [Number(major), Number(minor), Number(patch ?? 0)];
	if (concrete[0] !== requested[0]) return false;
	if (! operator && patch === undefined) return false;
	if (! operator) return concrete[1] === requested[1] && concrete[2] === requested[2];
	if (operator === '~') {
		return concrete[1] === requested[1] && (patch === undefined || concrete[2] >= requested[2]);
	}
	if (requested[0] > 0) {
		return concrete[1] > requested[1] || (concrete[1] === requested[1] && concrete[2] >= requested[2]);
	}
	if (requested[1] > 0 || patch === undefined) {
		return concrete[1] === requested[1] && (patch === undefined || concrete[2] >= requested[2]);
	}
	return concrete[1] === 0 && concrete[2] === requested[2];
}

function safeSpecifier(specifier, version) {
	if (typeof specifier !== 'string') return false;
	const concrete = parseVersion(version);
	const separator = ' || ';
	const clauses = specifier.includes('||') ? specifier.split(separator) : [specifier];
	if (! concrete || clauses.some((clause) => clause === '')) return false;
	const matches = clauses.map((clause) => safeSpecifierClause(clause, concrete));
	return matches.every((match) => match !== null) && matches.some(Boolean);
}

function safeChangedSpecifier(specifier, version) {
	return typeof specifier === 'string'
		&& ! specifier.includes('||')
		&& safeSpecifier(specifier, version);
}

function policyResult(policy, errors) {
	if (! plainObject(policy)) {
		errors.push({ code: 'invalid_policy', message: 'Policy must be an object.' });
		return { allow_minor: false, sync_pnpm_lock: false };
	}
	const accepted = new Set(['allow_minor', 'sync_pnpm_lock']);
	const unknown = Object.keys(policy).filter((key) => ! accepted.has(key));
	if (unknown.length
		|| ('allow_minor' in policy && typeof policy.allow_minor !== 'boolean')
		|| ('sync_pnpm_lock' in policy && typeof policy.sync_pnpm_lock !== 'boolean')) {
		errors.push({ code: 'invalid_policy', message: 'Policy accepts only boolean allow_minor and sync_pnpm_lock properties.' });
	}
	return {
		allow_minor: policy.allow_minor === true,
		sync_pnpm_lock: policy.sync_pnpm_lock === true,
	};
}

function recordUpdate(name, before, after, direct, policy, updates, errors) {
	const level = versionLevel(before, after);
	updates.push({ name, from: before, to: after, level: level ?? 'unclassified', direct });
	if (! level || level === 'major' || level === 'downgrade' || level === 'same' || (level === 'minor' && ! policy.allow_minor)) {
		errors.push({
			code: 'disallowed_version_change',
			dependency: name,
			message: `Cannot authorize ${name} ${before} -> ${after} under this policy.`,
		});
	}
}

function packageMap(packages, field, errors) {
	if (! Array.isArray(packages)) {
		errors.push({ code: 'invalid_lockfile', message: `${field} must be an array.` });
		return new Map();
	}
	const map = new Map();
	for (const record of packages) {
		if (! plainObject(record) || typeof record.name !== 'string' || typeof record.version !== 'string' || map.has(record.name)) {
			errors.push({ code: 'invalid_lockfile', message: `${field} contains a malformed or duplicate package record.` });
			continue;
		}
		map.set(record.name, record);
	}
	return map;
}

function composerReachable(manifest, devPackages, errors) {
	const platform = /^(?:php(?:-64bit|-ipv6|-zts|-debug)?|hhvm|ext-[A-Za-z0-9_.-]+|lib-[A-Za-z0-9_.-]+|composer(?:-plugin-api|-runtime-api)?)$/;
	const queue = Object.keys(manifest['require-dev'] ?? {}).filter((name) => ! platform.test(name));
	const reachable = new Set();
	while (queue.length) {
		const name = queue.shift();
		if (reachable.has(name)) continue;
		const record = devPackages.get(name);
		if (! record) {
			errors.push({ code: 'unresolved_direct_dependency', dependency: name, message: `Direct development dependency ${name} is absent from packages-dev.` });
			continue;
		}
		reachable.add(name);
		for (const child of Object.keys(record.require ?? {})) {
			if (! platform.test(child) && devPackages.has(child)) queue.push(child);
		}
	}
	for (const name of devPackages.keys()) {
		if (! reachable.has(name)) {
			errors.push({ code: 'unreachable_lock_entry', dependency: name, message: `packages-dev entry ${name} is not reachable from require-dev.` });
		}
	}
}

function canonicalComposerDistribution(record) {
	if (! plainObject(record)) return null;
	const url = record.dist?.url;
	const reference = record.dist?.reference;
	const match = typeof url === 'string'
		? url.match(/^https:\/\/api\.github\.com\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/zipball\/([0-9a-f]{40})$/)
		: null;
	if (! hasOnlyKeys(record.dist, new Set(['type', 'url', 'reference', 'shasum']))
		|| record.dist.type !== 'zip'
		|| ! match
		|| url !== `https://api.github.com/repos/${match[1]}/zipball/${match[2]}`
		|| typeof reference !== 'string'
		|| match[2].toLowerCase() !== reference.toLowerCase()
		|| (record.dist.shasum !== undefined && ! /^(?:|[0-9a-f]{40})$/i.test(record.dist.shasum))) {
		return null;
	}
	return { repository: `/${match[1].toLowerCase()}`, reference };
}

function canonicalComposerSource(record) {
	if (! plainObject(record)) return null;
	const url = record.source?.url;
	const match = typeof url === 'string'
		? url.match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(\.git)?$/)
		: null;
	if (! hasOnlyKeys(record.source, new Set(['type', 'url', 'reference']))
		|| record.source.type !== 'git'
		|| ! match
		|| url !== `https://github.com/${match[1]}${match[2] ?? ''}`) {
		return null;
	}
	return { repository: `/${match[1].toLowerCase()}`, reference: record.source.reference };
}

function validComposerSource(record) {
	const distribution = canonicalComposerDistribution(record);
	if (! distribution || Object.hasOwn(record, 'transport-options')) return false;
	if (record.source === undefined) return true;
	const source = canonicalComposerSource(record);
	return source !== null
		&& source.reference === distribution.reference
		&& source.repository === distribution.repository;
}

function composerRepository(record) {
	return canonicalComposerSource(record)?.repository
		?? canonicalComposerDistribution(record)?.repository
		?? null;
}

function classifyComposer(baseRoot, headRoot, policy, updates, errors) {
	const beforeManifest = readJson(baseRoot, 'composer.json', errors);
	const afterManifest = readJson(headRoot, 'composer.json', errors);
	const beforeLock = readJson(baseRoot, 'composer.lock', errors);
	const afterLock = readJson(headRoot, 'composer.lock', errors);
	if (! beforeManifest || ! afterManifest || ! beforeLock || ! afterLock) return;

	if (! plainObject(beforeManifest['require-dev']) || ! plainObject(afterManifest['require-dev'])) {
		errors.push({ code: 'invalid_manifest', message: 'composer.json must contain a require-dev object.' });
		return;
	}
	if (! isDeepStrictEqual(cloneWithout(beforeManifest, ['require-dev']), cloneWithout(afterManifest, ['require-dev']))) {
		errors.push({ code: 'unexpected_manifest_change', message: 'composer.json changed outside require-dev.' });
	}
	const beforeDirect = Object.keys(beforeManifest['require-dev']).sort();
	const afterDirect = Object.keys(afterManifest['require-dev']).sort();
	if (! isDeepStrictEqual(beforeDirect, afterDirect)) {
		errors.push({ code: 'direct_dependency_set_changed', message: 'Direct development dependencies were added or removed.' });
	}

	const beforeProd = packageMap(beforeLock.packages, 'packages', errors);
	const afterProd = packageMap(afterLock.packages, 'packages', errors);
	if (! isDeepStrictEqual([...beforeProd], [...afterProd])) {
		errors.push({ code: 'production_lock_changed', message: 'Composer production packages changed.' });
	}
	const beforeDev = packageMap(beforeLock['packages-dev'], 'packages-dev', errors);
	const afterDev = packageMap(afterLock['packages-dev'], 'packages-dev', errors);
	if (! isDeepStrictEqual([...beforeDev.keys()].sort(), [...afterDev.keys()].sort())) {
		errors.push({ code: 'dependency_graph_changed', message: 'Composer development package membership changed.' });
	}
	for (const name of afterDev.keys()) {
		if (afterProd.has(name)) {
			errors.push({ code: 'dev_to_production', dependency: name, message: `${name} appears in both production and development lock sections.` });
		}
	}

	const ignoredLockKeys = ['content-hash', 'packages-dev'];
	if (! isDeepStrictEqual(cloneWithout(beforeLock, ignoredLockKeys), cloneWithout(afterLock, ignoredLockKeys))) {
		errors.push({ code: 'unexpected_lockfile_change', message: 'composer.lock changed outside content-hash and packages-dev.' });
	}
	for (const lock of [beforeLock, afterLock]) {
		if (typeof lock['content-hash'] !== 'string' || ! /^[0-9a-f]{32}$/.test(lock['content-hash'])) {
			errors.push({ code: 'invalid_lockfile', message: 'composer.lock content-hash must be 32 lowercase hexadecimal characters.' });
		}
	}
	if (isDeepStrictEqual(beforeManifest, afterManifest) && beforeLock['content-hash'] !== afterLock['content-hash']) {
		errors.push({ code: 'unexpected_lockfile_change', message: 'Composer content-hash changed without a manifest change.' });
	}

	composerReachable(beforeManifest, beforeDev, errors);
	composerReachable(afterManifest, afterDev, errors);
	for (const name of beforeDirect) {
		const before = beforeDev.get(name);
		const after = afterDev.get(name);
		if (! before || ! after) continue;
		if (before.version !== after.version) {
			recordUpdate(name, before.version, after.version, true, policy, updates, errors);
		}
		const oldSpecifier = beforeManifest['require-dev'][name];
		const newSpecifier = afterManifest['require-dev'][name];
		if (oldSpecifier !== newSpecifier && before.version === after.version) {
			errors.push({ code: 'specifier_without_update', dependency: name, message: `${name} changed its constraint without changing its locked version.` });
		}
		if (oldSpecifier !== newSpecifier && ! safeChangedSpecifier(newSpecifier, after.version)) {
			errors.push({ code: 'unsafe_dependency_source', dependency: name, message: `${name} changed to an unsupported or mismatched source constraint.` });
		}
		if (! safeSpecifier(newSpecifier, after.version)) {
			errors.push({ code: 'constraint_mismatch', dependency: name, message: `${name} locked version ${after.version} does not satisfy its resulting development constraint.` });
		}
	}
	for (const [name, before] of beforeDev) {
		const after = afterDev.get(name);
		if (! after || before.version !== after.version) continue;
		if (! isDeepStrictEqual(before, after)) {
			errors.push({ code: 'unexpected_lock_record_change', dependency: name, message: `${name} changed without a version change.` });
		}
	}
	for (const [name, after] of afterDev) {
		const before = beforeDev.get(name);
		if ((! before || before.version !== after.version) && (! validComposerSource(after) || composerRepository(before) !== composerRepository(after))) {
			errors.push({ code: 'unsafe_dependency_source', dependency: name, message: `Updated dependency ${name} lacks canonical Composer source and distribution provenance.` });
		}
		if ((! before || before.version !== after.version) && after.type === 'composer-plugin') {
			errors.push({ code: 'dependency_executes_install_code', dependency: name, message: `Updated dependency ${name} is a Composer plugin.` });
		}
	}
	for (const [name, before] of beforeDev) {
		const after = afterDev.get(name);
		if (after && before.version !== after.version && ! beforeDirect.includes(name)) {
			recordUpdate(name, before.version, after.version, false, policy, updates, errors);
		}
	}
	if (updates.length === 0) {
		errors.push({ code: 'no_version_update', message: 'No existing Composer development dependency version changed.' });
	}
}

function npmPackageName(path) {
	const marker = 'node_modules/';
	const index = path.lastIndexOf(marker);
	return index === -1 ? null : path.slice(index + marker.length);
}

function npmRecordName(path, record) {
	return typeof record?.name === 'string' ? record.name : npmPackageName(path);
}

function resolveNpmDependency(packages, parentPath, name) {
	let directory = parentPath;
	while (true) {
		const candidate = directory ? `${directory}/node_modules/${name}` : `node_modules/${name}`;
		if (packages.has(candidate)) return candidate;
		if (! directory) return null;
		const marker = directory.lastIndexOf('/node_modules/');
		directory = marker === -1 ? '' : directory.slice(0, marker);
	}
}

function npmReachable(packages, direct, errors) {
	const queue = direct.map((name) => resolveNpmDependency(packages, '', name));
	const reachable = new Set(['']);
	for (let index = 0; index < queue.length; index++) {
		const path = queue[index];
		if (! path || reachable.has(path)) continue;
		const record = packages.get(path);
		if (! record) continue;
		reachable.add(path);
		for (const name of Object.keys({ ...(record.dependencies ?? {}), ...(record.optionalDependencies ?? {}), ...(record.peerDependencies ?? {}) })) {
			const child = resolveNpmDependency(packages, path, name);
			if (child && ! reachable.has(child)) queue.push(child);
		}
	}
	for (const name of direct) {
		if (! resolveNpmDependency(packages, '', name)) {
			errors.push({ code: 'unresolved_direct_dependency', dependency: name, message: `Direct development dependency ${name} is absent from package-lock.json.` });
		}
	}
	for (const path of packages.keys()) {
		if (path && ! reachable.has(path)) {
			errors.push({ code: 'unreachable_lock_entry', dependency: npmPackageName(path), message: `${path} is not reachable from devDependencies.` });
		}
	}
}

function npmPackageMap(lock, errors) {
	if (lock.lockfileVersion !== 3 || ! plainObject(lock.packages)) {
		errors.push({ code: 'invalid_lockfile', message: 'package-lock.json must use lockfileVersion 3 and contain packages.' });
		return new Map();
	}
	return new Map(Object.entries(lock.packages).sort(([a], [b]) => a.localeCompare(b)));
}

function validSha512Integrity(value) {
	if (typeof value !== 'string' || ! value.startsWith('sha512-')) return false;
	const digest = value.slice(7);
	try {
		const decoded = Buffer.from(digest, 'base64');
		return decoded.length === 64 && decoded.toString('base64') === digest;
	} catch {
		return false;
	}
}

function validNpmSource(name, version, resolved) {
	try {
		const url = new URL(resolved);
		const packagePath = `/${name}/-/${name.split('/').at(-1)}-${version}.tgz`;
		return url.protocol === 'https:'
			&& url.hostname === 'registry.npmjs.org'
			&& decodeURIComponent(url.pathname) === packagePath
			&& url.username === ''
			&& url.password === ''
			&& url.search === ''
			&& url.hash === '';
	} catch {
		return false;
	}
}

function replaceLiteral(source, before, after) {
	const parts = source.split(before);
	return { source: parts.join(after), count: parts.length - 1 };
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function pnpmIdentityPattern(identity) {
	return new RegExp(`(^|[\\s('"])${escapeRegExp(identity)}(?=[:()\\s'"]|$)`, 'gmu');
}

function pnpmReferencePattern(name, version) {
	const keys = [name, `'${name}'`, `\"${name}\"`].map(escapeRegExp).join('|');
	return new RegExp(`^([ \\t]*(?:${keys}):[ \\t]+)${escapeRegExp(version)}(?=$|[ \\t(])`, 'gmu');
}

function replacePattern(source, pattern, replacement) {
	let count = 0;
	return {
		source: source.replace(pattern, (...matches) => {
			count += 1;
			return replacement(...matches);
		}),
		count,
	};
}

function patternCount(source, pattern) {
	return Array.from(source.matchAll(pattern)).length;
}

function pnpmSection(source, name, errors) {
	const marker = `${name}:\n`;
	const start = source.indexOf(marker);
	if (start === -1) {
		errors.push({ code: 'invalid_lockfile', path: PNPM_LOCKFILE, message: `pnpm-lock.yaml must contain exactly one ${name} section.` });
		return null;
	}
	if (source.indexOf(marker, start + marker.length) !== -1) {
		errors.push({ code: 'invalid_lockfile', path: PNPM_LOCKFILE, message: `pnpm-lock.yaml must contain exactly one ${name} section.` });
		return null;
	}
	const bodyStart = start + marker.length;
	const nextSection = /^\S[^\n]*:\s*$/gmu;
	nextSection.lastIndex = bodyStart;
	const match = nextSection.exec(source);
	return {
		before: source.slice(0, bodyStart),
		body: source.slice(bodyStart, match?.index ?? source.length),
		after: source.slice(match?.index ?? source.length),
	};
}

function replacePnpmSection(source, name, transform, errors) {
	const section = pnpmSection(source, name, errors);
	if (section === null) return { source, count: 0 };
	const result = transform(section.body);
	return { source: `${section.before}${result.source}${section.after}`, count: result.count };
}

function expectedPnpmLock(beforeLock, changes, errors) {
	const topLevelLines = beforeLock.split('\n').filter((line) => line !== '' && ! /^[ \t]/u.test(line));
	const supportedTopLevelLines = [
		"lockfileVersion: '9.0'",
		'settings:',
		'importers:',
		'packages:',
		'snapshots:',
	];
	if (! isDeepStrictEqual(topLevelLines, supportedTopLevelLines)) {
		errors.push({ code: 'pnpm_lock_unsupported_section', path: PNPM_LOCKFILE, message: 'pnpm-lock.yaml must use the exact supported canonical top-level layout without overrides, patches, aliases, tags, directives, or additional sections.' });
		return null;
	}

	let expected = beforeLock;
	const identities = new Set();
	for (const change of changes.sort((a, b) => `${a.name}@${a.from}`.localeCompare(`${b.name}@${b.from}`))) {
		const identity = `${change.name}@${change.from}`;
		if (identities.has(identity)) {
			errors.push({ code: 'pnpm_lock_ambiguous_update', dependency: change.name, message: `pnpm synchronization cannot safely classify duplicate ${identity} records.` });
			continue;
		}
		identities.add(identity);

		const targetIdentity = `${change.name}@${change.to}`;
		const packages = pnpmSection(expected, 'packages', errors);
		const snapshots = pnpmSection(expected, 'snapshots', errors);
		if (packages === null || snapshots === null) return null;
		if (patternCount(packages.body, pnpmIdentityPattern(targetIdentity)) > 0
			|| patternCount(snapshots.body, pnpmIdentityPattern(targetIdentity)) > 0) {
			errors.push({ code: 'pnpm_lock_ambiguous_update', dependency: change.name, message: `pnpm-lock.yaml already contains ${targetIdentity}.` });
			continue;
		}

		const packageIdentity = replacePnpmSection(expected, 'packages', (body) => replacePattern(body, pnpmIdentityPattern(identity), (match, boundary) => `${boundary}${targetIdentity}`), errors);
		expected = packageIdentity.source;
		const snapshotIdentity = replacePnpmSection(expected, 'snapshots', (body) => replacePattern(body, pnpmIdentityPattern(identity), (match, boundary) => `${boundary}${targetIdentity}`), errors);
		expected = snapshotIdentity.source;
		if (packageIdentity.count !== 1 || snapshotIdentity.count === 0) {
			errors.push({ code: 'pnpm_lock_missing_dependency', dependency: change.name, message: `pnpm-lock.yaml does not contain ${identity}.` });
			continue;
		}

		const referenceResult = replacePnpmSection(expected, 'snapshots', (body) => replacePattern(body, pnpmReferencePattern(change.name, change.from), (match, prefix) => `${prefix}${change.to}`), errors);
		expected = referenceResult.source;
		const referenceCount = referenceResult.count;
		if (referenceCount === 0) {
			errors.push({ code: 'pnpm_lock_missing_reference', dependency: change.name, message: `pnpm-lock.yaml does not reference ${change.name} ${change.from}.` });
		}
		if (patternCount(expected, pnpmIdentityPattern(identity)) > 0) {
			errors.push({ code: 'pnpm_lock_stale_identity', dependency: change.name, message: `pnpm-lock.yaml retains ${identity} outside the synchronized package and snapshot records.` });
		}
		if (patternCount(expected, pnpmReferencePattern(change.name, change.from)) > 0) {
			errors.push({ code: 'pnpm_lock_stale_reference', dependency: change.name, message: `pnpm-lock.yaml retains a ${change.name} ${change.from} reference outside synchronized snapshot dependencies.` });
		}

		if (! validSha512Integrity(change.beforeIntegrity) || ! validSha512Integrity(change.afterIntegrity)) {
			errors.push({ code: 'invalid_lockfile', dependency: change.name, message: `npm integrity values for ${change.name} must both be SHA-512 digests before pnpm synchronization.` });
			continue;
		}
		if (change.beforeIntegrity === change.afterIntegrity) {
			errors.push({ code: 'pnpm_lock_reused_integrity', dependency: change.name, message: `Updated dependency ${change.name} must use a new SHA-512 integrity value.` });
			continue;
		}
		const integrityResult = replacePnpmSection(expected, 'packages', (body) => replaceLiteral(body, change.beforeIntegrity, change.afterIntegrity), errors);
		if (integrityResult.count !== 1) {
			errors.push({ code: 'pnpm_lock_ambiguous_integrity', dependency: change.name, message: `pnpm-lock.yaml must contain exactly one prior integrity value for ${change.name}.` });
			continue;
		}
		expected = integrityResult.source;
	}
	return expected;
}

function validatePnpmSynchronization(baseRoot, headRoot, beforePackages, afterPackages, updates, errors) {
	const beforeLock = readText(baseRoot, PNPM_LOCKFILE, errors);
	const afterLock = readText(headRoot, PNPM_LOCKFILE, errors);
	if (beforeLock === null || afterLock === null) return;
	for (const lock of [beforeLock, afterLock]) {
		if (/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029\uFEFF]/u.test(lock)) {
			errors.push({ code: 'pnpm_lock_noncanonical_character', path: PNPM_LOCKFILE, message: 'pnpm-lock.yaml must use LF line endings and cannot contain control characters, byte-order marks, or alternate YAML line separators.' });
			return;
		}
	}
	for (const update of updates.filter(({ direct }) => direct)) {
		errors.push({ code: 'pnpm_direct_update_unsupported', dependency: update.name, message: `Direct dependency ${update.name} requires a separate manifest-aware pnpm review.` });
	}
	if (updates.some(({ direct }) => direct)) return;

	const changes = [];
	for (const [path, before] of beforePackages) {
		if (! path) continue;
		const after = afterPackages.get(path);
		if (! after || before.version === after.version) continue;
		if (! isDeepStrictEqual(
			cloneWithout(before, ['version', 'resolved', 'integrity', 'license']),
			cloneWithout(after, ['version', 'resolved', 'integrity', 'license']),
		)) {
			errors.push({ code: 'pnpm_lock_unmapped_record_change', dependency: npmPackageName(path), message: `${path} changed fields that cannot be mapped exactly into pnpm-lock.yaml.` });
		}
		changes.push({
			name: npmPackageName(path),
			from: before.version,
			to: after.version,
			beforeIntegrity: before.integrity,
			afterIntegrity: after.integrity,
		});
	}
	for (const change of changes) {
		const priorVersionRemains = Array.from(afterPackages.entries()).some(([path, record]) => path
			&& npmRecordName(path, record) === change.name
			&& record.version === change.from);
		if (priorVersionRemains) {
			errors.push({ code: 'pnpm_lock_partial_update', dependency: change.name, message: `pnpm synchronization cannot replace ${change.name}@${change.from} while that npm version remains in the updated graph.` });
		}
	}
	const expected = expectedPnpmLock(beforeLock, changes, errors);
	if (expected !== null && expected !== afterLock) {
		errors.push({ code: 'pnpm_lock_mismatch', path: PNPM_LOCKFILE, message: 'pnpm-lock.yaml is not the exact synchronized form of the npm dependency update.' });
	}
}

function classifyNpm(baseRoot, headRoot, policy, updates, errors) {
	const beforeManifest = readJson(baseRoot, 'package.json', errors);
	const afterManifest = readJson(headRoot, 'package.json', errors);
	const beforeLock = readJson(baseRoot, 'package-lock.json', errors);
	const afterLock = readJson(headRoot, 'package-lock.json', errors);
	if (! beforeManifest || ! afterManifest || ! beforeLock || ! afterLock) return;

	if (! plainObject(beforeManifest.devDependencies) || ! plainObject(afterManifest.devDependencies)) {
		errors.push({ code: 'invalid_manifest', message: 'package.json must contain a devDependencies object.' });
		return;
	}
	if (! isDeepStrictEqual(cloneWithout(beforeManifest, ['devDependencies']), cloneWithout(afterManifest, ['devDependencies']))) {
		errors.push({ code: 'unexpected_manifest_change', message: 'package.json changed outside devDependencies, including scripts or production dependencies.' });
	}
	const beforeDirect = Object.keys(beforeManifest.devDependencies).sort();
	const afterDirect = Object.keys(afterManifest.devDependencies).sort();
	if (! isDeepStrictEqual(beforeDirect, afterDirect)) {
		errors.push({ code: 'direct_dependency_set_changed', message: 'Direct development dependencies were added or removed.' });
	}

	const beforePackages = npmPackageMap(beforeLock, errors);
	const afterPackages = npmPackageMap(afterLock, errors);
	if (! isDeepStrictEqual([...beforePackages.keys()], [...afterPackages.keys()])) {
		errors.push({ code: 'dependency_graph_changed', message: 'npm package-lock membership changed.' });
	}
	const beforeRoot = beforePackages.get('');
	const afterRoot = afterPackages.get('');
	if (! plainObject(beforeRoot) || ! plainObject(afterRoot)) {
		errors.push({ code: 'invalid_lockfile', message: 'package-lock.json is missing its root package record.' });
		return;
	}
	if (! isDeepStrictEqual(cloneWithout(beforeRoot, ['devDependencies']), cloneWithout(afterRoot, ['devDependencies']))) {
		errors.push({ code: 'unexpected_lockfile_change', message: 'The package-lock root changed outside devDependencies.' });
	}
	if (! isDeepStrictEqual(beforeManifest.devDependencies, beforeRoot.devDependencies) || ! isDeepStrictEqual(afterManifest.devDependencies, afterRoot.devDependencies)) {
		errors.push({ code: 'manifest_lock_mismatch', message: 'package.json devDependencies do not match the package-lock root.' });
	}
	if (! isDeepStrictEqual(cloneWithout(beforeLock, ['packages']), cloneWithout(afterLock, ['packages']))) {
		errors.push({ code: 'unexpected_lockfile_change', message: 'package-lock.json changed outside packages.' });
	}

	for (const [path, record] of afterPackages) {
		if (! plainObject(record)) {
			errors.push({ code: 'invalid_lockfile', message: `${path || 'root'} has a malformed package record.` });
			continue;
		}
		if (path && record.dev !== true) {
			errors.push({ code: 'production_lock_changed', dependency: npmPackageName(path), message: `${path} is not marked as a development dependency.` });
		}
	}
	npmReachable(beforePackages, beforeDirect, errors);
	npmReachable(afterPackages, afterDirect, errors);

	for (const name of beforeDirect) {
		const beforePath = resolveNpmDependency(beforePackages, '', name);
		const afterPath = resolveNpmDependency(afterPackages, '', name);
		const before = beforePackages.get(beforePath);
		const after = afterPackages.get(afterPath);
		if (! before || ! after) continue;
		if (before.version !== after.version) {
			recordUpdate(name, before.version, after.version, true, policy, updates, errors);
		}
		const oldSpecifier = beforeManifest.devDependencies[name];
		const newSpecifier = afterManifest.devDependencies[name];
		if (oldSpecifier !== newSpecifier && before.version === after.version) {
			errors.push({ code: 'specifier_without_update', dependency: name, message: `${name} changed its constraint without changing its locked version.` });
		}
		if (oldSpecifier !== newSpecifier && ! safeChangedSpecifier(newSpecifier, after.version)) {
			errors.push({ code: 'unsafe_dependency_source', dependency: name, message: `${name} changed to an unsupported or mismatched source constraint.` });
		}
		if (! safeSpecifier(newSpecifier, after.version)) {
			errors.push({ code: 'constraint_mismatch', dependency: name, message: `${name} locked version ${after.version} does not satisfy its resulting development constraint.` });
		}
	}
	for (const [path, before] of beforePackages) {
		if (! path) continue;
		const after = afterPackages.get(path);
		if (! after || before.version !== after.version) continue;
		if (! isDeepStrictEqual(before, after)) {
			errors.push({ code: 'unexpected_lock_record_change', dependency: npmPackageName(path), message: `${path} changed without a version change.` });
		}
	}
	const directPaths = new Set(beforeDirect.flatMap((name) => {
		const path = resolveNpmDependency(beforePackages, '', name);
		return path ? [path] : [];
	}));
	for (const [path, after] of afterPackages) {
		if (! path) continue;
		const before = beforePackages.get(path);
		if (! before || before.version !== after.version) {
			const name = npmPackageName(path);
			if (after.hasInstallScript === true) {
				errors.push({ code: 'dependency_executes_install_code', dependency: name, message: `Updated dependency ${name} declares an install script.` });
			}
			if (! before && ! parseVersion(after.version)) {
				errors.push({ code: 'unclassified_lock_version', dependency: name, message: `New transitive dependency ${name} does not use a stable semantic version.` });
			}
			if (after.link === true || ! validNpmSource(name, after.version, after.resolved)) {
				errors.push({ code: 'unsafe_dependency_source', dependency: name, message: `Updated dependency ${name} does not resolve from the npm registry.` });
			}
			if (! validSha512Integrity(after.integrity)) {
				errors.push({ code: 'invalid_lockfile', dependency: name, message: `Updated dependency ${name} is missing a SHA-512 integrity value.` });
			}
		}
	}
	for (const [path, before] of beforePackages) {
		if (! path) continue;
		const after = afterPackages.get(path);
		if (after && before.version !== after.version && ! directPaths.has(path)) {
			recordUpdate(npmPackageName(path), before.version, after.version, false, policy, updates, errors);
		}
	}
	if (updates.length === 0) {
		errors.push({ code: 'no_version_update', message: 'No existing npm development dependency version changed.' });
	}
	if (policy.sync_pnpm_lock) {
		validatePnpmSynchronization(baseRoot, headRoot, beforePackages, afterPackages, updates, errors);
	}
}

export function classifyDependabotUpdate({ baseDir, headDir, policy = {}, repository = null }) {
	const errors = [];
	const normalizedPolicy = policyResult(policy, errors);
	if (normalizedPolicy.sync_pnpm_lock) validatePnpmEnrollment(repository, errors);
	const baseRoot = resolve(baseDir);
	const headRoot = resolve(headDir);
	const base = inventory(baseRoot);
	const head = inventory(headRoot);
	const changes = changedPaths(base, head);

	for (const path of changes) {
		const entry = head.get(path) ?? base.get(path);
		if (entry.type === 'symlink' || entry.type === 'special' || entry.type === 'directory') {
			errors.push({ code: 'unsafe_file_type', path, message: `Changed path ${path} is a directory, symbolic link, or special file.` });
		} else if (entry.executable === true) {
			errors.push({ code: 'unsafe_file_mode', path, message: `Changed path ${path} is executable.` });
		} else if (entry.body?.includes(0)) {
			errors.push({ code: 'binary_change', path, message: `Changed path ${path} appears to be binary.` });
		}
	}

	let ecosystem = null;
	if (changes.some((path) => ALLOWED_FILES.composer.has(path))) ecosystem = 'composer';
	if (changes.some((path) => ALLOWED_FILES.npm.has(path))) {
		if (ecosystem) {
			errors.push({ code: 'multiple_ecosystems', message: 'A guarded update may change only one dependency ecosystem.' });
		} else ecosystem = 'npm';
	}
	if (! ecosystem) {
		errors.push({ code: 'no_supported_update', message: 'No supported dependency update was found.' });
	}
	if (ecosystem === 'npm' && base.has(PNPM_LOCKFILE) && ! normalizedPolicy.sync_pnpm_lock) {
		errors.push({ code: 'pnpm_lock_policy_required', path: PNPM_LOCKFILE, message: 'An npm update in a dual-lock repository requires synchronized pnpm lock policy.' });
	}

	if (ecosystem) {
		const allowed = new Set(ALLOWED_FILES[ecosystem]);
		if (ecosystem === 'npm' && normalizedPolicy.sync_pnpm_lock) allowed.add(PNPM_LOCKFILE);
		for (const path of changes) {
			if (! allowed.has(path)) {
				const protectedPath = PROTECTED_PATHS.some((prefix) => path === prefix || path.startsWith(prefix));
				errors.push({
					code: protectedPath ? 'protected_path_changed' : 'unexpected_path_changed',
					path,
					message: `${path} is outside the guarded ${ecosystem} dependency boundary.`,
				});
			}
		}
	}

	const updates = [];
	if (ecosystem === 'composer') classifyComposer(baseRoot, headRoot, normalizedPolicy, updates, errors);
	if (ecosystem === 'npm') classifyNpm(baseRoot, headRoot, normalizedPolicy, updates, errors);

	return {
		schema_version: 1,
		decision: errors.length === 0 ? 'allow' : 'deny',
		class: 'dependabot-development-dependency',
		ecosystem,
		policy: normalizedPolicy,
		changed_files: changes,
		updates,
		reasons: errors,
	};
}

function validatePnpmEnrollment(repository, errors) {
	if (typeof repository !== 'string' || ! /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)) {
		errors.push({ code: 'invalid_pnpm_enrollment', message: 'Synchronized pnpm policy requires an explicit repository identity.' });
		return;
	}
	let inventory;
	let toolchain;
	try {
		inventory = JSON.parse(readFileSync(join(standardRoot, 'portfolio/plugins.json'), 'utf8'));
		toolchain = JSON.parse(readFileSync(join(standardRoot, 'tools/pnpm/package.json'), 'utf8'));
	} catch {
		errors.push({ code: 'invalid_pnpm_enrollment', message: 'Synchronized pnpm policy could not load the central inventory and toolchain.' });
		return;
	}
	const targets = inventory.repositories?.filter((target) => target.repository === repository) ?? [];
	if (targets.length !== 1) {
		errors.push({ code: 'invalid_pnpm_enrollment', message: `${repository} must have exactly one central inventory entry.` });
		return;
	}
	const node = targets[0].checks?.node;
	if (! node?.pnpm || node.pnpm !== toolchain.dependencies?.pnpm) {
		errors.push({ code: 'invalid_pnpm_enrollment', message: `${repository} must pin the exact central pnpm toolchain before synchronized lock classification.` });
		return;
	}
	const files = new Set(node.files?.map(({ path }) => path) ?? []);
	for (const path of ['package-lock.json', PNPM_LOCKFILE]) {
		if (! files.has(path)) errors.push({ code: 'invalid_pnpm_enrollment', path, message: `${repository} must centrally hash ${path} before synchronized lock classification.` });
	}
}

function parseArguments(argv) {
	const result = { policy: {} };
	for (let index = 0; index < argv.length; index += 2) {
		const flag = argv[index];
		const value = argv[index + 1];
		if (! value || ! ['--base-dir', '--head-dir', '--policy', '--repository'].includes(flag)) {
			throw new Error('Usage: classify-dependabot-update.mjs --base-dir PATH --head-dir PATH [--policy FILE] [--repository OWNER/REPOSITORY]');
		}
		if (flag === '--base-dir') result.baseDir = value;
		if (flag === '--head-dir') result.headDir = value;
		if (flag === '--policy') result.policy = JSON.parse(readFileSync(value, 'utf8'));
		if (flag === '--repository') result.repository = value;
	}
	if (! result.baseDir || ! result.headDir) throw new Error('Both --base-dir and --head-dir are required.');
	return result;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const evidence = classifyDependabotUpdate(parseArguments(process.argv.slice(2)));
		process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`);
		process.exitCode = evidence.decision === 'allow' ? 0 : 1;
	} catch (error) {
		process.stdout.write(`${JSON.stringify({ schema_version: 1, decision: 'deny', class: 'dependabot-development-dependency', ecosystem: null, policy: { allow_minor: false, sync_pnpm_lock: false }, changed_files: [], updates: [], reasons: [{ code: 'classifier_error', message: error.message }] }, null, 2)}\n`);
		process.exitCode = 2;
	}
}
