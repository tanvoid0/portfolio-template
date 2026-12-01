/** Mounts the jobs inbox into the root the page rendered. @see `../boot` for why it is not a `client:*` directive. */

import { mountIsland } from '../boot';
import InboxApp from './InboxApp';

export const mountInbox = (): void => mountIsland(InboxApp, '[data-inbox-root]');
