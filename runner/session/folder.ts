// Where a session is written. A new session never shares a folder with
// another: an explicitly named folder that holds files is refused, and the
// default folder of the day gets a suffix (-2, -3, …) when it is taken.

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function isEmptyOrAbsent(directory: string): boolean {
  return !existsSync(directory) || readdirSync(directory).length === 0;
}

export interface FolderRequest {
  /** results/<machine> */
  machineDirectory: string;
  label?: string;
  out?: string;
  resume: boolean;
  /** YYYY-MM-DD, the default label. */
  date: string;
}

export function sessionDirectory(request: FolderRequest): string {
  const explicit = request.out ?? (request.label ? join(request.machineDirectory, request.label) : null);
  if (request.resume) {
    if (!explicit) throw new Error('--resume needs the session folder: give --label or --out.');
    return explicit;
  }
  if (explicit) {
    if (!isEmptyOrAbsent(explicit)) throw new Error(`${explicit} already holds files. Choose another --label or --out, or continue that session with --resume.`);
    return explicit;
  }
  for (let attempt = 1; ; attempt++) {
    const directory = join(request.machineDirectory, attempt === 1 ? request.date : `${request.date}-${attempt}`);
    if (isEmptyOrAbsent(directory)) return directory;
  }
}
