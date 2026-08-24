import {
  activateProfile,
  cleanEnvBackups,
  createContext,
  EnvmanError,
  getActiveProfile,
  importEnvFile,
  listLocalEnvFiles,
  listProfiles,
  removeProfile
} from './envman.js';
import { isPromptCancelledError, selectWithEsc } from './prompt.js';

const USAGE = [
  'Usage:',
  '  envman',
  '  envman <profile>',
  '  envman add [env-file-path]',
  '  envman remove',
  '  envman clean'
].join('\n');

export async function runEnvman(argv = [], options = {}) {
  const {
    cwd = process.cwd(),
    homeDir,
    log = console.log,
    now,
    selectProfile = selectWithEsc
  } = options;
  const context = createContext({ cwd, homeDir, now });
  const [commandOrProfile, ...extraArgs] = argv;

  if (commandOrProfile === 'clean') {
    if (extraArgs.length > 0) {
      throw new EnvmanError('Usage: envman clean');
    }

    const deleted = await cleanEnvBackups(context);

    if (deleted.length === 0) {
      log('No env backups found.');
    } else {
      log(`Deleted ${deleted.length} env backup${deleted.length === 1 ? '' : 's'}.`);
    }

    return { action: 'cleaned', deleted };
  }

  if (commandOrProfile === 'add') {
    if (extraArgs.length > 1) {
      throw new EnvmanError('Usage: envman add [env-file-path]');
    }

    const [envFilePath] = extraArgs;

    if (envFilePath) {
      return await importAndReport(envFilePath, context, log);
    }

    return await addInteractive(context, log, selectProfile);
  }

  if (commandOrProfile === 'remove') {
    if (extraArgs.length > 0) {
      throw new EnvmanError('Usage: envman remove');
    }

    return await removeInteractive(context, log, selectProfile);
  }

  if (commandOrProfile) {
    if (extraArgs.length > 0) {
      throw new EnvmanError(USAGE);
    }

    return await activateAndReport(`.env.${commandOrProfile}`, context, log);
  }

  if (extraArgs.length > 0) {
    throw new EnvmanError(USAGE);
  }

  return await activateInteractive(context, log, selectProfile);
}

async function importAndReport(sourcePath, context, log) {
  const imported = await importEnvFile(sourcePath, context);
  log(`Imported ${imported.profileName} to ${imported.destination}`);
  return { action: 'imported', imported };
}

async function activateAndReport(profileName, context, log) {
  const result = await activateProfile(profileName, context);
  log(`Activated ${result.profileName} -> ${result.destination}`);

  if (result.backupPath) {
    log(`Backed up previous .env to ${result.backupPath}`);
  }

  return { action: 'activated', result };
}

async function addInteractive(context, log, selectProfile) {
  const envFiles = await listLocalEnvFiles(context);

  if (envFiles.length === 0) {
    log('No local env files found.');
    return { action: 'add-empty' };
  }

  const choices = envFiles.map((envFile) => ({
    name: envFile,
    value: envFile
  }));

  let selectedFile;

  try {
    selectedFile = await selectProfile({
      message: `Select env file to add for ${context.projectName}`,
      choices
    });
  } catch (error) {
    if (isPromptCancelledError(error)) {
      log('Canceled.');
      return { action: 'canceled' };
    }

    throw error;
  }

  return await importAndReport(selectedFile, context, log);
}

async function removeInteractive(context, log, selectProfile) {
  const profiles = await listProfiles(context);

  if (profiles.length === 0) {
    log(`No env profiles found for ${context.projectName}.`);
    log(`Import one with: envman add .env.example`);
    log(`Config folder: ${context.projectConfigDir}`);
    return { action: 'remove-empty' };
  }

  const activeProfile = await getActiveProfile(context);
  const choices = profiles.map((profile) => ({
    name: profile === activeProfile ? `${profile} (active)` : profile,
    value: profile
  }));

  let selectedProfile;

  try {
    selectedProfile = await selectProfile({
      message: activeProfile
        ? `Select env profile to remove for ${context.projectName} (active: ${activeProfile})`
        : `Select env profile to remove for ${context.projectName}`,
      choices
    });
  } catch (error) {
    if (isPromptCancelledError(error)) {
      log('Canceled.');
      return { action: 'canceled' };
    }

    throw error;
  }

  const result = await removeProfile(selectedProfile, context);
  log(`Removed ${result.profileName}.`);

  if (result.wasActive) {
    log('Cleared active profile.');
  }

  return { action: 'removed', result };
}

async function activateInteractive(context, log, selectProfile) {
  const profiles = await listProfiles(context);

  if (profiles.length === 0) {
    log(`No env profiles found for ${context.projectName}.`);
    log(`Import one with: envman add .env.example`);
    log(`Config folder: ${context.projectConfigDir}`);
    return { action: 'empty' };
  }

  const activeProfile = await getActiveProfile(context);
  const choices = profiles.map((profile) => ({
    name: profile === activeProfile ? `${profile} (active)` : profile,
    value: profile
  }));

  let selectedProfile;

  try {
    selectedProfile = await selectProfile({
      message: activeProfile
        ? `Select env profile for ${context.projectName} (active: ${activeProfile})`
        : `Select env profile for ${context.projectName}`,
      choices
    });
  } catch (error) {
    if (isPromptCancelledError(error)) {
      log('Canceled.');
      return { action: 'canceled' };
    }

    throw error;
  }

  return await activateAndReport(selectedProfile, context, log);
}
