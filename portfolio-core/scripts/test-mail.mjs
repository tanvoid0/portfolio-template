/**
 * Self-check for the mail layer: credential handling and the HTML templates.
 *
 *   node scripts/test-mail.mjs
 *
 * The template assertions are all about the two things that silently break an
 * email: markup a client will drop, and unescaped data from a form.
 */

import './use-fixture.mjs';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./ts-resolve.mjs', import.meta.url);

const url = (p) => new URL(p, import.meta.url).href;

/* --- credentials --------------------------------------------------------- */

// Read at call time, so the environment has to be set before the import.
process.env.GMAIL_USER = '';
process.env.GMAIL_APP_PASSWORD = '';
const mail = await import(url('../src/lib/mail.ts'));

assert.equal(mail.mailConfigured(), false, 'blank credentials must read as unconfigured');
assert.equal(await mail.sendMail({ to: 'a@b.c', subject: 's', text: 't' }), false, 'a send without credentials reports failure rather than throwing');

process.env.GMAIL_USER = 'someone@gmail.com';
process.env.GMAIL_APP_PASSWORD = '   ';
assert.equal(mail.mailConfigured(), false, 'a whitespace-only app password is not a password');

// The four groups Google actually shows you.
process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
assert.equal(mail.mailConfigured(), true, 'a pasted app password with spaces must be accepted');

process.env.GMAIL_USER = 'not-an-address';
assert.equal(mail.mailConfigured(), false, 'a placeholder GMAIL_USER must not read as configured');

/* --- templates ----------------------------------------------------------- */

const { verificationEmail, openedEmail, previews } = await import('@profile/mail-template');

const code = verificationEmail({ code: '418207', minutes: 10 });
assert.match(code.subject, /418207/, 'the code belongs in the subject, where a phone notification shows it');
assert.match(code.html, /418207/);
assert.match(code.text, /418207/, 'a plain-text client must still get the code');

const opened = openedEmail({
  label: 'Agency',
  organisation: 'Agency Ltd',
  scopes: ['contact'],
  views: 2,
  maxViews: 3,
  agent: 'Chrome on Windows',
});
assert.match(opened.text, /2 of 3/, 'view accounting must survive into the text part');
assert.doesNotMatch(opened.html, /verified/i, 'an unverified open must not claim an address was verified');

for (const { id, mail: built } of previews()) {
  // No <style> block: Gmail drops it, and the dashboard preview iframe runs
  // under a `style-src 'self'` CSP that would refuse it.
  assert.doesNotMatch(built.html, /<style/i, `${id}: styling must be inline attributes only`);
  // No remote assets: every client blocks them until the reader opts in.
  assert.doesNotMatch(built.html, /(?:src|url\()\s*=?\s*["'(]?https?:/i, `${id}: no remote images`);
  assert.ok(built.text.length > 80, `${id}: the text part must be a real message`);
  assert.ok(built.subject.length > 0 && built.subject.length < 120, `${id}: sane subject length`);
}

/* --- escaping ------------------------------------------------------------ */

// A label is whatever was typed into the issue form.
const hostile = openedEmail({
  label: '<script>alert(1)</script>',
  organisation: '" onerror="alert(2)',
  scopes: ['contact'],
  views: 1,
  maxViews: null,
  agent: 'curl',
});
assert.doesNotMatch(hostile.html, /<script>/, 'a label must not be able to inject an element');
assert.ok(hostile.html.includes('&lt;script&gt;'), 'it should appear escaped instead');
assert.doesNotMatch(hostile.html, /" onerror="/, 'an organisation must not be able to break out of an attribute');

console.log('mail: ok');
