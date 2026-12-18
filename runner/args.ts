/** Parses `--name=value` and bare `--flag` (value "true"). Anything else is an error. */
export function parseArgs(argv: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const item of argv) {
    const match = item.match(/^--([a-zA-Z][\w-]*)(?:=(.*))?$/);
    if (!match) {
      throw new Error(`Cannot parse argument "${item}". Use --name=value.`);
    }
    result[match[1]] = match[2] ?? 'true';
  }
  return result;
}

export function listArg(value: string | undefined, fallback: string[]): string[] {
  return value ? value.split(',').map((item) => item.trim()).filter(Boolean) : fallback;
}
