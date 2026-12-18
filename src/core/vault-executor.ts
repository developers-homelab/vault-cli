import { spawn } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import type { ExecutionContext } from './execution-types.js';

function signalToExitCode(signal: NodeJS.Signals): number {
  const signals = osConstants.signals as Record<string, number>;
  const num = signals[signal];
  if (typeof num === 'number') {
    return 128 + num;
  }
  return signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1;
}

export function executeVault(ctx: ExecutionContext): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(ctx.executable, ctx.args, {
      env: ctx.env,
      stdio: 'inherit',
      shell: false,
    });

    let settled = false;
    let forwardedSigterm = false;

    // On Windows, Ctrl+C delivers CTRL_C_EVENT to the attached console group (including child),
    // so the parent waits for child exit instead of double-signaling SIGINT.
    const onSigInt = (): void => {
      if (process.platform !== 'win32' && child.exitCode === null && child.signalCode === null) {
        // When spawned directly with stdio: inherit, foreground TTY also signals child;
        // if launched without controlling TTY, forward SIGINT once.
        if (!process.stdin.isTTY) {
          try {
            child.kill('SIGINT');
          } catch {
            // Child already exited.
          }
        }
      }
    };

    const onSigTerm = (): void => {
      if (!forwardedSigterm && child.exitCode === null && child.signalCode === null) {
        forwardedSigterm = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // Child already exited.
        }
      }
    };

    const cleanupListeners = (): void => {
      process.off('SIGINT', onSigInt);
      process.off('SIGTERM', onSigTerm);
    };

    process.on('SIGINT', onSigInt);
    process.on('SIGTERM', onSigTerm);

    child.once('error', (err) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      reject(err);
    });

    child.once('close', (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanupListeners();
      if (code !== null) {
        resolve(code);
        return;
      }
      resolve(signal ? signalToExitCode(signal) : 1);
    });
  });
}
