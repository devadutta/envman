import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { runEnvman } from '../src/cli.js';
import {
  activateProfile,
  cleanEnvBackups,
  createContext,
  getActiveProfile,
  getMetadataPath,
  importEnvFile,
  listLocalEnvFiles,
  listProfiles,
  removeProfile,
  resolveProjectName
} from '../src/envman.js';
import { isPromptCancelledError, PromptCancelledError } from '../src/prompt.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('resolves project name from current folder outside a git repo', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'envman-test-'));
  const projectDir = path.join(tempRoot, 'plain-project');
  await fs.mkdir(projectDir);

  assert.equal(resolveProjectName(projectDir), 'plain-project');
});

test('resolves project name from git root when cwd is nested inside a repo', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'envman-test-'));
  const projectDir = path.join(tempRoot, 'git-project');
  const nestedDir = path.join(projectDir, 'packages', 'app');

  await fs.mkdir(nestedDir, { recursive: true });
  execFileSync('git', ['init'], { cwd: projectDir, stdio: 'ignore' });

  assert.equal(resolveProjectName(nestedDir), 'git-project');
});

test('resolves project name from shared git dir for linked worktrees', async () => {
  const { homeDir, linkedWorktreeDir, projectDir } = await createLinkedWorktree('git-project');

  const mainContext = createContext({ cwd: projectDir, homeDir });
  const linkedContext = createContext({ cwd: linkedWorktreeDir, homeDir });

  assert.equal(resolveProjectName(linkedWorktreeDir), 'git-project');
  assert.equal(mainContext.projectName, 'git-project');
  assert.equal(linkedContext.projectName, 'git-project');
  assert.equal(mainContext.projectConfigDir, linkedContext.projectConfigDir);
  assert.notEqual(getMetadataPath(mainContext), getMetadataPath(linkedContext));
});

test('shares stored profiles across linked worktrees but tracks active profile per worktree', async () => {
  const { homeDir, linkedWorktreeDir, projectDir } = await createLinkedWorktree('shared-project');
  const mainContext = createContext({
    cwd: projectDir,
    homeDir,
    now: () => new Date('2026-06-26T12:00:00.000Z')
  });
  const linkedContext = createContext({
    cwd: linkedWorktreeDir,
    homeDir,
    now: () => new Date('2026-06-26T13:00:00.000Z')
  });

  await fs.mkdir(mainContext.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(mainContext.projectConfigDir, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(mainContext.projectConfigDir, '.env.prod'), 'MODE=prod\n', 'utf8');

  await activateProfile('.env.prod', mainContext);
  await activateProfile('.env.dev', linkedContext);

  assert.deepEqual(await listProfiles(linkedContext), ['.env.dev', '.env.prod']);
  assert.equal(await fs.readFile(path.join(projectDir, '.env'), 'utf8'), 'MODE=prod\n');
  assert.equal(await fs.readFile(path.join(linkedWorktreeDir, '.env'), 'utf8'), 'MODE=dev\n');
  assert.equal(await getActiveProfile(mainContext), '.env.prod');
  assert.equal(await getActiveProfile(linkedContext), '.env.dev');
});

test('imports env file into project config folder with same basename', async () => {
  const { context } = await createTempContext('import-project');
  const sourcePath = path.join(context.cwd, '.env.example');

  await fs.writeFile(sourcePath, 'TOKEN=example\n', 'utf8');

  const result = await importEnvFile('.env.example', context);

  assert.equal(result.profileName, '.env.example');
  assert.equal(result.destination, path.join(context.projectConfigDir, '.env.example'));
  assert.equal(await fs.readFile(result.destination, 'utf8'), 'TOKEN=example\n');
});

test('lists local env files for interactive add without backups', async () => {
  const { context } = await createTempContext('local-env-project');

  await fs.writeFile(path.join(context.cwd, '.env'), 'MODE=local\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env.backup-20260626-120000'), 'MODE=old\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, 'README.md'), '# Test\n', 'utf8');
  await fs.mkdir(path.join(context.cwd, '.env.directory'));

  assert.deepEqual(await listLocalEnvFiles(context), ['.env', '.env.dev']);
});

test('lists stored env profiles sorted by name', async () => {
  const { context } = await createTempContext('list-project');

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.prod'), 'A=1\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, '.env.dev'), 'A=2\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, 'active.json'), '{}\n', 'utf8');

  assert.deepEqual(await listProfiles(context), ['.env.dev', '.env.prod']);
});

test('activates profile to .env and records active metadata', async () => {
  const fixedDate = new Date('2026-06-26T19:30:45.000Z');
  const { context } = await createTempContext('activate-project', fixedDate);

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.prod'), 'MODE=prod\n', 'utf8');

  const result = await activateProfile('.env.prod', context);

  assert.equal(result.backupPath, null);
  assert.equal(await fs.readFile(path.join(context.cwd, '.env'), 'utf8'), 'MODE=prod\n');
  assert.equal(await getActiveProfile(context), '.env.prod');
});

test('backs up existing .env before activation', async () => {
  const fixedDate = new Date(2026, 5, 26, 12, 34, 56);
  const { context } = await createTempContext('backup-project', fixedDate);

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env'), 'MODE=local\n', 'utf8');

  const result = await activateProfile('.env.dev', context);

  assert.equal(path.basename(result.backupPath), '.env.backup-20260626-123456');
  assert.equal(await fs.readFile(result.backupPath, 'utf8'), 'MODE=local\n');
  assert.equal(await fs.readFile(path.join(context.cwd, '.env'), 'utf8'), 'MODE=dev\n');
});

test('does not update active metadata when activation copy fails', async () => {
  const { context } = await createTempContext('failure-project');

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, 'active.json'), '{"activeProfile":".env.prod"}\n', 'utf8');
  await fs.mkdir(path.join(context.cwd, '.env'));

  await assert.rejects(() => activateProfile('.env.dev', context));
  assert.equal(await getActiveProfile(context), '.env.prod');
});

test('removes stored profile and clears active metadata when needed', async () => {
  const { context } = await createTempContext('remove-project');

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, '.env.prod'), 'MODE=prod\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, 'active.json'), '{"activeProfile":".env.dev"}\n', 'utf8');

  const result = await removeProfile('.env.dev', context);

  assert.equal(result.profileName, '.env.dev');
  assert.equal(result.wasActive, true);
  assert.deepEqual(await listProfiles(context), ['.env.prod']);
  assert.equal(await getActiveProfile(context), null);
});

test('cleans only env backup files in the current project folder', async () => {
  const { context } = await createTempContext('clean-project');

  await fs.writeFile(path.join(context.cwd, '.env'), 'MODE=local\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env.backup-20260626-120000'), 'MODE=old\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env.backup-20260626-130000'), 'MODE=older\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env.prod'), 'MODE=prod\n', 'utf8');
  await fs.mkdir(path.join(context.cwd, '.env.backup-directory'));

  const deleted = await cleanEnvBackups(context);

  assert.deepEqual(deleted.map((filePath) => path.basename(filePath)), [
    '.env.backup-20260626-120000',
    '.env.backup-20260626-130000'
  ]);
  assert.equal(await fs.readFile(path.join(context.cwd, '.env'), 'utf8'), 'MODE=local\n');
  assert.equal(await fs.readFile(path.join(context.cwd, '.env.prod'), 'utf8'), 'MODE=prod\n');
  assert.equal((await fs.stat(path.join(context.cwd, '.env.backup-directory'))).isDirectory(), true);
  await assert.rejects(() => fs.stat(path.join(context.cwd, '.env.backup-20260626-120000')), { code: 'ENOENT' });
  await assert.rejects(() => fs.stat(path.join(context.cwd, '.env.backup-20260626-130000')), { code: 'ENOENT' });
});

test('CLI profile argument activates the matching stored env file', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'envman-test-'));
  const cwd = path.join(tempRoot, 'smoke-project');
  const homeDir = path.join(tempRoot, 'home');
  const configDir = path.join(homeDir, '.config', 'envman', 'smoke-project');

  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  await fs.writeFile(path.join(configDir, '.env.prod'), 'MODE=prod\n', 'utf8');

  const result = spawnSync(process.execPath, [path.join(repoRoot, 'bin', 'envman.js'), 'prod'], {
    cwd,
    env: {
      ...process.env,
      HOME: homeDir
    },
    encoding: 'utf8'
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Activated \.env\.prod/);
  assert.equal(await fs.readFile(path.join(cwd, '.env'), 'utf8'), 'MODE=prod\n');
});

test('CLI profile argument fails when the matching stored env file is unavailable', async () => {
  const { context } = await createTempContext('cli-missing-profile-project');

  await assert.rejects(
    () => runEnvman(['xyz'], {
      cwd: context.cwd,
      homeDir: context.homeDir
    }),
    {
      name: 'EnvmanError',
      message: 'Profile not found: .env.xyz'
    }
  );
});

test('CLI add filename imports that file', async () => {
  const { context } = await createTempContext('cli-add-file-project');
  const logs = [];

  await fs.writeFile(path.join(context.cwd, '.env.dev'), 'MODE=dev\n', 'utf8');

  const result = await runEnvman(['add', '.env.dev'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message)
  });

  assert.equal(result.action, 'imported');
  assert.equal(result.imported.profileName, '.env.dev');
  assert.match(logs[0], /Imported \.env\.dev/);
  assert.equal(await fs.readFile(path.join(context.projectConfigDir, '.env.dev'), 'utf8'), 'MODE=dev\n');
});

test('CLI add without filename selects a local env file to import', async () => {
  const { context } = await createTempContext('cli-add-interactive-project');
  const logs = [];
  const prompts = [];

  await fs.writeFile(path.join(context.cwd, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.cwd, '.env.prod'), 'MODE=prod\n', 'utf8');

  const result = await runEnvman(['add'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message),
    selectProfile: async (config) => {
      prompts.push(config);
      return '.env.prod';
    }
  });

  assert.equal(result.action, 'imported');
  assert.equal(prompts[0].message, 'Select env file to add for cli-add-interactive-project');
  assert.deepEqual(prompts[0].choices.map((choice) => choice.value), ['.env.dev', '.env.prod']);
  assert.match(logs[0], /Imported \.env\.prod/);
  assert.equal(await fs.readFile(path.join(context.projectConfigDir, '.env.prod'), 'utf8'), 'MODE=prod\n');
});

test('CLI add reports when no local env files exist', async () => {
  const { context } = await createTempContext('cli-add-empty-project');
  const logs = [];

  const result = await runEnvman(['add'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message)
  });

  assert.equal(result.action, 'add-empty');
  assert.deepEqual(logs, ['No local env files found.']);
});

test('CLI clean command reports deleted backups', async () => {
  const { context } = await createTempContext('cli-clean-project');
  const logs = [];

  await fs.writeFile(path.join(context.cwd, '.env.backup-20260626-120000'), 'MODE=old\n', 'utf8');

  const result = await runEnvman(['clean'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message)
  });

  assert.equal(result.action, 'cleaned');
  assert.equal(result.deleted.length, 1);
  assert.deepEqual(logs, ['Deleted 1 env backup.']);
  await assert.rejects(() => fs.stat(path.join(context.cwd, '.env.backup-20260626-120000')), { code: 'ENOENT' });
});

test('CLI clean command reports when there are no backups', async () => {
  const { context } = await createTempContext('cli-clean-empty-project');
  const logs = [];

  const result = await runEnvman(['clean'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message)
  });

  assert.equal(result.action, 'cleaned');
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(logs, ['No env backups found.']);
});

test('CLI remove selects and removes a stored profile', async () => {
  const { context } = await createTempContext('cli-remove-project');
  const logs = [];
  const prompts = [];

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, '.env.prod'), 'MODE=prod\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, 'active.json'), '{"activeProfile":".env.dev"}\n', 'utf8');

  const result = await runEnvman(['remove'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message),
    selectProfile: async (config) => {
      prompts.push(config);
      return '.env.dev';
    }
  });

  assert.equal(result.action, 'removed');
  assert.equal(result.result.wasActive, true);
  assert.deepEqual(prompts[0].choices.map((choice) => choice.value), ['.env.dev', '.env.prod']);
  assert.deepEqual(logs, ['Removed .env.dev.', 'Cleared active profile.']);
  assert.deepEqual(await listProfiles(context), ['.env.prod']);
  assert.equal(await getActiveProfile(context), null);
});

test('CLI remove reports when no stored profiles exist', async () => {
  const { context } = await createTempContext('cli-remove-empty-project');
  const logs = [];

  const result = await runEnvman(['remove'], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message)
  });

  assert.equal(result.action, 'remove-empty');
  assert.deepEqual(logs, [
    'No env profiles found for cli-remove-empty-project.',
    'Import one with: envman add .env.example',
    `Config folder: ${context.projectConfigDir}`
  ]);
});

test('CLI cancellation leaves project .env and active metadata untouched', async () => {
  const { context } = await createTempContext('cancel-project');
  const logs = [];

  await fs.mkdir(context.projectConfigDir, { recursive: true });
  await fs.writeFile(path.join(context.projectConfigDir, '.env.dev'), 'MODE=dev\n', 'utf8');
  await fs.writeFile(path.join(context.projectConfigDir, 'active.json'), '{"activeProfile":".env.prod"}\n', 'utf8');

  const result = await runEnvman([], {
    cwd: context.cwd,
    homeDir: context.homeDir,
    log: (message) => logs.push(message),
    selectProfile: async () => {
      throw new PromptCancelledError();
    }
  });

  await assert.rejects(() => fs.stat(path.join(context.cwd, '.env')), { code: 'ENOENT' });
  assert.deepEqual(logs, ['Canceled.']);
  assert.equal(result.action, 'canceled');
  assert.equal(await getActiveProfile(context), '.env.prod');
});

test('recognizes Inquirer aborts caused by Esc cancellation', () => {
  const error = {
    name: 'AbortPromptError',
    cause: new PromptCancelledError()
  };

  assert.equal(isPromptCancelledError(error), true);
});

async function createTempContext(projectName, date = new Date('2026-06-26T12:00:00.000Z')) {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'envman-test-'));
  const cwd = path.join(tempRoot, projectName);
  const homeDir = path.join(tempRoot, 'home');

  await fs.mkdir(cwd, { recursive: true });
  await fs.mkdir(homeDir, { recursive: true });

  return {
    context: createContext({
      cwd,
      homeDir,
      now: () => date
    }),
    tempRoot
  };
}

async function createLinkedWorktree(projectName) {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'envman-test-'));
  const projectDir = path.join(tempRoot, projectName);
  const linkedWorktreeDir = path.join(tempRoot, `${projectName}-feature`);
  const homeDir = path.join(tempRoot, 'home');

  await fs.mkdir(projectDir, { recursive: true });
  await fs.mkdir(homeDir, { recursive: true });

  execFileSync('git', ['init'], { cwd: projectDir, stdio: 'ignore' });
  execFileSync('git', [
    '-c',
    'user.name=Envman Test',
    '-c',
    'user.email=envman@example.test',
    'commit',
    '--allow-empty',
    '-m',
    'initial'
  ], { cwd: projectDir, stdio: 'ignore' });
  execFileSync('git', ['worktree', 'add', '-q', '-b', 'feature', linkedWorktreeDir], {
    cwd: projectDir,
    stdio: 'ignore'
  });

  return {
    homeDir,
    linkedWorktreeDir,
    projectDir,
    tempRoot
  };
}
