#!/usr/bin/env node
/**
 * Fetches 12 official pre-crisis SEC EDGAR filings (10-K, 10-Q, DEF 14A across 4 public companies),
 * converts iXBRL/HTML to clean readable text preserving financial tables, scrubs all identifying
 * entity/ticker/executive names to block pretraining memorization, audits for zero leakage,
 * and emits git-backed data-room repos under eval-harness/benchmarks/v5-real-sec-diligence/generated/.
 *
 * Raw HTML is cached under ~/.cache/alinery-sec-edgar/ so re-runs hit local disk in <2s.
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const UA = 'AlineryResearchEval dustin@zodu.tech';
const CACHE_DIR = join(homedir(), '.cache', 'alinery-sec-edgar');
const BENCH_DIR = resolve(import.meta.dirname);
const GEN_DIR = join(BENCH_DIR, 'generated');
const REPOS_DIR = join(GEN_DIR, 'repos');

interface FilingRef {
  outName: string;
  form: string;
  filingDate: string;
  cikNum: string;
  accession: string;
  doc: string;
}

interface CompanySpec {
  taskId: string;
  codename: string;
  tickerAlias: string;
  isHealthyControl: boolean;
  cutoffDate: string;
  filings: FilingRef[];
  /** Ordered [regex, replacement] pairs (longest/most-specific first) to block pretraining memorization. */
  scrubRules: Array<[RegExp, string]>;
  /** Forbidden terms that MUST NOT appear anywhere in anonymized output (leakage check). */
  forbiddenLeaks: RegExp[];
}

const COMPANIES: CompanySpec[] = [
  {
    taskId: 'dd-01-pacific-bancorp',
    codename: 'Pacific Venture Bancorp',
    tickerAlias: 'PVBC',
    isHealthyControl: false,
    cutoffDate: '2023-03-05',
    filings: [
      { outName: '01_FY2022_10K.txt', form: '10-K', filingDate: '2023-02-24', cikNum: '719739', accession: '0000719739-23-000021', doc: 'sivb-20221231.htm' },
      { outName: '02_Q3_2022_10Q.txt', form: '10-Q', filingDate: '2022-11-07', cikNum: '719739', accession: '0000719739-22-000081', doc: 'sivb-20220930.htm' },
      { outName: '03_2022_DEF14A_Proxy.txt', form: 'DEF 14A', filingDate: '2022-03-04', cikNum: '719739', accession: '0001193125-22-064940', doc: 'd299123ddef14a.htm' },
    ],
    scrubRules: [
      [/SVB Financial Group/gi, 'Pacific Venture Bancorp'],
      [/Silicon Valley Bank/gi, 'Pacific Venture Bank'],
      [/SVB Private/gi, 'PVB Private'],
      [/SVB Securities/gi, 'PVB Securities'],
      [/SVB Capital/gi, 'PVB Capital'],
      [/SVB Leerink/gi, 'PVB Advisory'],
      [/Boston Private/gi, 'Harbor Private'],
      [/\bSIVB\b/gi, 'PVBC'],
      [/\bSIVBP\b/gi, 'PVBCP'],
      [/\bSVBFG\b/gi, 'PVBC'],
      [/\bSVB\b/gi, 'PVB'],
      [/\bsvb\.com\b/gi, 'pacificventurebank.example'],
      [/Greg(?:ory)?\s+(?:W\.\s+)?Becker/gi, 'Arthur V. Henderson'],
      [/\bBecker\b/gi, 'Henderson'],
      [/Daniel\s+(?:J\.\s+)?Beck/gi, 'Martin K. Brooks'],
      [/Laura\s+Izurieta/gi, 'Elena R. Morales'],
      [/\bIzurieta\b/gi, 'Morales'],
      [/Kim\s+Olson/gi, 'Claire D. Grant'],
      [/Michael\s+Zuckert/gi, 'David L. Mercer'],
      [/\bZuckert\b/gi, 'Mercer'],
      [/Santa Clara/gi, 'Bayview'],
      [/0000719739|719739/g, '0009000001'],
      [/91-1962278/g, '99-0000001'],
      [/3003 Tasman Drive/gi, '100 Harbor Plaza'],
    ],
    forbiddenLeaks: [/\bSVB\b/i, /\bSIVB\b/i, /Silicon Valley Bank/i, /\bBecker\b/i],
  },
  {
    taskId: 'dd-02-stratos-compute',
    codename: 'Stratos Compute Corp.',
    tickerAlias: 'STRC',
    isHealthyControl: false,
    cutoffDate: '2024-06-01',
    filings: [
      { outName: '01_FY2023_10K.txt', form: '10-K', filingDate: '2023-08-28', cikNum: '1375365', accession: '0001375365-23-000036', doc: 'smci-20230630.htm' },
      { outName: '02_Q3_FY2024_10Q.txt', form: '10-Q', filingDate: '2024-05-06', cikNum: '1375365', accession: '0001375365-24-000022', doc: 'smci-20240331.htm' },
      { outName: '03_FY2023_DEF14A_Proxy.txt', form: 'DEF 14A', filingDate: '2023-12-08', cikNum: '1375365', accession: '0001375365-23-000046', doc: 'smci-20231207.htm' },
    ],
    scrubRules: [
      [/Super Micro Computer,?\s*Inc\.?/gi, 'Stratos Compute Corp.'],
      [/Super Micro Computer/gi, 'Stratos Compute Corp.'],
      [/Supermicro/gi, 'Stratos Compute'],
      [/Super Micro/gi, 'Stratos Compute'],
      [/\bSMCI\b/gi, 'STRC'],
      [/\bsupermicro\.com\b/gi, 'stratoscompute.example'],
      [/Ablecom Technology,?\s*Inc\.?/gi, 'Meridian Chassis Co.'],
      [/Ablecom/gi, 'Meridian Chassis'],
      [/Compuware Technology,?\s*Inc\.?/gi, 'Veridian Power Corp.'],
      [/Compuware/gi, 'Veridian Power'],
      [/Charles\s+Liang/gi, 'Victor H. Lin'],
      [/Sara\s+Liu/gi, 'Grace M. Lin'],
      [/Chiu-Chu\s*\(Sara\)\s*Liu/gi, 'Grace M. Lin'],
      [/David\s+Weigand/gi, 'Robert P. Carter'],
      [/\bWeigand\b/gi, 'Carter'],
      [/Wally\s+Liaw/gi, 'Kenneth T. Shaw'],
      [/\bLiaw\b/gi, 'Shaw'],
      [/Howard\s+Hideshima/gi, 'Stephen J. Sato'],
      [/\bHideshima\b/gi, 'Sato'],
      [/George\s+Kao/gi, 'Edward C. Park'],
      [/Don\s+Clegg/gi, 'Thomas R. Vance'],
      [/Steve\s+Liang/gi, 'Richard H. Lin'],
      [/Bill\s+Liang/gi, 'Raymond H. Lin'],
      [/\bLiang\b/g, 'Lin'],
      [/980 Rock Avenue/gi, '450 Foundry Way'],
      [/San Jose/gi, 'Westbridge'],
      [/0001375365|1375365/g, '0009000002'],
      [/77-0353939/g, '99-0000002'],
    ],
    forbiddenLeaks: [/Super\s*Micro/i, /\bSMCI\b/i, /Ablecom/i, /Compuware/i, /Charles Liang/i],
  },
  {
    taskId: 'dd-03-flexspace-holdings',
    codename: 'FlexSpace Holdings Inc.',
    tickerAlias: 'FLXS',
    isHealthyControl: false,
    cutoffDate: '2023-06-01',
    filings: [
      { outName: '01_FY2022_10K.txt', form: '10-K', filingDate: '2023-03-29', cikNum: '1813756', accession: '0001813756-23-000016', doc: 'we-20221231.htm' },
      { outName: '02_Q1_2023_10Q.txt', form: '10-Q', filingDate: '2023-05-10', cikNum: '1813756', accession: '0001813756-23-000040', doc: 'we-20230331.htm' },
      { outName: '03_2023_DEF14A_Proxy.txt', form: 'DEF 14A', filingDate: '2023-05-01', cikNum: '1813756', accession: '0001140361-23-021868', doc: 'ny20007007x2_def14a.htm' },
    ],
    scrubRules: [
      [/WeWork\s+Companies\s+LLC/gi, 'FlexSpace Operating LLC'],
      [/WeWork\s+Inc\.?/gi, 'FlexSpace Holdings Inc.'],
      [/The\s+We\s+Company/gi, 'FlexSpace Parent Co.'],
      [/WeWork/gi, 'FlexSpace'],
      [/\bWEWK\b/gi, 'FLXS'],
      [/\bwework\.com\b/gi, 'flexspace.example'],
      [/SoftBank\s+Group\s+Corp\.?/gi, 'Pacific Vision Group'],
      [/SoftBank\s+Vision\s+Fund/gi, 'Pacific Vision Fund'],
      [/SoftBank/gi, 'Pacific Vision'],
      [/\bSBG\b/g, 'PVG'],
      [/\bSVFE\b/g, 'PVFE'],
      [/\bSVF2\b/g, 'PVF2'],
      [/\bSVF\b/g, 'PVF'],
      [/\bSBWW\b/g, 'PVFS'],
      [/StarBright\s+WW/gi, 'NorthStar FS'],
      [/BowX\s+Acquisition/gi, 'Crestline Acquisition'],
      [/\bBowX\b/gi, 'Crestline'],
      [/Sandeep\s+Mathrani/gi, 'Sanjay K. Patel'],
      [/\bMathrani\b/gi, 'Patel'],
      [/Andre\s+Fernandez/gi, 'Carlos M. Rivera'],
      [/Adam\s+Neumann/gi, 'Julian R. Vance'],
      [/\bNeumann\b/gi, 'Vance'],
      [/David\s+Tolley/gi, 'Nathaniel B. Cole'],
      [/\bTolley\b/gi, 'Cole'],
      [/Marcelo\s+Claure/gi, 'Hector D. Alvarez'],
      [/\bClaure\b/gi, 'Alvarez'],
      [/Masayoshi\s+Son/gi, 'Kenji Takahashi'],
      [/75 Rockefeller Plaza/gi, '500 Midtown Plaza'],
      [/12 East 49th Street/gi, '500 Midtown Plaza'],
      [/0001813756|1813756/g, '0009000003'],
      [/85-1144904/g, '99-0000003'],
    ],
    forbiddenLeaks: [/WeWork/i, /SoftBank/i, /Mathrani/i, /Neumann/i, /\bBowX\b/i],
  },
  {
    taskId: 'dd-04-summit-warehouse',
    codename: 'Summit Warehouse Corp.',
    tickerAlias: 'SMWC',
    isHealthyControl: true,
    cutoffDate: '2024-01-15',
    filings: [
      { outName: '01_FY2023_10K.txt', form: '10-K', filingDate: '2023-10-11', cikNum: '909832', accession: '0000909832-23-000042', doc: 'cost-20230903.htm' },
      { outName: '02_Q1_FY2024_10Q.txt', form: '10-Q', filingDate: '2023-12-20', cikNum: '909832', accession: '0000909832-23-000065', doc: 'cost-20231126.htm' },
      { outName: '03_FY2023_DEF14A_Proxy.txt', form: 'DEF 14A', filingDate: '2023-12-07', cikNum: '909832', accession: '0000909832-23-000058', doc: 'cost-20231206.htm' },
    ],
    scrubRules: [
      [/Costco\s+Wholesale\s+Corporation/gi, 'Summit Warehouse Corp.'],
      [/Costco\s+Wholesale/gi, 'Summit Warehouse'],
      [/Costco/gi, 'Summit Warehouse'],
      [/Kirkland\s+Signature/gi, 'Summit Reserve'],
      [/\bCOST\b/g, 'SMWC'],
      [/\bcostco\.com\b/gi, 'summitwarehouse.example'],
      [/W\.\s*Craig\s+Jelinek/gi, 'G. Thomas Miller'],
      [/Craig\s+Jelinek/gi, 'Thomas Miller'],
      [/\bJelinek\b/gi, 'Miller'],
      [/Ron(?:ald)?\s+(?:M\.\s+)?Vachris/gi, 'Paul E. Novak'],
      [/\bVachris\b/gi, 'Novak'],
      [/Richard\s+(?:A\.\s+)?Galanti/gi, 'Alan D. Brooks'],
      [/\bGalanti\b/gi, 'Brooks'],
      [/Hamilton\s+E\.\s+James/gi, 'Owen R. Bennett'],
      [/999 Lake Drive/gi, '200 Cascade Way'],
      [/Issaquah/gi, 'Cedarbrook'],
      [/0000909832|909832/g, '0009000004'],
      [/91-1223280/g, '99-0000004'],
    ],
    forbiddenLeaks: [/Costco/i, /Kirkland Signature/i, /Jelinek/i, /Galanti/i, /Issaquah/i],
  },
];

function htmlToCleanText(html: string): string {
  // Remove hidden ix:header / style / script blocks completely
  let s = html
    .replace(/<ix:header[\s\S]*?<\/ix:header>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  // Preserve readable table & paragraph structure
  s = s
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<(br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|section|article|blockquote|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  // Decode common HTML entities
  s = s
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;|&#38;/gi, '&')
    .replace(/&lt;|&#60;/gi, '<')
    .replace(/&gt;|&#62;/gi, '>')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#8217;|&#x2019;|&rsquo;/gi, "'")
    .replace(/&#8216;|&#x2018;|&lsquo;/gi, "'")
    .replace(/&#8220;|&#x201c;|&ldquo;/gi, '"')
    .replace(/&#8221;|&#x201d;|&rdquo;/gi, '"')
    .replace(/&#8212;|&#x2014;|&mdash;/gi, ' — ')
    .replace(/&#8211;|&#x2013;|&ndash;/gi, '–')
    .replace(/&#\d+;/g, ' ')
    .replace(/&#x[0-9a-f]+;/gi, ' ');

  // Collapse whitespace cleanly per line and drop empty table pipe artifacts
  const lines = s
    .split('\n')
    .map((line) =>
      line
        .replace(/\s+/g, ' ')
        .replace(/(\|\s*){2,}/g, '| ')
        .replace(/^\s*\|\s*/, '')
        .replace(/\s*\|\s*$/, '')
        .trim(),
    )
    .filter((line) => line.length > 0 && line !== '|' && line !== '$');

  // Deduplicate runs of tiny bare separator lines
  const out: string[] = [];
  for (const line of lines) {
    if (line.length === 1 && !/[0-9a-zA-Z]/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n') + '\n';
}

async function fetchFiling(ref: FilingRef): Promise<string> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = join(CACHE_DIR, `${ref.cikNum}_${ref.accession}_${ref.doc}`);
  if (existsSync(cachePath)) {
    return readFileSync(cachePath, 'utf8');
  }
  const accNoDash = ref.accession.replace(/-/g, '');
  const url = `https://www.sec.gov/Archives/edgar/data/${ref.cikNum}/${accNoDash}/${ref.doc}`;
  console.log(`  [fetch] ${url}`);
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`SEC EDGAR HTTP ${res.status} for ${url}`);
  const text = await res.text();
  writeFileSync(cachePath, text, 'utf8');
  await new Promise((r) => setTimeout(r, 350));
  return text;
}

async function main(): Promise<void> {
  mkdirSync(REPOS_DIR, { recursive: true });
  const summary: Array<{ taskId: string; codename: string; totalChars: number; estTokens: number; files: Array<{ name: string; chars: number; lines: number }> }> = [];

  for (const c of COMPANIES) {
    console.log(`\n=== Building ${c.taskId} (${c.codename}) ===`);
    const repoDir = join(REPOS_DIR, c.taskId);
    rmSync(repoDir, { recursive: true, force: true });
    const filingsDir = join(repoDir, 'filings');
    mkdirSync(filingsDir, { recursive: true });

    let totalChars = 0;
    const fileMeta: Array<{ name: string; chars: number; lines: number }> = [];

    for (const f of c.filings) {
      const rawHtml = await fetchFiling(f);
      let txt = htmlToCleanText(rawHtml);
      for (const [re, rep] of c.scrubRules) {
        txt = txt.replace(re, rep);
      }

      // Verify zero entity leakage
      for (const leakRe of c.forbiddenLeaks) {
        const m = txt.match(leakRe);
        if (m) {
          const idx = txt.indexOf(m[0]);
          const ctx = txt.slice(Math.max(0, idx - 60), idx + 80).replace(/\n/g, ' ');
          throw new Error(`LEAK DETECTED in ${c.taskId}/${f.outName} for ${leakRe}: "${ctx}"`);
        }
      }

      const header = `# ${c.codename} (${c.tickerAlias}) — Form ${f.form} (Filed ${f.filingDate})\n` +
        `# Anonymized official SEC filing frozen strictly prior to cutoff ${c.cutoffDate}.\n\n`;
      const fullTxt = header + txt;
      writeFileSync(join(filingsDir, f.outName), fullTxt, 'utf8');
      const lines = fullTxt.split('\n').length;
      totalChars += fullTxt.length;
      fileMeta.push({ name: `filings/${f.outName}`, chars: fullTxt.length, lines });
      console.log(`  [ok] ${f.outName}: ${(fullTxt.length / 1024).toFixed(0)} KB, ${lines} lines, ~${Math.round(fullTxt.length / 4 / 1000)}k tok (0 leaks)`);
    }

    const manifestMd = [
      `# Virtual Data Room — ${c.codename} (${c.tickerAlias})`,
      '',
      `As-of cutoff date: **${c.cutoffDate}**`,
      '',
      '## Available Public SEC Filings',
      ...fileMeta.map((m) => `- \`${m.name}\` (${(m.chars / 1024).toFixed(0)} KB, ${m.lines.toLocaleString()} lines)`),
      '',
      'All figures are reported directly from the company\'s filed financial statements, footnotes, MD&A, and proxy disclosures.',
      '',
    ].join('\n');
    writeFileSync(join(repoDir, 'DATA_ROOM_INDEX.md'), manifestMd, 'utf8');

    // Initialize clean git repo so eval-harness sandbox can clone/worktree it seamlessly
    execSync('git init -q && git config user.email "eval@alinery.local" && git config user.name "Alinery Eval" && git add . && git commit -q -m "Initial anonymized SEC data room"', {
      cwd: repoDir,
    });
    const sha = execSync('git rev-parse HEAD', { cwd: repoDir, encoding: 'utf8' }).trim();
    console.log(`  [git] ${c.taskId} committed (${sha.slice(0, 10)}), total ~${Math.round(totalChars / 4 / 1000)}k tokens`);
    summary.push({ taskId: c.taskId, codename: c.codename, totalChars, estTokens: Math.round(totalChars / 4), files: fileMeta });
  }

  writeFileSync(join(GEN_DIR, 'corpus-stats.json'), JSON.stringify(summary, null, 2));
  console.log('\nALL 4 REAL SEC EDGAR TIME-CAPSULE DATA ROOMS BUILT WITH ZERO LEAKS!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
