import readline from 'node:readline';
import select from '@inquirer/select';

export class PromptCancelledError extends Error {
  constructor(message = 'Prompt was canceled') {
    super(message);
    this.name = 'PromptCancelledError';
  }
}

export async function selectWithEsc(config, context = {}) {
  const input = context.input ?? process.stdin;
  const output = context.output ?? process.stdout;
  const abortController = new AbortController();

  readline.emitKeypressEvents(input);

  const cancelOnEsc = (_input, key) => {
    if (key?.name === 'escape' && !abortController.signal.aborted) {
      abortController.abort(new PromptCancelledError());
    }
  };

  input.on('keypress', cancelOnEsc);

  try {
    return await select(
      {
        instructions: {
          navigation: 'Use arrow keys to navigate, Enter to select, Esc to cancel.',
          pager: 'Use arrow keys to navigate, Enter to select, Esc to cancel.'
        },
        ...config
      },
      {
        ...context,
        input,
        output,
        signal: abortController.signal
      }
    );
  } catch (error) {
    if (isPromptCancelledError(error)) {
      throw new PromptCancelledError();
    }

    throw error;
  } finally {
    input.removeListener('keypress', cancelOnEsc);
  }
}

export function isPromptCancelledError(error) {
  return (
    error instanceof PromptCancelledError ||
    error?.name === 'PromptCancelledError' ||
    (error?.name === 'AbortPromptError' && error?.cause?.name === 'PromptCancelledError')
  );
}
