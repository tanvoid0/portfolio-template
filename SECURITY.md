# Security

## Reporting a problem

Use **Report a vulnerability** on this repository's Security tab, which keeps the
report private until there is a fix. Please do not open a public issue for it.

## Your own copy

- **Keep your copy private.** `instance/` and your commit history are about you.
- **Treat everything in `instance/` as public.** The site publishes it, apart
  from `record-seed.json`, which only starts the private record. Keep real
  private details out of every committed file, that one included, and enter them
  in the dashboard, which stores them in your database.
- Secrets go in `site/.env` or your host's settings, never in a committed file.
  `pnpm setup:secrets` writes the dashboard sign-in values for you.
- Run `pnpm guard` before you push. It finds private files, credentials and image
  metadata, but it cannot recognise your name or address.

## What reaches other companies

Nothing, until you add it. A database, email, a model service and page counting
are each switched on by you, and the site's privacy notice lists the ones that
are on. Claude Code itself sends what it reads to Anthropic.
