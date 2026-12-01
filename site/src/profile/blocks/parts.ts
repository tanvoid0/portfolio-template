/** Which field of a collection plays which part, and its values as text. */

import { ts } from '@lib/i18n';
import { LOCALE } from '@lib/region';
import { baseLocale } from '../data/locales';
import type { Collection, LayoutSection } from '../data/schema';

export type Item = Collection['items'][number];

export function parts(section: LayoutSection, collection: Collection) {
  const named = section.fields ?? {};
  const ofType = (type: string) => collection.fields.find((field) => field.type === type)?.key;
  const texts = collection.fields.filter((field) => field.type === 'text').map((field) => field.key);
  const title = named.title ?? texts[0] ?? collection.fields[0]!.key;
  return {
    title,
    detail: named.detail ?? texts.find((key) => key !== title && key !== named.group),
    date: named.date ?? ofType('date'),
    value: named.value ?? ofType('number'),
    group: named.group,
    link: named.link ?? ofType('url'),
    image: named.image ?? ofType('image'),
  };
}

export const label = (collection: Collection, key: string): string =>
  ts((collection.fields.find((field) => field.key === key)?.label ?? key) as never, baseLocale);

export const show = (item: Item, key: string | undefined): string => {
  const value = key ? item[key] : undefined;
  return value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value);
};

/** `2028-02` as "Feb 2028". A bare year, or anything else, as written. */
export const readable = (value: string): string => {
  const month = value.match(/^(\d{4})-(\d{2})$/);
  return month ? new Date(Number(month[1]), Number(month[2]) - 1, 1).toLocaleDateString(LOCALE, { month: 'short', year: 'numeric' }) : value;
};

/** A link only where it is one: a stored `javascript:` address is not followed. */
export const href = (item: Item, key: string | undefined): string | undefined => {
  const value = show(item, key);
  return /^(https?:\/\/|mailto:|\/)/.test(value) ? value : undefined;
};
