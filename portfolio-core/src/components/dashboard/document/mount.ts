/**
 * Mounts the document screen into the root the template rendered. `kind` and
 * `id` come off the root's data attributes, where the route put them. @see
 * `../boot` for why it is not a `client:*` directive.
 */

import { mountIsland } from '../boot';
import DocumentApp from './DocumentApp';
import type { DocKind } from './store';

export const mountDocumentScreen = (): void =>
  mountIsland(DocumentApp, '[data-doc-root]', (root) => ({
    kind: (root.dataset.docKind as DocKind) ?? 'cv',
    id: root.dataset.docId || undefined,
  }));
