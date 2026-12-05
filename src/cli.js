'use strict';
// Command line: convert a folder, or run the demo.
//
// Exit codes: 0 success, 1 a file failed to convert, 2 bad usage or settings,
// 3 findings found while --fail-on-findings is set.
const path = require('node:path');
const { parseArgs } = require('node:util');
const pipeline = require('./pipeline');
const samples = require('./samples');

const MB = 1024 * 1024;

const USAGE = `usage: docvault {convert,verify,samples,demo} ...
  convert IN_DIR OUT_DIR [--max-chars N] [--incremental] [--jobs N] [--skip-ext LIST]
          [--baseline FILE] [--update-baseline] [--sarif FILE] [--fail-on-findings]
          [--max-unzipped-mb N] [--max-zip-ratio N] [--no-comments] [--xlsx-formulas]
          [--eml-attachments] [--detectors FILE] [--today YYYY-MM-DD] [--verify-outputs]
  verify OUT_DIR
  samples OUT_DIR
  demo [--dir DIR] [--jobs N]`;

const CONVERT_OPTIONS = {
  'max-chars': { type: 'string' }, incremental: { type: 'boolean' }, jobs: { type: 'string' },
  'skip-ext': { type: 'string' }, baseline: { type: 'string' }, 'update-baseline': { type: 'boolean' },
  sarif: { type: 'string' }, 'fail-on-findings': { type: 'boolean' }, 'max-unzipped-mb': { type: 'string' },
  'max-zip-ratio': { type: 'string' }, 'no-comments': { type: 'boolean' }, 'xlsx-formulas': { type: 'boolean' },
  'eml-attachments': { type: 'boolean' }, detectors: { type: 'string' }, today: { type: 'string' },
  'verify-outputs': { type: 'boolean' },
};

class UsageError extends Error {}

const out = (line) => process.stdout.write(line + '\n');
const err = (line) => process.stderr.write(line + '\n');

function intOption(values, name, fallback) {
  const v = values[name];
  if (v === undefined) return fallback;
  if (!/^\s*[+-]?\d+\s*$/.test(v)) throw new UsageError(`argument --${name}: invalid int value: '${v}'`);
  return parseInt(v, 10);
}

function printSummary(summary, outDir) {
  out(`Converted ${summary.converted.length} files, skipped ${summary.skipped.length}, `
    + `errors ${summary.errors.length}, findings ${summary.findings.length}`);
  if (summary.unchanged.length || summary.removed.length) {
    out(`Incremental: unchanged ${summary.unchanged.length}, removed ${summary.removed.length}`);
  }
  if (summary.suppressed.length) {
    const inline = summary.suppressed.filter((x) => x.reason === 'inline').length;
    out(`Suppressed: ${summary.suppressed.length} (inline ${inline}, baseline ${summary.suppressed.length - inline})`);
  }
  if (summary.baseline_expired && summary.baseline_expired.length) {
    out(`Baseline entries expired: ${summary.baseline_expired.length}`);
    for (const e of summary.baseline_expired) {
      out(`  EXPIRED ${e.source} [${e.kind}] until ${e.until} (${e.fingerprint})`);
    }
  }
  for (const e of summary.errors) out(`  ERROR ${e.file}: ${e.error}`);
  for (const x of summary.findings) out(`  ${x.file}:${x.line} [${x.kind}] ${x.preview}`);
  out(`Report: ${path.join(outDir, 'findings.md')}`);
}

// Print the result of pipeline.verify. Exit 0 when the vault matches the manifest.
function verifyCommand(outDir) {
  let r;
  try {
    r = pipeline.verify(outDir);
  } catch (exc) {
    if (exc.pyType !== 'ValueError') throw exc;
    err(`docvault: ${exc.message}`);
    return 1;
  }
  for (const o of r.missing) out(`  MISSING ${o}`);
  for (const o of r.modified) out(`  MODIFIED ${o}`);
  const bad = r.missing.length + r.modified.length;
  out(`Verified ${r.checked} outputs of ${r.sources} sources: ${bad} problems `
    + `(missing ${r.missing.length}, modified ${r.modified.length})`);
  if (r.unhashed) {
    out(`Note: ${r.unhashed} sources have no output hash (old manifest). Existence only was checked for them.`);
  }
  return bad ? 1 : 0;
}

// Errors that the original reports as "docvault: message" with exit code 2.
function isRunError(exc) {
  return exc.pyType === 'ValueError' || exc.pyType === 'KeyError' || typeof exc.code === 'string'
    || exc instanceof SyntaxError;
}

function parse(args, options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (exc) {
    throw new UsageError(exc.message);
  }
}

function main(argv) {
  try {
    return dispatch(argv);
  } catch (exc) {
    if (!(exc instanceof UsageError)) throw exc;
    err(USAGE);
    err(`docvault: error: ${exc.message}`);
    return 2;
  }
}

function dispatch(argv) {
  const [cmd, ...rest] = argv;
  if (!['convert', 'verify', 'samples', 'demo'].includes(cmd)) {
    throw new UsageError(cmd ? `invalid choice: '${cmd}'` : 'the following arguments are required: cmd');
  }
  if (cmd === 'samples' || cmd === 'verify') {
    const { positionals } = parse(rest, {});
    if (positionals.length !== 1) throw new UsageError('expected one argument: OUT_DIR');
    if (cmd === 'verify') return verifyCommand(positionals[0]);
    const files = samples.generate(positionals[0]);
    out(`Wrote ${files.length} sample files to ${positionals[0]}`);
    return 0;
  }
  let inDir;
  let outDir;
  let maxChars;
  let opts;
  let failOn = false;
  if (cmd === 'demo') {
    const { values, positionals } = parse(rest, { dir: { type: 'string' }, jobs: { type: 'string' } });
    if (positionals.length) throw new UsageError(`unrecognized arguments: ${positionals.join(' ')}`);
    intOption(values, 'jobs', 1);
    const root = values.dir === undefined ? 'demo_out' : values.dir;
    samples.generate(path.join(root, 'input'), { extras: true, rich: true });
    inDir = path.join(root, 'input');
    outDir = path.join(root, 'vault');
    maxChars = 8000;
    opts = { incremental: true, sarifPath: path.join(root, 'findings.sarif'), xlsxFormulas: true, emlAttachments: true };
  } else {
    const { values, positionals } = parse(rest, CONVERT_OPTIONS);
    if (positionals.length < 2) throw new UsageError('the following arguments are required: in_dir, out_dir');
    if (positionals.length > 2) throw new UsageError(`unrecognized arguments: ${positionals.slice(2).join(' ')}`);
    [inDir, outDir] = positionals;
    failOn = Boolean(values['fail-on-findings']);
    maxChars = intOption(values, 'max-chars', 20000);
    intOption(values, 'jobs', 1);
    const mb = intOption(values, 'max-unzipped-mb', 256);
    const ratio = intOption(values, 'max-zip-ratio', 200);
    if (values['update-baseline'] && !values.baseline) throw new UsageError('--update-baseline needs --baseline FILE');
    if (values['verify-outputs'] && !values.incremental) throw new UsageError('--verify-outputs needs --incremental');
    opts = {
      incremental: Boolean(values.incremental), baseline: values.baseline || null,
      updateBaseline: Boolean(values['update-baseline']), sarifPath: values.sarif || null,
      skipExt: new Set((values['skip-ext'] || '').split(',').map((e) => e.trim()).filter(Boolean)
        .map((e) => '.' + e.toLowerCase().replace(/^\.+/, ''))),
      comments: !values['no-comments'], xlsxFormulas: Boolean(values['xlsx-formulas']),
      emlAttachments: Boolean(values['eml-attachments']), detectors: values.detectors || null,
      today: values.today || null, verifyOutputs: Boolean(values['verify-outputs']),
      limits: { max_unzipped: mb * MB, max_ratio: ratio },
    };
  }
  let summary;
  try {
    summary = pipeline.run(inDir, outDir, maxChars, opts);
  } catch (exc) {
    if (!isRunError(exc)) throw exc;
    err(`docvault: ${exc.message}`);
    return 2;
  }
  printSummary(summary, outDir);
  if (cmd === 'demo') {
    const again = pipeline.run(inDir, outDir, maxChars, opts);
    out(`Second run (incremental): converted ${again.converted.length}, unchanged ${again.unchanged.length}`);
    out(`SARIF: ${opts.sarifPath}`);
    out(`Link index: ${path.join(outDir, 'links.md')}`);
    const r = pipeline.verify(outDir);
    out(`Verify: ${r.checked} outputs, ${r.missing.length + r.modified.length} problems`);
  }
  if (summary.errors.length) return 1;
  if (cmd === 'convert' && failOn && !opts.updateBaseline && summary.findings.length) return 3;
  return 0;
}

module.exports = { main };
