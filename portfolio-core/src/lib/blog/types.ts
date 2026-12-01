/** The shapes of a blog post. @see ./store.ts */

export interface PostDraft {
  title: string;
  description: string;
  markdown: string;
  category: string;
  tags: string[];
  series?: string;
  part?: number;
  cover?: { mediaId: string; alt: string };
  seoTitle?: string;
}

export interface TocEntry {
  depth: number;
  slug: string;
  text: string;
}

/** The draft as it was when published, plus what rendering it produced. */
export interface PublishedPost extends PostDraft {
  html: string;
  toc: TocEntry[];
  wordCount: number;
  readingMinutes: number;
  /** The first publish, kept across later ones. */
  publishedAt: string;
  updatedAt: string;
}

export interface Post {
  id: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
  /** Set by the first publish and never cleared: from then on the slug is a URL somebody may hold. */
  firstPublishedAt?: string;
  draft: PostDraft;
  published?: PublishedPost;
  source: { mode: 'topic' | 'material' | 'manual'; input: string };
  thread: { role: string; text: string; at: string }[];
}

/** What a visitor may read: nothing of the draft, the source or the thread. */
export interface PublicPost extends PublishedPost {
  id: string;
  slug: string;
  views: number;
}

/* What the writer passes to and fro. @see ./ai.ts */

export type PostKind = 'article' | 'tutorial';

export interface PostPlan {
  title: string;
  slug: string;
  description: string;
  category: string;
  tags: string[];
  /** A markdown list of the headings and what each covers. */
  outline: string;
}

export interface WrittenDraft extends Omit<PostPlan, 'outline'> {
  markdown: string;
  seoTitle: string;
}

/** The fields a follow-up instruction may change. */
export type Revisable = Pick<PostDraft, 'title' | 'description' | 'markdown' | 'category' | 'tags' | 'seoTitle'>;
