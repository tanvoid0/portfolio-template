/**
 * Stand-in for Astro's `astro:env/server` virtual module.
 *
 * The self-checks under `scripts/` import `src/lib` and `src/pages/api`
 * directly under plain `node`, outside Astro's build pipeline, so the virtual
 * module does not exist there. This provides the same shape, backed by
 * `process.env`.
 *
 * Every variable in the schema is optional, so there is nothing to validate —
 * the only job is to hand back the raw value. Bindings are declared with `let`
 * to match Astro's own generated module, which reassigns them once the adapter
 * supplies the runtime environment.
 *
 * Keep in sync with `env.schema` in astro.config.mjs. A name that exists there
 * and not here surfaces as `undefined` in the self-checks only.
 */

/** Call-time read. Astro's version resolves through the adapter; here it is just process.env. */
export const getSecret = (key) => process.env[key];

export let ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH;
export let SESSION_SECRET = process.env.SESSION_SECRET;
export let DATABASE_URI = process.env.DATABASE_URI;
export let MONGODB_URI = process.env.MONGODB_URI;
export let MONGODB_DB = process.env.MONGODB_DB;
export let GEMINI_API_KEY = process.env.GEMINI_API_KEY;
export let GEMINI_MODEL = process.env.GEMINI_MODEL;
export let LLM_BASE_URL = process.env.LLM_BASE_URL;
export let LLM_MODEL = process.env.LLM_MODEL;
export let LLM_API_KEY = process.env.LLM_API_KEY;
export let LLM_PROVIDER = process.env.LLM_PROVIDER;
export let SCREEN_MODEL = process.env.SCREEN_MODEL;
export let SCREEN_BASE_URL = process.env.SCREEN_BASE_URL;
export let GOOGLE_TRANSLATE_API_KEY = process.env.GOOGLE_TRANSLATE_API_KEY;
export let GMAIL_USER = process.env.GMAIL_USER;
export let GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD;
export let OWNER_EMAIL = process.env.OWNER_EMAIL;
export let GITHUB_TOKEN = process.env.GITHUB_TOKEN;
export let VERCEL_DEPLOY_HOOK_URL = process.env.VERCEL_DEPLOY_HOOK_URL;
export let N8N_WEBHOOK_URL = process.env.N8N_WEBHOOK_URL;
export let CRON_SECRET = process.env.CRON_SECRET;
export let INGEST_API_KEY = process.env.INGEST_API_KEY;
export let COMMAND_API_KEY = process.env.COMMAND_API_KEY;
export let BLOG_REVALIDATE_TOKEN = process.env.BLOG_REVALIDATE_TOKEN;
export let GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL;
export let IMAGE_BASE_URL = process.env.IMAGE_BASE_URL;
export let IMAGE_MODEL = process.env.IMAGE_MODEL;
export let PUBLIC_SITE_URL = process.env.PUBLIC_SITE_URL;
