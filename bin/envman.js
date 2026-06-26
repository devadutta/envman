#!/usr/bin/env node

import { runEnvman } from '../src/cli.js';
import { EnvmanError } from '../src/envman.js';
import { isPromptCancelledError } from '../src/prompt.js';

runEnvman(process.argv.slice(2)).catch((error) => {
  if (isPromptCancelledError(error)) {
    console.log('Canceled.');
    return;
  }

  const message = error instanceof EnvmanError ? error.message : error?.stack || String(error);
  console.error(`envman: ${message}`);
  process.exitCode = 1;
});
