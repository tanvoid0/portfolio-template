/**
 * The dashboard assistant's vocabulary: what it may read, what it may propose,
 * and how a proposal is turned into something a person can judge.
 *
 * The load-bearing decision is that **nothing in this module writes**. The
 * model gets tools that read the record and tools that PROPOSE a change; a
 * proposal is a diff plus the complete document the change would produce — or,
 * for a new advert, the whole row it would add — and it goes back to the
 * browser to be approved by hand. The approval is then sent through the
 * ordinary admin routes — `PUT /api/admin/content`, `PUT /api/admin/private`,
 * `PUT /api/admin/jobs`, the existing DELETEs — which already validate the
 * shape and record the edit. So the assistant adds a way to describe an edit,
 * not a second way to perform one, and a prompt injected into the record can at
 * worst put a wrong diff in front of a human who then declines it.
 *
 * Everything here is pure and works on plain objects, which is what lets
 * `scripts/test-chat.mjs` exercise the parts that can be wrong: path handling,
 * value coercion, the diff and the addresses `fetch_url` will not visit.
 */

export * from './chat/wire';
export * from './chat/values';
export * from './chat/proposals';
export * from './chat/tools';
export * from './chat/prompt';
