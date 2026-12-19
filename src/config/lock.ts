import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface LockOptions {
  timeoutMs?: number;
  staleMs?: number;
}

interface LockOwnerInfo {
  pid: number;
  createdAt: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // EPERM means process exists but owned by another context.
    return code === 'EPERM';
  }
}

async function tryReclaimStaleLock(lockDir: string, staleMs: number): Promise<boolean> {
  const ownerFile = path.join(lockDir, 'owner.json');
  try {
    const raw = await fs.readFile(ownerFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LockOwnerInfo>;
    const age = typeof parsed.createdAt === 'number' ? Date.now() - parsed.createdAt : Infinity;
    const pidAlive = typeof parsed.pid === 'number' ? isProcessAlive(parsed.pid) : false;
    if (age > staleMs && !pidAlive) {
      await fs.rm(lockDir, { recursive: true, force: true });
      return true;
    }
    return false;
  } catch {
    try {
      const stat = await fs.stat(lockDir);
      if (Date.now() - stat.mtimeMs > staleMs) {
        await fs.rm(lockDir, { recursive: true, force: true });
        return true;
      }
    } catch {
      return true;
    }
    return false;
  }
}

export async function withFileLock<T>(
  lockDir: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const staleMs = options.staleMs ?? 30_000;
  const parentDir = path.dirname(lockDir);
  await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });

  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (true) {
    try {
      await fs.mkdir(lockDir, { mode: 0o700 });
      const ownerInfo: LockOwnerInfo = { pid: process.pid, createdAt: Date.now() };
      await fs.writeFile(path.join(lockDir, 'owner.json'), JSON.stringify(ownerInfo), {
        encoding: 'utf8',
        mode: 0o600,
      });
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') {
        throw err;
      }

      const reclaimed = await tryReclaimStaleLock(lockDir, staleMs);
      if (reclaimed) {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock at "${lockDir}"`);
      }

      attempt += 1;
      const baseDelay = Math.min(120, 15 * Math.pow(1.4, Math.min(attempt, 8)));
      const jitter = Math.floor(Math.random() * 25);
      await sleep(baseDelay + jitter);
    }
  }

  try {
    return await fn();
  } finally {
    await fs.rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
