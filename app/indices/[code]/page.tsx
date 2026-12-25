import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { ArrowLeft, ArrowRight, Calendar, Layers, ShieldCheck } from 'lucide-react';
import {
  DSE_INDICES,
  DSE_INDEX_CODES,
  indexHref,
  parseDseIndexCode,
  type DseIndexCode,
} from '@/lib/dseIndices';
import IndexHistoryChart from '@/components/indices/IndexHistoryChart';
import { SITE_URL, absoluteUrl } from '@/lib/siteUrl';

export const dynamic = 'force-static';
export const revalidate = 86400; // 24 hours
export const dynamicParams = false;

type RouteParams = {
  code: string;
};

type IndexPageProps = {
  params: Promise<RouteParams>;
};

export async function generateStaticParams(): Promise<RouteParams[]> {
  return DSE_INDEX_CODES.map((code) => ({ code: code.toLowerCase() }));
}

export async function generateMetadata({ params }: IndexPageProps): Promise<Metadata> {
  const { code: rawCode } = await params;
  const code = parseDseIndexCode(rawCode);
  if (!code) {
    return {
      title: 'Index Not Found | StockSimulatorBD',
      robots: { index: false, follow: true },
    };
  }

  const meta = DSE_INDICES[code];
  const canonicalUrl = absoluteUrl(indexHref(code));

  return {
    title: meta.seoTitle,
    description: meta.seoDescription,
    alternates: { canonical: canonicalUrl },
    openGraph: {
      title: meta.seoTitle,
      description: meta.seoDescription,
      url: canonicalUrl,
      siteName: 'StockSimulatorBD',
      type: 'website',
    },
    twitter: {
      card: 'summary_large_image',
      title: meta.seoTitle,
      description: meta.seoDescription,
    },
  };
}

export default async function DseIndexPage({ params }: IndexPageProps) {
  const { code: rawCode } = await params;
  const code = parseDseIndexCode(rawCode);
  if (!code) {
    notFound();
  }

  const canonicalSlug = code.toLowerCase();
  if (rawCode !== canonicalSlug) {
    permanentRedirect(indexHref(code));
  }

  const meta = DSE_INDICES[code];
  const pageUrl = absoluteUrl(indexHref(code));
  const otherIndices: DseIndexCode[] = DSE_INDEX_CODES.filter((c) => c !== code);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_URL },
          { '@type': 'ListItem', position: 2, name: 'DSE Stocks', item: absoluteUrl('/stocks') },
          { '@type': 'ListItem', position: 3, name: meta.name, item: pageUrl },
        ],
      },
      {
        '@type': 'WebPage',
        '@id': `${pageUrl}#webpage`,
        url: pageUrl,
        name: meta.seoTitle,
        description: meta.seoDescription,
        isPartOf: { '@id': `${SITE_URL}/#website` },
      },
      {
        '@type': 'FAQPage',
        mainEntity: meta.faqs.map((f) => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a },
        })),
      },
    ],
  };

  return (
    <main className="min-h-screen bg-white dark:bg-[#090E17] text-gray-800 dark:text-gray-200">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-16 pb-12 sm:pt-24 sm:pb-16 space-y-5 sm:space-y-6">
        {/* Top Navigation Row */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Link
              href="/trade"
              className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[34px] px-3.5 py-2 sm:py-1.5 rounded-xl text-xs font-bold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800 hover:bg-gray-200/70 dark:hover:bg-gray-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 active:scale-[0.98]"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Market Board
            </Link>
            <Link
              href="/stocks"
              className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[34px] px-3 py-2 sm:py-1.5 rounded-xl text-xs font-bold text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Stock Directory
            </Link>
          </div>

          <Link
            href="/trade"
            className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[34px] px-4 py-2 sm:py-1.5 rounded-xl text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 transition-colors shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 active:scale-[0.98]"
          >
            Practice Trading DSE
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {/* Heading */}
        <header className="space-y-1.5">
          <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-gray-900 dark:text-white break-words">
            {meta.name}
          </h1>
          <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400 max-w-3xl">
            {meta.description}
          </p>
        </header>

        {/* Interactive Historical Chart */}
        <IndexHistoryChart code={code} />

        {/* Index Facts Grid */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
          <div className="p-4 rounded-2xl bg-gray-50/80 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800">
            <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
              <Calendar className="w-3.5 h-3.5 text-blue-500" />
              Launched
            </div>
            <p className="mt-1.5 text-sm font-bold text-gray-900 dark:text-white">{meta.launched}</p>
          </div>
          <div className="p-4 rounded-2xl bg-gray-50/80 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800">
            <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
              <Layers className="w-3.5 h-3.5 text-blue-500" />
              Constituents
            </div>
            <p className="mt-1.5 text-sm font-semibold text-gray-900 dark:text-white">{meta.constituents}</p>
          </div>
          <div className="p-4 rounded-2xl bg-gray-50/80 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800">
            <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-500" />
              Methodology
            </div>
            <p className="mt-1.5 text-sm font-semibold text-gray-900 dark:text-white">{meta.methodology}</p>
          </div>
        </section>

        {/* Other DSE Benchmarks */}
        <section className="pt-2">
          <h2 className="text-base font-bold text-gray-900 dark:text-white mb-3">
            Compare other DSE benchmarks
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {otherIndices.map((otherCode) => {
              const other = DSE_INDICES[otherCode];
              return (
                <Link
                  key={otherCode}
                  href={indexHref(otherCode)}
                  className="group p-4 rounded-2xl bg-white dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800 hover:border-blue-400/60 dark:hover:border-blue-500/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-sm font-extrabold text-gray-900 dark:text-white group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                      {other.name}
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{other.tagline}</p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-gray-400 group-hover:text-blue-500 group-hover:translate-x-0.5 transition-transform motion-reduce:transition-none shrink-0" />
                </Link>
              );
            })}
          </div>
        </section>

        {/* Concise FAQ for Students & New Investors */}
        <section className="pt-2 space-y-3">
          <h2 className="text-base font-bold text-gray-900 dark:text-white">
            Frequently asked questions
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {meta.faqs.map((faq) => (
              <div
                key={faq.q}
                className="p-4 rounded-2xl bg-gray-50/70 dark:bg-[#161B22] border border-gray-200/80 dark:border-gray-800"
              >
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">{faq.q}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-gray-600 dark:text-gray-400">
                  {faq.a}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
