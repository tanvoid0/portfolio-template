// @ts-check
import { definePortfolioConfig } from '@portfolio/core/config';

// The whole configuration — adapter, env schema, CSP, fonts, the shared
// routes — lives in @portfolio/core. This site supplies only `src/profile`,
// and `profile.config.mjs` inside it says which fonts to load, what canonical
// URL to fall back to, and which extra pages it adds.
//
// Something this site needs and the others do not goes here, on the returned
// object, before it is exported:
//
//   const config = await definePortfolioConfig();
//   config.integrations.push(mdx());
//   export default config;
export default await definePortfolioConfig();
