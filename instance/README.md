# Your data

Everything about you is in this folder. The demo person is made up: replace it.

| File | What it is |
|---|---|
| `content.json` | Your public pages and CV, including any `collections`. Checked against `site/src/profile/data/schema.ts` |
| `layout.json` | Which sections each page shows, in order |
| `blocks/` | Optional components of your own, for a `custom` section |
| `settings.json` | Site address, locale, currency, region, which CV summary leads |
| `record-seed.json` | What the private record starts as. Committed: their name and town at most, nothing private |
| `showcase.json` | Project icons and screenshots, written by `pnpm sync:showcase` |
| `showcase-sources.json` | Repository addresses for projects the site must not link to |
| `public/` | Favicon, share cards, web manifest and project pictures |

Real private details (phone, address, salary) go in through the dashboard, which
keeps them in your database, or in `site/.data/` on your own machine. Neither is
committed.

Change these with `pnpm portfolio` (`schema`, `get`, `set`, `add`, `remove`, `design`,
`check`), which refuses what the schema refuses. A mistake made by hand stops
the build and names the field.

`settings.json` is read by browser code, so treat it as public.

## settings.json

| Key | Example | Effect |
|---|---|---|
| `demo` | `true` | The made-up person is still here. `init` removes it |
| `siteUrl` | `"https://you.example"` | Canonical links and sitemap. Empty uses the host's address |
| `locale` | `"en-GB"` | Dates, money and the spelling asked of the model |
| `currency` | `"GBP"` | Salaries read from adverts |
| `region` | `"uk"` | Turns on region-only features: `uk` adds the visa sponsor check |
| `look` | `"clean"` | `editorial`, `clean` or `technical`. Restart the dev server after changing |
| `colors` | `{"light":{"amber":"#8a3ffc"}}` | Overrides on top of the look |
| `mark` | `"initials"` | Favicon and wordmark: `initials` or `prompt` |
| `accessLinks` | `true` | Offers access links on the public pages |
| `pageViews` | `true` | Optional. Counts page views with Vercel Web Analytics, and the privacy notice says so |
| `privacy` | `{"authority":"the ICO"}` | Optional. `authority` and `legalBasis` for the privacy notice, which depend on your country |
| `summaryVariants` | see the file | Optional. Which of `profile.summaries` an advert gets |

`content.json` is the starting record. Once a database is connected, the stored
record wins, and edits go through the dashboard.
