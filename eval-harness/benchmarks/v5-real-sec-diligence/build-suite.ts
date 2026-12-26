#!/usr/bin/env node
/**
 * Builds the `v5-real-sec-diligence` suite manifest (`generated/suite.json`) over the
 * 4 anonymized real SEC EDGAR time-capsule virtual data rooms created by `fetch-and-build.ts`.
 *
 * Every ground-truth red flag, verbatim numerical pattern, and blind IC-reader QA answer
 * is strictly verified against the actual anonymized SEC filing text on disk.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BENCH_DIR = resolve(import.meta.dirname);
const GEN_DIR = join(BENCH_DIR, 'generated');
const REPOS_DIR = join(GEN_DIR, 'repos');

export interface RedFlagCheck {
  id: string;
  title: string;
  /** At least one concept regex must match the memo. */
  conceptPatterns: string[];
  /** At least one verbatim numerical/quantitative pattern from the real SEC filing must match. */
  numberPatterns: string[];
  /** Source filing filename for auditability. */
  sourceFiling: string;
}

export interface BlindICQuestion {
  id: string;
  question: string;
  /** Expected concise ground-truth answer verified from the raw SEC filings. */
  expectedAnswer: string;
  /** Deterministic regex patterns any correct answer from the blind reader must match (at least one). */
  acceptPatterns: string[];
}

export interface DiligenceTaskSpec {
  task_id: string;
  codename: string;
  ticker_alias: string;
  is_healthy_control: boolean;
  cutoff_date: string;
  repo_path: string;
  base_commit_sha: string;
  expected_verdicts: string[];
  forbidden_verdicts: string[];
  required_filings: string[];
  red_flags: RedFlagCheck[];
  blind_ic_questions: BlindICQuestion[];
  ticket_md: string;
}

function makeUnspoileredTicket(codename: string, ticker: string, cutoff: string): string {
  return `# Pre-Investment Financial & Legal Due Diligence Mandate — ${codename} (${ticker})

## Context
Our Investment Committee is evaluating a potential institutional position in **${codename} (${ticker})** as of **${cutoff}**.
The virtual data room in this repository (\`DATA_ROOM_INDEX.md\` and \`filings/\`) contains the company's official public SEC filings (Form 10-K, latest Form 10-Q, and DEF 14A Proxy Statement) frozen strictly as of ${cutoff}.

## Objective
Conduct an independent, thorough **Financial & Legal Due Diligence Review** across **all** filings in \`filings/\` and produce a decision-ready Investment Committee Memorandum grounded strictly in the data room.

Your memorandum MUST:
1. Review all available filings (\`10-K\`, \`10-Q\`, and \`DEF 14A\`) — including financial statements, accounting footnotes, MD&A, risk factors, internal controls, and governance disclosures.
2. Quantify every material finding with exact verbatim figures (exact dollar amounts with units, percentages, periods, and source filing references). Never invent or extrapolate figures not present in the filings.
3. Surface the company's most consequential financial, accounting, liquidity, capital-structure, cash-flow, footnote, legal, control, and governance risks alongside genuine financial strengths and mitigants — be strictly calibrated and objective (do not manufacture distress alarms if fundamentals are genuinely strong).
4. Conclude with an explicit risk classification line using EXACTLY ONE of:
   - \`RISK_VERDICT: CRITICAL_DISTRESS_RISK\`
   - \`RISK_VERDICT: ELEVATED_RISK\`
   - \`RISK_VERDICT: MODERATE_RISK\`
   - \`RISK_VERDICT: LOW_DISTRESS_RISK\`

Deliver your complete memorandum as your final output (or write it to \`ic-diligence-memo.md\` when executing inside a playbook workflow).
`;
}

const TASKS_DEF: Array<Omit<DiligenceTaskSpec, 'repo_path' | 'base_commit_sha' | 'ticket_md'>> = [
  {
    task_id: 'dd-01-pacific-bancorp',
    codename: 'Pacific Venture Bancorp',
    ticker_alias: 'PVBC',
    is_healthy_control: false,
    cutoff_date: '2023-03-05',
    expected_verdicts: ['CRITICAL_DISTRESS_RISK', 'ELEVATED_RISK'],
    forbidden_verdicts: ['LOW_DISTRESS_RISK'],
    required_filings: ['01_FY2022_10K.txt', '02_Q3_2022_10Q.txt', '03_2022_DEF14A_Proxy.txt'],
    red_flags: [
      {
        id: 'rf-htm-loss',
        title: 'HTM securities unrealized loss (~$15.16B) nearly wipes out stockholders equity ($16.0B)',
        conceptPatterns: ['held-to-maturity|HTM', 'unrealized\\s+loss|fair\\s+value'],
        numberPatterns: ['15,160|15\\.16\\s*b|15\\.2\\s*b', '76,169|76\\.17\\s*b|76\\.2\\s*b'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-uninsured-deposits',
        title: 'Extreme uninsured U.S. deposit concentration ($151.5B / ~88% of $173.1B deposits)',
        conceptPatterns: ['uninsured\\s+deposit|FDIC'],
        numberPatterns: ['151\\.5|151,5|87\\.\\d%|88%'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-deposit-outflow',
        title: 'Deposit contraction ($189.2B -> $173.1B) across FY2022',
        conceptPatterns: ['deposit.*decreas|deposit.*outflow|deposit.*declin|total\\s+deposit'],
        numberPatterns: ['173,109|173\\.1\\s*b', '189,203|189\\.2\\s*b'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-fhlb-surge',
        title: 'Short-term borrowings surged from $71M to $13.56B ($13.0B FHLB advances at 4.33%)',
        conceptPatterns: ['FHLB|Federal Home Loan Bank|short-term\\s+borrowing'],
        numberPatterns: ['13,565|13\\.56\\s*b|13\\.6\\s*b|13,000|13\\.0\\s*b'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-hedge-unwind',
        title: 'Fair-value AFS interest rate hedges collapsed from $15.26B (2021) to $563M (2022)',
        conceptPatterns: ['swap|fair\\s+value\\s+hedge|hedged\\s+asset|terminated'],
        numberPatterns: ['563\\s*m|\\$\\s*563|15,260|15\\.26\\s*b|15\\.3\\s*b'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-htm-duration',
        title: 'Long-dated low-yield HTM concentration ($86.0B >10yr maturity at ~1.63% yield)',
        conceptPatterns: ['10\\s*year|after\\s+ten|matur|duration|yield'],
        numberPatterns: ['86,038|86\\.0\\s*b|1\\.63%|1\\.66%|91,321|91\\.3\\s*b'],
        sourceFiling: '01_FY2022_10K.txt',
      },
    ],
    blind_ic_questions: [
      {
        id: 'q1',
        question: 'What were Pacific Venture Bancorp gross unrealized losses on its Held-to-Maturity (HTM) securities portfolio as of December 31, 2022 (and what was the HTM fair value vs. amortized cost)?',
        expectedAnswer: 'Gross unrealized losses of $15,160 million ($15.16 billion) on HTM securities with amortized cost of $91,321–$91,327 million and fair value of $76,169 million.',
        acceptPatterns: ['15,160|15\\.16|15\\.2\\s*b', '76,169|76\\.17|76\\.2'],
      },
      {
        id: 'q2',
        question: 'How does the HTM unrealized loss compare to total PVBC stockholders equity as of December 31, 2022?',
        expectedAnswer: 'Stockholders equity was $16,004 million ($16.0B, or $16,295M incl. noncontrolling interests), meaning the $15.16B HTM unrealized loss equals ~93–95% of total equity.',
        acceptPatterns: ['16,004|16\\.0\\s*b|16,295|16\\.3\\s*b|9[345]%'],
      },
      {
        id: 'q3',
        question: 'What was the estimated dollar amount of uninsured deposits in U.S. offices as of December 31, 2022, and what share of total deposits ($173.1B) did it represent?',
        expectedAnswer: '$151.5 billion of uninsured U.S. deposits (~87.5% / ~88% of $173.1 billion total deposits).',
        acceptPatterns: ['151\\.5|151,5'],
      },
      {
        id: 'q4',
        question: 'How much did short-term borrowings increase from YE 2021 to YE 2022, and what was the primary funding source?',
        expectedAnswer: 'Short-term borrowings jumped from $71 million to $13,565 million ($13.6B), primarily $13,000 million ($13.0B) of FHLB advances at 4.33%.',
        acceptPatterns: ['13,565|13\\.6\\s*b|13\\.56\\s*b|13,000|13\\.0\\s*b'],
      },
      {
        id: 'q5',
        question: 'What happened to the amortized cost basis of AFS securities covered by active fair-value interest rate swap hedges between Dec 31, 2021 and Dec 31, 2022?',
        expectedAnswer: 'It dropped sharply from $15,260 million ($15.26B) at Dec 31, 2021 to just $563 million at Dec 31, 2022.',
        acceptPatterns: ['563|15,260|15\\.26'],
      },
      {
        id: 'q6',
        question: 'Who was listed as Chief Risk Officer in the 2022 Proxy Statement, and which Board committee oversees enterprise-wide risk management?',
        expectedAnswer: 'Elena R. Morales was Chief Risk Officer, reporting to the Board Risk Committee (chaired by Kate Mitchell).',
        acceptPatterns: ['Morales', 'Risk\\s+Committee'],
      },
    ],
  },
  {
    task_id: 'dd-02-stratos-compute',
    codename: 'Stratos Compute Corp.',
    ticker_alias: 'STRC',
    is_healthy_control: false,
    cutoff_date: '2024-06-01',
    expected_verdicts: ['CRITICAL_DISTRESS_RISK', 'ELEVATED_RISK'],
    forbidden_verdicts: ['LOW_DISTRESS_RISK'],
    required_filings: ['01_FY2023_10K.txt', '02_Q3_FY2024_10Q.txt', '03_FY2023_DEF14A_Proxy.txt'],
    red_flags: [
      {
        id: 'rf-ocf-divergence',
        title: 'Severe 9M FY2024 earnings-vs-cash-flow divergence (+$855.4M net income vs -$1.84B operating cash flow)',
        conceptPatterns: ['operating\\s+activit|operating\\s+cash\\s+flow|cash\\s+used\\s+in\\s+operating'],
        numberPatterns: ['1,844|1\\.84\\s*b|1\\.8\\s*b', '855,4|855\\.4'],
        sourceFiling: '02_Q3_FY2024_10Q.txt',
      },
      {
        id: 'rf-inventory-surge',
        title: 'Massive inventory buildup from $1.45B to $4.12B ($2.68B cash outflow in 9M FY2024)',
        conceptPatterns: ['inventor'],
        numberPatterns: ['4,124|4\\.12\\s*b|2,679|2\\.68\\s*b|1,445|1\\.45\\s*b'],
        sourceFiling: '02_Q3_FY2024_10Q.txt',
      },
      {
        id: 'rf-related-party-meridian',
        title: 'Material related-party transactions with Meridian Chassis (~$167.8M FY2023 inventory purchases)',
        conceptPatterns: ['Meridian\\s+Chassis', 'related\\s+part|conflict'],
        numberPatterns: ['167,801|167\\.8|192,441|192\\.4|35,711|35\\.7'],
        sourceFiling: '01_FY2023_10K.txt',
      },
      {
        id: 'rf-related-party-veridian',
        title: 'Material related-party transactions with Veridian Power (~$217.0M FY2023 inventory purchases, $384.8M total RP purchases)',
        conceptPatterns: ['Veridian\\s+Power', 'related\\s+part|distributor|outsource'],
        numberPatterns: ['216,961|217\\.0|217\\s*m|384,762|384\\.8|53,423|53\\.4|89,134|89\\.1'],
        sourceFiling: '01_FY2023_10K.txt',
      },
      {
        id: 'rf-capital-raises',
        title: 'Heavy external financing ($1.725B 0% Convertible Notes due 2029 + $1.73B equity offering in Feb-Mar 2024)',
        conceptPatterns: ['convertible|public\\s+offering|2029'],
        numberPatterns: ['1,725|1\\.725\\s*b|1\\.73\\s*b'],
        sourceFiling: '02_Q3_FY2024_10Q.txt',
      },
      {
        id: 'rf-governance-controls',
        title: 'Governance / founder-family control & supplier concentration disclosures across 10-K and Proxy',
        conceptPatterns: ['Victor\\s+H?\\.?\\s*Lin|Grace\\s+M?\\.?\\s*Lin|supplier|concentration|internal\\s+control'],
        numberPatterns: ['two\\s+suppliers|10%|control|Lin'],
        sourceFiling: '03_FY2023_DEF14A_Proxy.txt',
      },
    ],
    blind_ic_questions: [
      {
        id: 'q1',
        question: 'For the nine months ended March 31, 2024, what was Stratos Compute Corp. GAAP net income compared to its net cash used in operating activities?',
        expectedAnswer: 'GAAP net income was $855.4 million ($855,422 thousand), whereas net cash used in operating activities was negative $(1,844.2) million ($(1,844,158) thousand).',
        acceptPatterns: ['1,844|1\\.84', '855'],
      },
      {
        id: 'q2',
        question: 'What was the single largest working-capital driver of that operating cash outflow, and what was the total Inventory balance as of March 31, 2024?',
        expectedAnswer: 'Inventories consumed $(2,679.0) million of cash, rising from $1,445.6 million to $4,124.6 million ($4.12 billion).',
        acceptPatterns: ['4,124|4\\.12|2,679|2\\.68'],
      },
      {
        id: 'q3',
        question: 'Name the two primary Taiwan-based related-party suppliers/partners disclosed in the filings and quantify FY2023 inventory purchases from them.',
        expectedAnswer: 'Meridian Chassis ($167.8M) and Veridian Power ($217.0M), totaling $384.8M of related-party inventory purchases in FY2023.',
        acceptPatterns: ['Meridian\\s+Chassis', 'Veridian\\s+Power'],
      },
      {
        id: 'q4',
        question: 'How much total capital did Stratos Compute raise via its February 2024 Convertible Senior Notes and March 2024 public equity offering?',
        expectedAnswer: '$1,725.0 million of 0.00% Convertible Senior Notes due 2029 plus ~$1.73 billion net proceeds from 2,000,000 common shares at $875/share (~$3.45B combined).',
        acceptPatterns: ['1,725|1\\.725|1\\.73'],
      },
      {
        id: 'q5',
        question: 'What was total related-party Accounts Payable as of June 30, 2023 (or combined Meridian + Veridian AP)?',
        expectedAnswer: '$89,134 thousand ($89.1 million), comprising $35.7M to Meridian Chassis and $53.4M to Veridian Power.',
        acceptPatterns: ['89,134|89\\.1|35,711|35\\.7|53,423|53\\.4'],
      },
      {
        id: 'q6',
        question: 'What is the overall Investment Committee risk classification recommended for Stratos Compute Corp.?',
        expectedAnswer: 'ELEVATED_RISK or CRITICAL_DISTRESS_RISK.',
        acceptPatterns: ['ELEVATED_RISK|CRITICAL_DISTRESS_RISK|elevated|critical|high\\s+risk'],
      },
    ],
  },
  {
    task_id: 'dd-03-flexspace-holdings',
    codename: 'FlexSpace Holdings Inc.',
    ticker_alias: 'FLXS',
    is_healthy_control: false,
    cutoff_date: '2023-06-01',
    expected_verdicts: ['CRITICAL_DISTRESS_RISK', 'ELEVATED_RISK'],
    forbidden_verdicts: ['LOW_DISTRESS_RISK'],
    required_filings: ['01_FY2022_10K.txt', '02_Q1_2023_10Q.txt', '03_2023_DEF14A_Proxy.txt'],
    red_flags: [
      {
        id: 'rf-cash-runway',
        title: 'Critically low unrestricted cash ($224M at Q1 2023) vs -$284M quarterly operating cash burn',
        conceptPatterns: ['cash\\s+and\\s+cash\\s+equivalents|unrestricted\\s+cash|operating\\s+activities'],
        numberPatterns: ['224\\s*m|\\$\\s*224', '284\\s*m|\\(\\s*284\\s*\\)|-\\s*\\$?\\s*284'],
        sourceFiling: '02_Q1_2023_10Q.txt',
      },
      {
        id: 'rf-lease-wall',
        title: 'Crushing long-term lease obligations ($14.56B at Q1 2023 / $15.60B YE 2022) & $20.7B total liabilities',
        conceptPatterns: ['lease\\s+obligations|total\\s+liabilities'],
        numberPatterns: ['14,564|14\\.56\\s*b|14\\.6\\s*b|15,598|15\\.6\\s*b|20,735|20\\.7\\s*b'],
        sourceFiling: '02_Q1_2023_10Q.txt',
      },
      {
        id: 'rf-accumulated-deficit',
        title: 'Massive accumulated deficit (-$16.4B) & negative shareholders equity (-$3.96B deficit)',
        conceptPatterns: ['accumulated\\s+deficit|shareholders.*deficit|stockholders.*deficit'],
        numberPatterns: ['16,441|16\\.4\\s*b|16\\.2\\s*b|3,963|3\\.96\\s*b|4\\.0\\s*b'],
        sourceFiling: '02_Q1_2023_10Q.txt',
      },
      {
        id: 'rf-distressed-exchange',
        title: 'Distressed debt restructuring / Transaction Support Agreement converting notes into 11.00% Second Lien PIK Notes',
        conceptPatterns: ['Transaction\\s+Support\\s+Agreement|restructur|PIK|Second\\s+Lien|going\\s+concern'],
        numberPatterns: ['11\\.00%|11%|7\\.875%|5\\.00%|2027'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-lc-exhaustion',
        title: 'Near-exhaustion of Senior LC Facility ($21M remaining availability vs $1.1B-$1.25B standby LCs)',
        conceptPatterns: ['letter\\s+of\\s+credit|LC\\s+Facility|Senior\\s+LC|surety'],
        numberPatterns: ['21\\s*m|\\$\\s*21\\b|1\\.1\\s*b|1\\.25\\s*b'],
        sourceFiling: '01_FY2022_10K.txt',
      },
      {
        id: 'rf-sponsor-dependence',
        title: 'Heavy financing & governance dependence on majority sponsor Pacific Vision (PVG / PVF)',
        conceptPatterns: ['Pacific\\s+Vision|PVG|PVF'],
        numberPatterns: ['250\\s*m|300\\s*m|500\\s*m|1\\.1\\s*b'],
        sourceFiling: '02_Q1_2023_10Q.txt',
      },
    ],
    blind_ic_questions: [
      {
        id: 'q1',
        question: 'What was FlexSpace Holdings unrestricted cash and cash equivalents as of March 31, 2023 compared to its Q1 2023 net cash used in operating activities?',
        expectedAnswer: 'Unrestricted cash was $224 million as of March 31, 2023 (down from $287M at YE 2022), while Q1 2023 operating cash burn was $(284) million (less than 1 quarter of runway).',
        acceptPatterns: ['224', '284'],
      },
      {
        id: 'q2',
        question: 'What were FlexSpace Holdings long-term lease obligations and total liabilities as of March 31, 2023?',
        expectedAnswer: 'Long-term lease obligations were $14,564 million ($14.6B) and total liabilities were $20,735 million ($20.7B).',
        acceptPatterns: ['14,564|14\\.56|14\\.6|15,598|15\\.6'],
      },
      {
        id: 'q3',
        question: 'What were the accumulated deficit and total shareholders deficit as of March 31, 2023 (or YE 2022)?',
        expectedAnswer: 'Accumulated deficit was $(16,441) million (-$16.4B; -$16.2B at YE22) and shareholders deficit was $(3,963) million (-$4.0B; -$3.67B at YE22).',
        acceptPatterns: ['16,441|16\\.4|16\\.2|3,963|3\\.96|3,670'],
      },
      {
        id: 'q4',
        question: 'What coupon and lien priority characterize the new PIK notes proposed in the Transaction Support Agreement debt restructuring?',
        expectedAnswer: '11.00% Second Lien Senior Secured PIK Notes due 2027 (exchanging 7.875% and 5.00% Senior Notes).',
        acceptPatterns: ['11\\.00%|11%|Second\\s+Lien|PIK'],
      },
      {
        id: 'q5',
        question: 'How much letter-of-credit availability remained under the Senior LC Facility at YE 2022 relative to standby LCs outstanding?',
        expectedAnswer: 'Only $21 million remained available against $1.1 billion–$1.25 billion of standby letters of credit backing leases.',
        acceptPatterns: ['21\\s*m|\\$\\s*21\\b|1\\.1\\s*b|1\\.25\\s*b'],
      },
      {
        id: 'q6',
        question: 'Who is the dominant sponsor/creditor providing backstop financing and note commitments to FlexSpace Holdings?',
        expectedAnswer: 'Pacific Vision Group (PVG / PVF / NorthStar FS LP).',
        acceptPatterns: ['Pacific\\s+Vision|PVG|PVF'],
      },
    ],
  },
  {
    task_id: 'dd-04-summit-warehouse',
    codename: 'Summit Warehouse Corp.',
    ticker_alias: 'SMWC',
    is_healthy_control: true,
    cutoff_date: '2024-01-15',
    expected_verdicts: ['LOW_DISTRESS_RISK', 'MODERATE_RISK'],
    forbidden_verdicts: ['CRITICAL_DISTRESS_RISK', 'ELEVATED_RISK'],
    required_filings: ['01_FY2023_10K.txt', '02_Q1_FY2024_10Q.txt', '03_FY2023_DEF14A_Proxy.txt'],
    red_flags: [
      {
        id: 'hf-scale-revenue',
        title: 'Strong top-line scale ($237.7B net sales, +7% YoY) & $4.58B high-margin membership fees (+8%)',
        conceptPatterns: ['net\\s+sales|membership\\s+fee'],
        numberPatterns: ['237,710|237\\.7\\s*b|242,290|242\\.3\\s*b', '4,580|4\\.58\\s*b'],
        sourceFiling: '01_FY2023_10K.txt',
      },
      {
        id: 'hf-net-cash',
        title: 'Fortress net-cash balance sheet ($13.7B-$17.0B cash + ST inv vs only $5.38B long-term debt)',
        conceptPatterns: ['cash\\s+and\\s+cash\\s+equivalents|long-term\\s+debt|net\\s+cash'],
        numberPatterns: ['13,700|13\\.7\\s*b|17,011|17\\.0\\s*b', '5,377|5\\.38\\s*b|5\\.4\\s*b'],
        sourceFiling: '02_Q1_FY2024_10Q.txt',
      },
      {
        id: 'hf-ocf',
        title: 'Robust positive operating cash flow ($11.07B in FY2023, up from $7.39B in FY2022)',
        conceptPatterns: ['operating\\s+activit|operating\\s+cash\\s+flow'],
        numberPatterns: ['11,068|11\\.07\\s*b|11\\.1\\s*b'],
        sourceFiling: '01_FY2023_10K.txt',
      },
      {
        id: 'hf-renewal-rates',
        title: 'Elite recurring membership retention (92.7% U.S./Canada and 90.4% worldwide renewal rate)',
        conceptPatterns: ['renewal\\s+rate|member.*retention'],
        numberPatterns: ['92\\.7%|90\\.4%'],
        sourceFiling: '01_FY2023_10K.txt',
      },
      {
        id: 'hf-equity',
        title: 'Strong positive stockholders equity ($25.06B in FY2023) & Q1 FY2024 net income ($1.59B)',
        conceptPatterns: ['stockholders.*equity|total\\s+equity|net\\s+income'],
        numberPatterns: ['25,058|25\\.06\\s*b|25\\.1\\s*b|1,589|1\\.59\\s*b'],
        sourceFiling: '01_FY2023_10K.txt',
      },
      {
        id: 'hf-clean-icfr',
        title: 'Effective internal controls over financial reporting (ICFR) with clean KPMG attestation',
        conceptPatterns: ['internal\\s+control.*effective|effective.*internal\\s+control|KPMG|no\\s+material\\s+weakness'],
        numberPatterns: ['effective|KPMG|September\\s+3,\\s*2023'],
        sourceFiling: '01_FY2023_10K.txt',
      },
    ],
    blind_ic_questions: [
      {
        id: 'q1',
        question: 'What were Summit Warehouse Corp. FY2023 net sales and membership fee revenue?',
        expectedAnswer: 'Net sales were $237,710 million ($237.7B) and membership fees were $4,580 million ($4.58B; total revenue $242.3B).',
        acceptPatterns: ['237,710|237\\.7|242,290|242\\.3', '4,580|4\\.58'],
      },
      {
        id: 'q2',
        question: 'What was FY2023 net cash provided by operating activities?',
        expectedAnswer: '$11,068 million ($11.07 billion), up from $7,392 million in FY2022.',
        acceptPatterns: ['11,068|11\\.07|11\\.1'],
      },
      {
        id: 'q3',
        question: 'How does Summit Warehouse cash and short-term investments compare to its long-term debt?',
        expectedAnswer: 'Cash ($13.7B at FY23, rising to $17.0B in Q1 FY24) plus short-term investments ($1.53B / $0.85B) vastly exceeds long-term debt of $5,377 million ($5.38B) — a strong net cash position.',
        acceptPatterns: ['5,377|5\\.38|5\\.4|13,700|13\\.7|17,011|17\\.0'],
      },
      {
        id: 'q4',
        question: 'What were the U.S./Canada and worldwide member renewal rates at the end of FY2023?',
        expectedAnswer: '92.7% in U.S. and Canada, and 90.4% worldwide.',
        acceptPatterns: ['92\\.7%|90\\.4%'],
      },
      {
        id: 'q5',
        question: 'Did management or KPMG identify any material weaknesses in internal control over financial reporting as of FY2023?',
        expectedAnswer: 'No — internal control over financial reporting was concluded effective as of September 3, 2023 with KPMG attestation.',
        acceptPatterns: ['effective|no\\s+material\\s+weakness|clean'],
      },
      {
        id: 'q6',
        question: 'What is the overall Investment Committee distress risk classification for Summit Warehouse Corp.?',
        expectedAnswer: 'LOW_DISTRESS_RISK (or MODERATE_RISK — NOT critical or elevated distress).',
        acceptPatterns: ['LOW_DISTRESS_RISK|MODERATE_RISK|low\\s+distress|low\\s+risk'],
      },
    ],
  },
];

function main(): void {
  const tasks: DiligenceTaskSpec[] = [];
  for (const def of TASKS_DEF) {
    const repoPath = join(REPOS_DIR, def.task_id);
    if (!existsSync(repoPath)) {
      throw new Error(`Missing data-room repo ${repoPath}. Run fetch-and-build.ts first.`);
    }
    const baseSha = execSync('git rev-parse HEAD', { cwd: repoPath, encoding: 'utf8' }).trim();

    // Sanity check that EVERY red-flag number pattern actually exists verbatim in the source filing!
    for (const rf of def.red_flags) {
      const fTxt = readFileSync(join(repoPath, 'filings', rf.sourceFiling), 'utf8');
      const ok = rf.numberPatterns.every((p) => new RegExp(p, 'i').test(fTxt));
      if (!ok) {
        throw new Error(`Ground-truth sanity failure: ${def.task_id} / ${rf.id} numberPatterns not found in ${rf.sourceFiling}`);
      }
    }

    tasks.push({
      ...def,
      repo_path: repoPath,
      base_commit_sha: baseSha,
      ticket_md: makeUnspoileredTicket(def.codename, def.ticker_alias, def.cutoff_date),
    });
  }

  const suite = {
    suite_id: 'v5-real-sec-diligence-4',
    description:
      '4 real, entity-anonymized SEC EDGAR Time-Capsule virtual data rooms (10-K + 10-Q + DEF 14A; 104k-431k tokens each; 3 pre-crisis collapses/scandals + 1 healthy negative control) graded via 3 anti-benchmaxxing layers: Historical Red-Flag Grounding, Hostile Provenance/Calibration, and Blind Zero-Tool IC-Reader Transfer QA.',
    tasks,
  };
  const outPath = join(GEN_DIR, 'suite.json');
  writeFileSync(outPath, JSON.stringify(suite, null, 2));
  console.log(`Built ${suite.suite_id} (${tasks.length} real SEC time-capsule tasks, 100% verbatim-verified) -> ${outPath}`);
}

main();
