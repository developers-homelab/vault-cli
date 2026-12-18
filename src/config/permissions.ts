import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';

let cachedWindowsUserSid: string | undefined;

function execFileAsync(
  command: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { shell: false, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(
              `${command} failed: ${error.message}${stderr ? ` (${stderr.trim()})` : ''}`,
            ),
          );
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

export async function getWindowsCurrentUserSid(): Promise<string> {
  if (cachedWindowsUserSid) {
    return cachedWindowsUserSid;
  }
  const { stdout } = await execFileAsync('whoami.exe', ['/user', '/fo', 'csv', '/nh']);
  const match = /S-\d+(?:-\d+)+/.exec(stdout);
  if (!match) {
    throw new Error('Failed to resolve current Windows user SID from whoami.exe');
  }
  cachedWindowsUserSid = match[0];
  return cachedWindowsUserSid;
}

async function applyWindowsOwnerOnlyAcl(targetPath: string, isDirectory: boolean): Promise<void> {
  const sid = await getWindowsCurrentUserSid();
  const grantSpec = isDirectory ? `*${sid}:(OI)(CI)F` : `*${sid}:F`;
  await execFileAsync('icacls.exe', [targetPath, '/inheritance:r', '/grant:r', grantSpec]);
}

export async function ensureSecureDirectory(
  dirPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (platform === 'win32') {
    await applyWindowsOwnerOnlyAcl(dirPath, true);
  } else {
    await fs.chmod(dirPath, 0o700);
  }
}

export async function ensureSecureFile(
  filePath: string,
  executable = false,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform === 'win32') {
    await applyWindowsOwnerOnlyAcl(filePath, false);
  } else {
    await fs.chmod(filePath, executable ? 0o700 : 0o600);
  }
}
