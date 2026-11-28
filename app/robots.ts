import { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/siteUrl';

export default function robots(): MetadataRoute.Robots {
  const baseUrl = SITE_URL;

  // Every crawler - search engines, AI answer engines, and everything else -
  // gets the exact same full access to content pages. No bot is singled out
  // for a reduced crawl budget, so ChatGPT/Claude/Perplexity etc. can see and
  // cite the site's content just as fully as Google can. /trade stays
  // disallowed for everyone (including AI bots) - it's a live, per-request
  // dynamic page, and repeated crawler hits on it churn ISR writes/revalidations
  // for zero SEO benefit. /api/, /admin/, /profile/, /auth/ etc. stay
  // disallowed too since they're non-content or login-gated.
  //
  // /auth is deliberately NOT disallowed. It is linked from the navbar, so
  // Google finds it; if robots.txt blocks the fetch, Google can't read the
  // page's noindex tag and reports "Indexed, though blocked by robots.txt".
  // It must stay crawlable and carry noindex (see app/auth/layout.tsx).
  //
  // /_next/ is deliberately NOT disallowed either. Google renders pages with the
  // JS/CSS chunks under /_next/static/; blocking them made Googlebot see every
  // page unstyled and without its client-rendered parts.
  const allow = [
    '/',
    '/about-us',
    '/blog',
    '/blog/',
    '/stocks',
    '/stocks/',
    '/boss',
    '/policy',
    '/llms.txt',
    '/llms-full.txt',
  ];
  const disallow = [
    '/api/',
    '/admin',
    '/admin/',
    '/profile',
    '/profile/',
    '/coins',
    '/coins/',
    '/portfolio',
    '/portfolio/',
    '/trade',
    '/trade/',
  ];

  return {
    rules: [
      {
        userAgent: '*',
        allow,
        disallow,
      },
      {
        // Explicitly named so it's unambiguous these are welcome, not just
        // caught by the wildcard - OpenAI, Anthropic, Perplexity, Google AI
        // training, and the common-crawl-derived corpora several other LLMs
        // train/ground on.
        userAgent: [
          'GPTBot',
          'ChatGPT-User',
          'OAI-SearchBot',
          'ClaudeBot',
          'Claude-SearchBot',
          'Claude-Web',
          'Claude-User',
          'anthropic-ai',
          'PerplexityBot',
          'Perplexity-User',
          'Google-Extended',
          'Applebot',
          'Applebot-Extended',
          'CCBot',
          'Bytespider',
          'Amazonbot',
          'meta-externalagent',
          'GrokBot',
          'xAI-Bot',
          'DuckAssistBot',
        ],
        allow,
        disallow,
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}