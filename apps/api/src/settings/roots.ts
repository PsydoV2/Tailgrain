import path from 'node:path';
import { realpathSync } from 'node:fs';

function inside(base: string, target: string): boolean {
  const rel = path.relative(base, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Source roots must be the logs directory or below, also via `..` and links. */
export function isAllowedRoot(root: string, logsDir: string): boolean {
  // path.resolve would silently make a relative root absolute.
  if (!path.isAbsolute(root) || !inside(path.resolve(logsDir), path.resolve(root))) return false;
  try {
    return inside(realpathSync(logsDir), realpathSync(root));
  } catch {
    return true; // Not there (yet); files/ reports ROOT_MISSING.
  }
}
