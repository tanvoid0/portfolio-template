/**
 * A public page, read by this server as text: the assistant's `fetch_url` and
 * the blog writer's links.
 *
 * The address is somebody else's choice (a model's, or a link in pasted notes),
 * so `safeUrl` decides what may be aimed at, the name is resolved and every
 * address it gives must be public, and redirects are followed by hand so each
 * hop is tested BEFORE it is requested.
 *
 * ponytail: `fetch` resolves the name again after this check, so a DNS rebind
 * between the two gets through. Pinning the address needs a custom dispatcher
 * (undici), which is a dependency.
 */

import { LOCALE } from './region';
import { lookup } from 'node:dns/promises';
import { privateHost, safeUrl } from './chat/tools';
import { toPlainText } from './jobs';

const PAGE_BYTES = 400_000;
const PAGE_TEXT = 20_000;
const HOPS = 5;

/** Public IPv6 is all under 2000::/3, which also rules out loopback, mapped and local forms. */
const privateAddress = (address: string): boolean =>
  address.includes(':') ? !/^[23]/.test(address) : privateHost(address);

async function checked(raw: unknown): Promise<URL> {
  const url = safeUrl(raw);
  const found = await lookup(url.hostname, { all: true }).catch(() => {
    throw new Error(`Could not find ${url.hostname}.`);
  });
  if (found.some(({ address }) => privateAddress(address))) {
    throw new Error(`${url.hostname} resolves to a local or private address, and this server will not fetch one.`);
  }
  return url;
}

export async function fetchPage(
  raw: unknown,
  cap = PAGE_TEXT,
): Promise<{ source: string; text: string; truncated: boolean }> {
  let url = await checked(raw);
  const signal = AbortSignal.timeout(15_000);

  for (let hop = 0; hop <= HOPS; hop++) {
    let response: Response;
    try {
      response = await fetch(url, {
        redirect: 'manual',
        signal,
        headers: {
          accept: 'text/html,application/xhtml+xml,text/plain',
          'accept-language': `${LOCALE},en;q=0.9`,
          'user-agent': 'Mozilla/5.0 (compatible; PortfolioDashboard/1.0)',
        },
      });
    } catch (error) {
      throw new Error(`Could not reach ${url.hostname}: ${(error as Error).message}.`);
    }

    const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
    if (next) {
      url = await checked(new URL(next, url).href);
      continue;
    }
    if (!response.ok) throw new Error(`${url.hostname} answered ${response.status}.`);

    const type = response.headers.get('content-type') ?? '';
    if (type && !/text|html|json|xml/i.test(type)) throw new Error(`${url.hostname} sent ${type}, which is not text.`);
    const body = (await response.text()).slice(0, PAGE_BYTES);
    // Plain text is left alone: a source file is full of things that look like tags.
    const text = /text\/(plain|markdown)/i.test(type) ? body.trim() : toPlainText(body);
    return { source: url.href, text: text.slice(0, cap), truncated: text.length > cap };
  }
  throw new Error(`${url.hostname} redirected more than ${HOPS} times.`);
}
