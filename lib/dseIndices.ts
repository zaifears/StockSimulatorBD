export type DseIndexCode = 'DSEX' | 'DS30' | 'DSES';
export type DseIndexRange = '1W' | '1M' | '3M' | '1Y';

export const DSE_INDEX_CODES: readonly DseIndexCode[] = ['DSEX', 'DS30', 'DSES'] as const;
export const DSE_INDEX_RANGES: readonly DseIndexRange[] = ['1W', '1M', '3M', '1Y'] as const;

export interface DseIndexMeta {
  code: DseIndexCode;
  slug: string;
  name: string;
  tagline: string;
  description: string;
  launched: string;
  constituents: string;
  methodology: string;
  seoTitle: string;
  seoDescription: string;
  faqs: Array<{ q: string; a: string }>;
}

export const DSE_INDICES: Record<DseIndexCode, DseIndexMeta> = {
  DSEX: {
    code: 'DSEX',
    slug: 'dsex',
    name: 'DSE Broad Index (DSEX)',
    tagline: 'The primary benchmark of the Dhaka Stock Exchange',
    description:
      'DSEX is the flagship broad market index of the Dhaka Stock Exchange, tracking roughly 97% of the total equity market capitalization across Bangladesh.',
    launched: 'January 28, 2013',
    constituents: 'Broad DSE equity market (~97% of free-float market cap)',
    methodology: 'Free-float adjusted market-capitalization weighted (designed with S&P Dow Jones Indices)',
    seoTitle: 'DSEX Index Today — Live Chart & Historical Performance | StockSimulatorBD',
    seoDescription:
      'Track the Dhaka Stock Exchange Broad Index (DSEX) with interactive 1W, 1M, 3M, and 1Y historical charts, live session changes, and market context on StockSimulatorBD.',
    faqs: [
      {
        q: 'What is DSEX on the Dhaka Stock Exchange?',
        a: 'DSEX is the primary benchmark index of the Dhaka Stock Exchange (DSE). Launched in January 2013 with S&P Dow Jones Indices, it measures the overall performance of the broad Bangladesh equity market.',
      },
      {
        q: 'How often does the DSEX chart update?',
        a: 'During DSE trading hours (Sunday to Thursday, 10:00 AM to 2:20 PM BST), DSEX index values refresh live, while the 1W view shows intraday points across the latest five trading sessions and 1M/3M/1Y show daily closes.',
      },
    ],
  },
  DS30: {
    code: 'DS30',
    slug: 'ds30',
    name: 'DSE 30 Blue-Chip Index (DS30)',
    tagline: 'The 30 leading investable blue-chip companies on DSE',
    description:
      'DS30 tracks 30 large, liquid, and financially sound companies listed on the Dhaka Stock Exchange, serving as Bangladesh’s core blue-chip investable benchmark.',
    launched: 'January 28, 2013',
    constituents: '30 leading liquid blue-chip equities (rebalanced semi-annually)',
    methodology: 'Free-float market-cap weighted with strict liquidity, profitability, and float-cap filters',
    seoTitle: 'DS30 Index Today — Live Blue-Chip Chart & History | StockSimulatorBD',
    seoDescription:
      'View the DSE 30 (DS30) blue-chip index live value and interactive 1W, 1M, 3M, and 1Y historical charts for Bangladesh’s top 30 Dhaka Stock Exchange stocks.',
    faqs: [
      {
        q: 'Which companies are included in the DS30 index?',
        a: 'DS30 consists of 30 top-tier, liquid companies on the Dhaka Stock Exchange that meet DSE and S&P Dow Jones criteria for market capitalization, trading liquidity, and positive profitability.',
      },
      {
        q: 'How is DS30 different from DSEX?',
        a: 'DSEX reflects the entire broad DSE market, whereas DS30 narrows the focus to the 30 largest and most liquid blue-chip companies, making it a closer gauge of institutional-grade stocks.',
      },
    ],
  },
  DSES: {
    code: 'DSES',
    slug: 'dses',
    name: 'DSE Shariah Index (DSES)',
    tagline: 'Shariah-compliant equity benchmark of the Dhaka Stock Exchange',
    description:
      'DSES is a subset of the DSEX broad index composed exclusively of Dhaka Stock Exchange companies screened for compliance with Islamic Shariah principles.',
    launched: 'January 20, 2014',
    constituents: 'Shariah-screened DSEX companies (reviewed periodically)',
    methodology: 'Free-float market-cap weighted with sector and financial-ratio Shariah screening',
    seoTitle: 'DSES Shariah Index Today — Live Chart & History | StockSimulatorBD',
    seoDescription:
      'Track the DSE Shariah Index (DSES) live value and interactive 1W, 1M, 3M, and 1Y historical charts on StockSimulatorBD.',
    faqs: [
      {
        q: 'What is the DSES index on DSE?',
        a: 'DSES (DSE Shariah Index) is the Islamic Shariah-compliant benchmark of the Dhaka Stock Exchange, comprising DSEX stocks that pass business-activity and financial-ratio Shariah screens.',
      },
      {
        q: 'Why do new investors follow DSES alongside DSEX?',
        a: 'Investors seeking Shariah-compliant equities in Bangladesh use DSES to measure how Shariah-screened DSE stocks perform relative to the broader DSEX market.',
      },
    ],
  },
};

export function parseDseIndexCode(raw: string | null | undefined): DseIndexCode | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (upper === 'DSEX' || upper === 'DS30' || upper === 'DSES') {
    return upper;
  }
  return null;
}

export function parseDseIndexRange(raw: string | null | undefined): DseIndexRange | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  if (upper === '1W' || upper === '1M' || upper === '3M' || upper === '1Y') {
    return upper;
  }
  return null;
}

export function indexHref(code: DseIndexCode): string {
  return `/indices/${code.toLowerCase()}`;
}
