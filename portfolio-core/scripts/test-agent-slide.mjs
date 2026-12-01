// Self-check for sliding agent-token expiry. Run: node scripts/test-agent-slide.mjs
import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./ts-resolve.mjs', import.meta.url);
const { slidExpiry } = await import('../src/lib/agent-tokens.ts');
const D = 86_400_000, t0 = Date.parse('2026-01-01T00:00:00Z');
const rec = (days) => ({ createdAt: new Date(t0).toISOString(), expiresAt: new Date(t0 + days * D).toISOString(), ttlDays: days });
const day = (iso) => Math.round((Date.parse(iso) - t0) / D);
assert.equal(day(slidExpiry(rec(7), t0 + 5 * D)), 12);            // use slides out by lifetime
let r = rec(7); for (let d = 5; d < 40; d += 5) r.expiresAt = slidExpiry(r, t0 + d * D);
assert.equal(day(r.expiresAt), 42);                              // does not compound
assert.equal(day(slidExpiry(rec(90), t0 + 170 * D)), 180);        // hard ceiling
assert.equal(day(slidExpiry(rec(90), t0 + 10 * D)), 100);
console.log('ok');
