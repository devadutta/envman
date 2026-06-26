import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants as fsConstants, realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const ACTIVE_METADATA_FILE = 'active.json';

export class EnvmanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EnvmanError';
  }
}

export function createContext({ cwd = process.cwd(), homeDir = os.homedir(), now = () => new Date() } = {}) {
  const resolvedCwd = path.resolve(cwd);
  const gitRoot = resolveGitRoot(resolvedCwd);
  const gitCommonDir = resolveGitCommonDir(resolvedCwd);
  const projectName = resolveProjectNameFromGitCommonDir(gitCommonDir, resolvedCwd);
  const projectConfigDir = path.join(homeDir, '.config', 'envman', projectName);

  return {
    cwd: resolvedCwd,
    gitCommonDir,
    gitRoot,
    homeDir,
    now,
    projectName,
    projectConfigDir,
    worktreeKey: gitRoot || resolvedCwd
  };
}

export function resolveProjectName(cwd = process.cwd()) {
  const gitCommonDir = resolveGitCommonDir(cwd);
  return resolveProjectNameFromGitCommonDir(gitCommonDir, cwd);
}

function resolveProjectNameFromGitCommonDir(gitCommonDir, cwd) {
  if (gitCommonDir) {
    return path.basename(path.dirname(gitCommonDir));
  }

  return path.basename(path.resolve(cwd));
}

export function resolveGitRoot(cwd = process.cwd()) {
  const gitRoot = git(cwd, ['rev-parse', '--show-toplevel']);
  return gitRoot ? realpathOrOriginal(gitRoot) : null;
}

export function resolveGitCommonDir(cwd = process.cwd()) {
  const commonDir = git(cwd, ['rev-parse', '--git-common-dir']);

  if (!commonDir) {
    return null;
  }

  const absoluteCommonDir = path.isAbsolute(commonDir)
    ? commonDir
    : path.resolve(cwd, commonDir);

  return realpathOrOriginal(absoluteCommonDir);
}

function git(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return null;
  }
}

function realpathOrOriginal(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

export async function importEnvFile(sourcePath, context = createContext()) {
  if (!sourcePath) {
    throw new EnvmanError('Missing env file path.');
  }

  const source = path.resolve(context.cwd, sourcePath);
  const sourceStat = await statFile(source, `Env file not found: ${sourcePath}`);

  if (!sourceStat.isFile()) {
    throw new EnvmanError(`Env file is not a regular file: ${sourcePath}`);
  }

  const profileName = path.basename(source);
  validateProfileName(profileName);

  await fs.mkdir(context.projectConfigDir, { recursive: true });

  const destination = path.join(context.projectConfigDir, profileName);
  await fs.copyFile(source, destination);

  return {
    destination,
    profileName,
    source
  };
}

export async function listLocalEnvFiles(context = createContext()) {
  const entries = await fs.readdir(context.cwd, { withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile() && isEnvProfileName(entry.name) && !entry.name.startsWith('.env.backup-'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export async function listProfiles(context = createContext()) {
  let entries;

  try {
    entries = await fs.readdir(context.projectConfigDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') {
      return [];
    }

    throw error;
  }

  return entries
    .filter((entry) => entry.isFile() && entry.name.startsWith('.env'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export async function getActiveProfile(context = createContext()) {
  const metadataPath = getMetadataPath(context);
  const activeProfile = await readActiveProfileMetadata(metadataPath);

  if (activeProfile !== undefined) {
    return activeProfile;
  }

  if (usesWorktreeMetadata(context) && await fileExists(path.dirname(metadataPath))) {
    return null;
  }

  const legacyMetadataPath = getLegacyMetadataPath(context);

  if (legacyMetadataPath === metadataPath) {
    return null;
  }

  const legacyActiveProfile = await readActiveProfileMetadata(legacyMetadataPath);
  return legacyActiveProfile ?? null;
}

async function readActiveProfileMetadata(metadataPath) {
  let raw;

  try {
    raw = await fs.readFile(metadataPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined;
    }

    throw error;
  }

  try {
    const metadata = JSON.parse(raw);
    return typeof metadata.activeProfile === 'string' ? metadata.activeProfile : null;
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null;
    }

    throw error;
  }
}

export async function activateProfile(profileName, context = createContext()) {
  validateProfileName(profileName);

  const source = path.join(context.projectConfigDir, profileName);
  const sourceStat = await statFile(source, `Profile not found: ${profileName}`);

  if (!sourceStat.isFile()) {
    throw new EnvmanError(`Profile is not a regular file: ${profileName}`);
  }

  const destination = path.join(context.cwd, '.env');
  const backupPath = await backupExistingEnv(destination, context);

  await fs.copyFile(source, destination);
  await writeActiveProfile(profileName, context);

  return {
    backupPath,
    destination,
    profileName,
    source
  };
}

export async function cleanEnvBackups(context = createContext()) {
  const entries = await fs.readdir(context.cwd, { withFileTypes: true });
  const backupFiles = entries
    .filter((entry) => entry.isFile() && entry.name.startsWith('.env.backup-'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const deleted = [];

  for (const backupFile of backupFiles) {
    const backupPath = path.join(context.cwd, backupFile);
    await fs.unlink(backupPath);
    deleted.push(backupPath);
  }

  return deleted;
}

export async function removeProfile(profileName, context = createContext()) {
  validateProfileName(profileName);

  const profilePath = path.join(context.projectConfigDir, profileName);
  const profileStat = await statFile(profilePath, `Profile not found: ${profileName}`);

  if (!profileStat.isFile()) {
    throw new EnvmanError(`Profile is not a regular file: ${profileName}`);
  }

  await fs.unlink(profilePath);

  const activeProfile = await getActiveProfile(context);
  const wasActive = activeProfile === profileName;
  await clearActiveProfileMetadata(profileName, context);

  return {
    profileName,
    profilePath,
    wasActive
  };
}

export async function writeActiveProfile(profileName, context = createContext()) {
  validateProfileName(profileName);
  const metadataPath = getMetadataPath(context);
  await fs.mkdir(path.dirname(metadataPath), { recursive: true });

  const metadata = {
    activeProfile: profileName,
    activatedAt: context.now().toISOString()
  };

  await fs.writeFile(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
}

export function getMetadataPath(context) {
  if (usesWorktreeMetadata(context)) {
    return path.join(context.projectConfigDir, 'active', `${hashWorktreeKey(context.worktreeKey)}.json`);
  }

  return path.join(context.projectConfigDir, ACTIVE_METADATA_FILE);
}

function getLegacyMetadataPath(context) {
  return path.join(context.projectConfigDir, ACTIVE_METADATA_FILE);
}

function usesWorktreeMetadata(context) {
  return Boolean(context.gitRoot);
}

function hashWorktreeKey(worktreeKey) {
  return createHash('sha256').update(worktreeKey).digest('hex').slice(0, 32);
}

async function clearActiveProfileMetadata(profileName, context) {
  const metadataPaths = new Set([
    getMetadataPath(context),
    getLegacyMetadataPath(context)
  ]);
  const activeMetadataDir = path.join(context.projectConfigDir, 'active');

  try {
    const entries = await fs.readdir(activeMetadataDir, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.json')) {
        metadataPaths.add(path.join(activeMetadataDir, entry.name));
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }

  for (const metadataPath of metadataPaths) {
    const activeProfile = await readActiveProfileMetadata(metadataPath);

    if (activeProfile === profileName) {
      await fs.rm(metadataPath, { force: true });
    }
  }
}

export function formatBackupTimestamp(date) {
  const pad = (value) => String(value).padStart(2, '0');

  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate())
  ].join('') + '-' + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

async function backupExistingEnv(destination, context) {
  try {
    await fs.access(destination, fsConstants.F_OK);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }

    throw error;
  }

  const timestamp = formatBackupTimestamp(context.now());
  let backupPath = path.join(context.cwd, `.env.backup-${timestamp}`);
  let suffix = 1;

  while (await fileExists(backupPath)) {
    backupPath = path.join(context.cwd, `.env.backup-${timestamp}-${suffix}`);
    suffix += 1;
  }

  await fs.copyFile(destination, backupPath);
  return backupPath;
}

async function statFile(filePath, notFoundMessage) {
  try {
    return await fs.stat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new EnvmanError(notFoundMessage);
    }

    throw error;
  }
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath, fsConstants.F_OK);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

function validateProfileName(profileName) {
  if (!profileName || profileName !== path.basename(profileName)) {
    throw new EnvmanError(`Invalid profile name: ${profileName}`);
  }

  if (!isEnvProfileName(profileName)) {
    throw new EnvmanError(`Profile name must start with .env: ${profileName}`);
  }
}

function isEnvProfileName(profileName) {
  return profileName.startsWith('.env');
}
