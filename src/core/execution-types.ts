import type { ResolveExecutableOptions } from './executable-resolver.js';

export interface ExecutionContext {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export function resolveExecutableOptionsFromEnv(
  opts: ResolveExecutableOptions,
): ResolveExecutableOptions {
  return opts;
}
