/**
 * The post editor: the fields, the markdown with its server-rendered preview,
 * and the images. State is `./store.ts`.
 */

import type { FunctionComponent, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import * as profileImages from '@profile/images.mjs';
import { POST_STATES, postState } from '@lib/blog/status';
import type { MediaSource } from '@lib/blog/media';
import { guardUnsaved, toast } from '@core/scripts/shell';
import { Badge } from '@core/ui/Badge.tsx';
import { Field } from '@core/ui/Field.tsx';
import { button } from '@core/ui/button';
import { empty } from '@core/ui/empty';
import { boot } from '../boot';
import { BusyButton, useAction } from '../document/shared';
import { AiPanel } from './AiPanel';
import { loadImage, uploadImage, type Uploaded } from './images';
import * as store from './store';
import { dirty, edit, form, loaded, post, views, type Form } from './store';

/** A profile draws its own cover card or has none. */
const { postCard } = profileImages as {
  postCard?: (input: { title: string; category: string; tags: string[]; author: string; host: string }) => string;
};

const typed = (event: Event): string => (event.currentTarget as HTMLInputElement).value;

interface TextProps {
  label: string;
  name: Exclude<keyof Form, 'cover'>;
  hint?: string;
  rows?: number;
  type?: string;
  readOnly?: boolean;
  maxLength?: number;
  min?: number;
}

/** One text field of the form. `rows` makes it a textarea. */
function Text({ label, name, hint, ...rest }: TextProps) {
  const Control = (rest.rows ? 'textarea' : 'input') as unknown as FunctionComponent<Record<string, unknown>>;
  return (
    <Field label={label} hint={hint}>
      <Control class="field mt-1.5" value={form.value[name]} onInput={(e: Event) => edit({ [name]: typed(e) })} {...rest} />
    </Field>
  );
}

function Actions() {
  const [busy, run] = useAction();
  const current = post.value;
  const published = current?.published;
  const state = POST_STATES[postState(Boolean(published), current?.updatedAt !== published?.updatedAt)];
  const save = () =>
    run(async () => {
      await store.save();
      toast('Saved. Not public until you publish.');
    });

  /* `s` from the shell's shortcuts, and Ctrl or Cmd+S for when the caret is in a field. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 's' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      void save();
    };
    addEventListener('keydown', onKey);
    addEventListener('shortcut:save', save);
    return () => {
      removeEventListener('keydown', onKey);
      removeEventListener('shortcut:save', save);
    };
  }, []);

  return (
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="flex flex-wrap items-center gap-3 text-sm text-ink-dim" role="status">
        <Badge tone={state.tone}>{state.label}</Badge>
        {current && <span class="tabular-nums">{views.value} views</span>}
        {dirty.value && <span class="text-caution">Not saved</span>}
      </p>
      <div class="flex flex-wrap gap-2">
        {published && (
          <a href={`/blog/${current!.slug}`} target="_blank" rel="noopener" class={button()}>
            View live
          </a>
        )}
        {current && (
          <BusyButton class={button({ variant: 'danger' })} busy={busy} onClick={() => run(store.remove)}>
            Delete
          </BusyButton>
        )}
        {published && (
          <BusyButton class={button()} busy={busy} onClick={() => run(store.unpublish)}>
            Unpublish
          </BusyButton>
        )}
        <BusyButton class={button()} busy={busy} onClick={save}>
          Save draft
        </BusyButton>
        <BusyButton class={button({ variant: 'primary' })} busy={busy} onClick={() => run(store.publish)}>
          Publish
        </BusyButton>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* images                                                                      */
/* -------------------------------------------------------------------------- */

interface PanelProps {
  /** Hands the picker something to draw, from wherever it came. */
  take: (make: () => Promise<ImageBitmap | HTMLImageElement>, source: MediaSource) => void;
  busy: boolean;
  author: string;
}

interface Source {
  id: string;
  label: string;
  Panel: (props: PanelProps) => JSX.Element;
}

function UploadPanel({ take, busy }: PanelProps) {
  return (
    <Field label="Image file" hint="PNG, JPEG or WebP. Resized and stripped of camera data before it is sent.">
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        class="field mt-1.5"
        disabled={busy}
        onChange={(e) => {
          const input = e.currentTarget;
          const file = input.files?.[0];
          if (file) take(() => createImageBitmap(file), 'upload');
          input.value = '';
        }}
      />
    </Field>
  );
}

function CardPanel({ take, busy, author }: PanelProps) {
  const draw = () => {
    const { title, category, tags } = form.value;
    if (!title.trim()) return toast('Give the post a title first.', 'error');
    const svg = postCard!({
      title,
      category,
      tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
      author,
      host: new URL(import.meta.env.SITE ?? location.origin).host,
    });
    take(() => loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`), 'card');
  };
  return (
    <div>
      <p class="text-sm text-ink-dim">A free card in the site's colours, drawn from the title, category and tags.</p>
      <BusyButton class={button({ class: 'mt-3' })} busy={busy} onClick={draw}>
        Draw card
      </BusyButton>
    </div>
  );
}

/** A picture from a model: looked at here first, and only a kept one is uploaded. */
function generator(id: 'gemini' | 'local') {
  return function GeneratePanel({ take, busy }: PanelProps) {
    const [generating, run] = useAction();
    const [own, setPrompt] = useState<string | null>(null);
    const [url, setUrl] = useState('');
    const { title, category, tags } = form.value;
    const about = [category, tags].filter(Boolean).join(', ');
    const suggestion = title
      ? `Editorial cover illustration for a technical blog post titled "${title}"${about ? `, about ${about}` : ''}. Flat, abstract and calm, with no text or lettering. 16:9.`
      : '';
    const prompt = own ?? suggestion;
    const make = () =>
      run(async () => {
        if (!prompt.trim()) return toast('Describe the picture first.', 'error');
        setUrl(await store.generateImage(id, prompt));
      });

    return (
      <div>
        <Field label="Image prompt" hint={id === 'gemini' ? 'Gemini bills every image it generates.' : 'Runs on your own image server.'}>
          <textarea class="field mt-1.5" rows={3} value={prompt} onInput={(e) => setPrompt(typed(e))} />
        </Field>
        <BusyButton class={button({ class: 'mt-3' })} busy={generating} onClick={make}>
          Generate
        </BusyButton>
        {url && (
          <div class="mt-4">
            <img src={url} alt="Generated image, not kept yet" class={shot} />
            <button
              type="button"
              class={button({ size: 'sm', class: 'mt-3' })}
              disabled={busy}
              onClick={() => {
                take(() => loadImage(url), id);
                setUrl('');
              }}
            >
              Keep this image
            </button>
          </div>
        )}
      </div>
    );
  };
}

/** Where an image can come from. A new source is an entry here: the upload and what follows are shared. */
const SOURCES: Source[] = [
  { id: 'upload', label: 'Upload', Panel: UploadPanel },
  ...(postCard ? [{ id: 'card', label: 'Cover card', Panel: CardPanel }] : []),
  { id: 'gemini', label: 'Gemini (billed per image)', Panel: generator('gemini') },
  { id: 'local', label: 'Local model', Panel: generator('local') },
];

/** The generated ones need a server set up for them. Until it says so, they are off. */
function useUnavailable(): Record<string, string> {
  const [reasons, setReasons] = useState<Record<string, string>>({ gemini: 'Checking', local: 'Checking' });
  useEffect(() => {
    store.imageSources().then(
      (sources) => setReasons(Object.fromEntries(sources.flatMap((s) => (s.reason ? [[s.id, s.reason]] : [])))),
      (error: Error) => setReasons({ gemini: error.message, local: error.message }),
    );
  }, []);
  return reasons;
}

const shot = 'h-auto w-full max-w-md outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10';
const choice = (on: boolean) => button({ size: 'sm', variant: on ? 'primary' : 'secondary' });

function Images({ author, insert }: { author: string; insert: (markdown: string) => void }) {
  const [tab, setTab] = useState(SOURCES[0]!.id);
  const [busy, run] = useAction();
  const [image, setImage] = useState<Uploaded | null>(null);
  const [alt, setAlt] = useState('');
  const cover = form.value.cover;
  const unavailable = useUnavailable();
  const { Panel } = SOURCES.find((source) => source.id === tab)!;

  const take: PanelProps['take'] = (make, source) =>
    void run(async () => {
      setImage(await uploadImage(await make(), source));
      setAlt(source === 'card' ? form.value.title : '');
    });

  return (
    <section class="panel p-4 sm:p-6">
      <h2 class="placard mb-4">Images</h2>

      {cover ? (
        <div class="mb-6">
          {cover.url && <img src={cover.url} alt={cover.alt} class={shot} />}
          <Field label="Cover alt text" class="mt-3 max-w-md">
            <input class="field mt-1.5" value={cover.alt} onInput={(e) => edit({ cover: { ...cover, alt: typed(e) } })} />
          </Field>
          <button type="button" class={button({ variant: 'danger', size: 'sm', class: 'mt-3' })} onClick={() => edit({ cover: null })}>
            Remove cover
          </button>
        </div>
      ) : (
        <p class={`${empty} mb-4`}>No cover image yet.</p>
      )}

      <div class="mb-3 flex flex-wrap gap-2">
        {SOURCES.map((source) => (
          <button
            key={source.id}
            type="button"
            aria-pressed={source.id === tab}
            class={choice(source.id === tab)}
            disabled={Boolean(unavailable[source.id])}
            onClick={() => setTab(source.id)}
          >
            {source.label}
          </button>
        ))}
      </div>
      {SOURCES.filter((source) => unavailable[source.id]).map((source) => (
        <p key={source.id} class="mb-2 text-xs text-ink-faint">
          {source.label}: {unavailable[source.id]}
        </p>
      ))}
      <Panel key={tab} take={take} busy={busy} author={author} />
      {busy && (
        <p class="mt-3 text-sm text-ink-dim" role="status">
          Uploading
        </p>
      )}

      {image && (
        <div class="mt-4">
          <img src={image.url} alt={alt} class={shot} />
          <Field label="Alt text" hint="What the picture shows, for someone who cannot see it." class="mt-3 max-w-md">
            <input class="field mt-1.5" value={alt} onInput={(e) => setAlt(typed(e))} />
          </Field>
          <div class="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              class={button({ size: 'sm' })}
              onClick={() => {
                edit({ cover: { mediaId: image.id, url: image.url, alt } });
                setImage(null);
              }}
            >
              Use as cover
            </button>
            <button
              type="button"
              class={button({ size: 'sm' })}
              onClick={() => {
                insert(`![${alt.replace(/[[\]]/g, '')}](${image.url})`);
                setImage(null);
              }}
            >
              Insert into text
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* body                                                                        */
/* -------------------------------------------------------------------------- */

/** The server renders it, with the code publishing uses, so the preview is what gets published. */
function usePreview(markdown: string): string {
  const [html, setHtml] = useState('');
  useEffect(() => {
    if (!loaded.value) return;
    let stale = false;
    const timer = setTimeout(() => {
      store.preview(markdown).then(
        (next) => !stale && setHtml(next),
        (error: Error) => !stale && toast(error.message, 'error'),
      );
    }, 500);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [markdown, loaded.value]);
  return html;
}

export default function BlogEditor({ author }: { author: string }) {
  const [showPreview, setShowPreview] = useState(false);
  const body = useRef<HTMLTextAreaElement>(null);
  const html = usePreview(form.value.markdown);

  useEffect(() => {
    guardUnsaved(() => dirty.value);
    return boot(store.load);
  }, []);

  /* Where the caret was left, on a line of its own. */
  const insert = (snippet: string) => {
    const { markdown } = form.value;
    const at = body.current?.selectionStart ?? markdown.length;
    edit({ markdown: `${markdown.slice(0, at)}\n\n${snippet}\n\n${markdown.slice(at)}` });
    toast('Added to the text.');
  };

  if (!loaded.value) {
    return (
      <p class={empty} role="status">
        Loading
      </p>
    );
  }
  const locked = Boolean(post.value?.firstPublishedAt);
  const side = (preview: boolean, label: string) => (
    <button type="button" aria-pressed={showPreview === preview} class={choice(showPreview === preview)} onClick={() => setShowPreview(preview)}>
      {label}
    </button>
  );

  return (
    <div class="space-y-6">
      <Actions />
      <AiPanel />

      <section class="panel grid gap-4 p-4 sm:grid-cols-2 sm:p-6">
        <Field label="Title">
          <input class="field mt-1.5" value={form.value.title} onInput={(e) => store.retitle(typed(e))} />
        </Field>
        <Text
          label="Slug"
          name="slug"
          maxLength={80}
          readOnly={locked}
          hint={locked ? 'Locked: somebody may hold this address.' : 'The end of the address, after /blog/.'}
        />
        <div class="sm:col-span-2">
          <Text label="Description" name="description" rows={2} hint="Shown in the list, search results and link previews." />
        </div>
        <Text label="Category" name="category" />
        <Text label="Tags" name="tags" hint="Separated by commas." />
        <Text label="Series" name="series" />
        <Text label="Part" name="part" type="number" min={1} />
        <div class="sm:col-span-2">
          <Text label="SEO title" name="seoTitle" hint="Left empty, it is the title and your name." />
        </div>
      </section>

      <section class="panel p-4 sm:p-6">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 class="placard">Body</h2>
          {/* Side by side from `xl`; below it, one at a time. */}
          <div class="flex gap-2 xl:hidden">
            {side(false, 'Write')}
            {side(true, 'Preview')}
          </div>
        </div>
        <div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <textarea
            ref={body}
            aria-label="Markdown"
            class={`field !mt-0 h-[32rem] min-w-0 font-mono ${showPreview ? 'max-xl:hidden' : ''}`}
            placeholder="Write in markdown"
            value={form.value.markdown}
            onInput={(e) => edit({ markdown: typed(e) })}
          />
          <div
            aria-label="Preview"
            role="region"
            tabIndex={0}
            class={`prose h-[32rem] min-w-0 overflow-y-auto border border-line p-4 ${showPreview ? '' : 'max-xl:hidden'}`}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      </section>

      <Images author={author} insert={insert} />
    </div>
  );
}
