/**
 * Where the owner is, from `instance/settings.json`: how dates and money are
 * written, which spelling a model is asked for, and which region-only features
 * apply.
 *
 * Browser scripts import this, so that file is public. Nothing private goes in it.
 */

import settings from '@instance/settings.json' with { type: 'json' };

export const LOCALE: string = settings.locale;
export const CURRENCY: string = settings.currency;
/** Turns on region-only features: `uk` has the sponsor register check. */
export const REGION: string = settings.region;

/** "British English" for `en-GB`, for a model prompt. */
export const SPELLING = new Intl.DisplayNames(['en'], { type: 'language' }).of(LOCALE) ?? 'English';

export const CURRENCY_SYMBOL =
  new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CURRENCY, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0)
    .find((part) => part.type === 'currency')?.value ?? CURRENCY;
