/** Mounts the applications board into the root the template rendered. @see `../boot` for why it is not a `client:*` directive. */

import { mountIsland } from '../boot';
import BoardApp from './BoardApp';

export const mountBoard = (): void => mountIsland(BoardApp, '[data-board-root]');
