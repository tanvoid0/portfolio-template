import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * True when Node was started on the module at `url`. pnpm starts these through
 * the linked package folder, so both sides are compared by their real path.
 */
export const runDirectly = (url) =>
  Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
