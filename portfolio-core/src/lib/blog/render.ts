/**
 * Markdown to the HTML a published post stores. The only module that knows
 * which markdown library does it.
 *
 * Pure JavaScript on purpose: a native binding or a `.wasm` file is not traced
 * into the serverless function, so publishing would fail only in production.
 * Hence `marked`, and shiki on its JavaScript regex engine.
 */

import { Marked } from 'marked';
import type { TocEntry } from './types';

/** Add a grammar here when a post needs it. Anything else renders as plain text. */
async function createHighlighter() {
  const { createHighlighterCore } = await import('shiki/core');
  const { createJavaScriptRegexEngine } = await import('shiki/engine/javascript');
  return await createHighlighterCore({
    engine: createJavaScriptRegexEngine({ forgiving: true }),
    themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
    langs: [
      import('shiki/langs/astro.mjs'),
      import('shiki/langs/c.mjs'),
      import('shiki/langs/cpp.mjs'),
      import('shiki/langs/csharp.mjs'),
      import('shiki/langs/css.mjs'),
      import('shiki/langs/dart.mjs'),
      import('shiki/langs/diff.mjs'),
      import('shiki/langs/docker.mjs'),
      import('shiki/langs/go.mjs'),
      import('shiki/langs/groovy.mjs'),
      import('shiki/langs/html.mjs'),
      import('shiki/langs/java.mjs'),
      import('shiki/langs/javascript.mjs'),
      import('shiki/langs/json.mjs'),
      import('shiki/langs/jsx.mjs'),
      import('shiki/langs/kotlin.mjs'),
      import('shiki/langs/markdown.mjs'),
      import('shiki/langs/powershell.mjs'),
      import('shiki/langs/python.mjs'),
      import('shiki/langs/rust.mjs'),
      import('shiki/langs/shellscript.mjs'),
      import('shiki/langs/sql.mjs'),
      import('shiki/langs/toml.mjs'),
      import('shiki/langs/tsx.mjs'),
      import('shiki/langs/typescript.mjs'),
      import('shiki/langs/xml.mjs'),
      import('shiki/langs/yaml.mjs'),
    ],
  });
}

let highlighter: ReturnType<typeof createHighlighter> | null = null;

const escape = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Undoes the escaping in rendered inline HTML, for a heading's plain text. */
const plain = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

/**
 * http, mail, phone, or an address with no scheme. `&` is refused before the
 * path starts because the browser decodes `&#106;avascript:` after us.
 */
const safeUrl = (href: string): boolean => /^(https?:\/\/|mailto:|tel:)|^[^:&]*([/?#]|$)/i.test(href);

export async function renderMarkdown(
  markdown: string,
): Promise<{ html: string; toc: TocEntry[]; wordCount: number; readingMinutes: number }> {
  const shiki = await (highlighter ??= createHighlighter());
  const languages = new Set(shiki.getLoadedLanguages());
  const toc: TocEntry[] = [];
  const ids = new Set<string>();

  const marked = new Marked({
    // A draft can be a model's work over somebody else's text, so raw HTML is
    // never read as HTML: it falls through to text and is escaped.
    tokenizer: { html: () => undefined, tag: () => undefined },
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const text = plain(inner);
        const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-') || 'section';
        let slug = base;
        for (let n = 1; ids.has(slug); n++) slug = `${base}-${n}`;
        ids.add(slug);
        toc.push({ depth, slug, text });
        return `<h${depth} id="${slug}">${inner}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const name = lang?.split(/\s/)[0].toLowerCase() ?? '';
        // Light is inline, dark is `--shiki-dark*` for the page's CSS.
        return shiki.codeToHtml(text, {
          lang: languages.has(name) ? name : 'text',
          themes: { light: 'github-light', dark: 'github-dark' },
        });
      },
      // `false` hands a safe one to marked's own renderer.
      link({ href, tokens }) {
        return safeUrl(href) ? false : this.parser.parseInline(tokens);
      },
      image({ href, text }) {
        return safeUrl(href) ? false : escape(text);
      },
    },
  });
  const html = await marked.parse(markdown);

  const words = markdown.replace(/\]\([^)]*\)/g, ']').match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu)?.length ?? 0;
  return { html, toc, wordCount: words, readingMinutes: Math.max(1, Math.ceil(words / 220)) };
}
