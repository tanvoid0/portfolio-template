/**
 * Imported first by every self-check. They run against a fixed made-up record,
 * so replacing `instance/` with your own data cannot fail them.
 */
import { fileURLToPath } from 'node:url';

process.env.INSTANCE_DIR ??= fileURLToPath(new URL('../fixtures/instance', import.meta.url));
