export interface ParsedArgs {
  command: string | undefined;
  flags: Record<string, string | boolean>;
  positionals: string[];
}

export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eqIndex = token.indexOf('=');
      if (eqIndex !== -1) {
        const key = token.slice(2, eqIndex);
        const value = token.slice(eqIndex + 1);
        flags[key] = value;
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    positionals.push(token);
  }

  return {
    command: positionals[0],
    flags,
    positionals: positionals.slice(1),
  };
}

export function readBoolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  const value = flags[name];
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalised = value.trim().toLowerCase();
    if (normalised === 'true' || normalised === '1' || normalised === 'yes') {
      return true;
    }
    if (normalised === 'false' || normalised === '0' || normalised === 'no') {
      return false;
    }
    throw new Error('Invalid boolean value for --' + name + ': ' + value);
  }
  return false;
}

export function readStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === 'boolean') {
    throw new Error('Flag --' + name + ' requires a value.');
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readNumberFlag(
  flags: Record<string, string | boolean>,
  name: string,
  options?: { min?: number; max?: number; integer?: boolean },
): number | undefined {
  const raw = readStringFlag(flags, name);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error('Flag --' + name + ' must be a finite number (received: ' + raw + ').');
  }
  if (options?.integer && !Number.isInteger(parsed)) {
    throw new Error('Flag --' + name + ' must be an integer (received: ' + raw + ').');
  }
  if (options?.min !== undefined && parsed < options.min) {
    throw new Error('Flag --' + name + ' must be at least ' + options.min + ' (received: ' + raw + ').');
  }
  if (options?.max !== undefined && parsed > options.max) {
    throw new Error('Flag --' + name + ' must be at most ' + options.max + ' (received: ' + raw + ').');
  }
  return parsed;
}
