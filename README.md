# doc-vault-pipeline-js

[![ci](https://github.com/andrew-myers-collab/doc-vault-pipeline-js/actions/workflows/ci.yml/badge.svg)](https://github.com/andrew-myers-collab/doc-vault-pipeline-js/actions/workflows/ci.yml)

Teams keep knowledge in Word, Excel and PowerPoint files that search tools and language models cannot read well, and those files often hold pasted passwords and keys. `docvault` converts a folder of office documents into a Markdown vault with source, hash and date front matter, and scans every output file for plaintext secrets. It writes a findings report with redacted previews. This is the JavaScript (Node 22, no dependencies) port of `doc-vault-pipeline`, which is written in Python. It has the same rules, rule kinds, report fields and exit codes, so you can compare the two implementations.

## Quick start

Needs Node 20 or later (tested here on Node 22). No `npm install` is needed, because the port has no dependencies.

```
node bin/cli.js demo
```

This generates synthetic documents in `demo_out/input`, converts them to `demo_out/vault` (incrementally, then a second time to show the skip, with `--xlsx-formulas` and `--eml-attachments` on), and prints the findings. It also writes `demo_out/findings.sarif` and the link index `demo_out/vault/links.md`, and ends with a `verify` check of the vault. `npm run demo` does the same. To convert a folder (the folder `samples` holds the same synthetic documents):

```
node bin/cli.js convert IN_DIR OUT_DIR [--max-chars 20000] [--incremental] [--jobs 4]
        [--baseline FILE [--update-baseline]] [--sarif FILE] [--fail-on-findings]
        [--max-unzipped-mb 256] [--max-zip-ratio 200] [--skip-ext .doc,.xls,.ppt]
        [--no-comments] [--xlsx-formulas] [--eml-attachments]
        [--detectors FILE] [--today YYYY-MM-DD] [--verify-outputs]
```

Other commands: `node bin/cli.js verify OUT_DIR` checks a vault against its manifest. `node bin/cli.js samples OUT_DIR` writes only the sample documents. Run the tests with `node --test` (or `npm test`).

Exit codes of `convert`: `0` success, `1` a file failed to convert, `2` bad usage or a missing baseline file, `3` unhidden findings when `--fail-on-findings` is set. Code 1 wins over 3. `--update-baseline` never returns 3. `verify` returns `1` when it finds a missing or modified output, or no usable manifest. `demo` returns `0` (or `1` if a file fails).

## Sample output (real run of the demo)

```
Converted 13 files, skipped 1, errors 0, findings 5
Suppressed: 1 (inline 1, baseline 0)
  engineering/deploy_runbook.docx.md:15 [cloud_access_key] Service account key: AKIA[REDACTED:20]
  engineering/deploy_runbook.docx.md:17 [connection_password] Connection: Server=db.example.test;Database=demo;User Id=demo_user;Password=Dem0[REDACTED:13]
  engineering/kickoff.pptx.md:14 [high_entropy] - Shared secret: q8Zk[REDACTED:31]
  engineering/notes.txt.md:10 [private_key] [REDACTED PRIVATE KEY BLOCK]
  finance/budget.xlsx.md:18 [bearer_token] | api_token | Bearer eyJh[REDACTED:59] |
Report: demo_out/vault/findings.md
Second run (incremental): converted 0, unchanged 13
SARIF: demo_out/findings.sarif
Link index: demo_out/vault/links.md
Verify: 19 outputs, 0 problems
```

Each output file looks like this:

```
---
source: finance/vendors.csv
sha256: 345953c6...
converted: 2026-11-30T21:07:57Z
---

| vendor | terms |
| --- | --- |
| Acme Supply | Net 30 |
```

## What it does

- Formats: `.docx`, `.xlsx`, `.pptx`, `.csv`, `.txt`, `.html`, `.htm`, `.eml`.
- Word: headings, lists, tables (merged cells, nested tables as text), header and footer text, hyperlinks, footnotes, comments (`--no-comments` leaves them out), content controls.
- Excel: stored values, dates and times (built-in and custom formats, 1904 date system), percent, currency, `[h]:mm` elapsed time, and formulas as `value (=formula)` with `--xlsx-formulas`.
- PowerPoint: slide text and speaker notes. Email: headers, best text body, attachment list, and text attachments (txt, csv, md, json up to 200 KB) with `--eml-attachments`.
- Output longer than `--max-chars` splits on line boundaries into `<name>.parts/<name>.partNN.md`, and the main file becomes an index stub.
- Detectors: private key blocks, cloud access keys (AWS `AKIA`/`ASIA`, Google `AIza`, Azure `AccountKey=`), passwords in connection strings and URLs, bearer tokens, and high-entropy tokens (24+ characters, mixed case and digits, Shannon entropy of 4.0 or more). A preview shows at most the first 4 characters of a secret and its length. Private keys show no characters.
- `--detectors FILE` adds your own regex detectors and switches off built-in kinds. `docvault:ignore`, `docvault:ignore-next-line` and `docvault:ignore[kind]` markers hide a finding on a line. `--baseline FILE` hides known findings by fingerprint, with an optional `"until": "YYYY-MM-DD"` expiry per entry (`--today DATE` sets the date for the check).
- `--incremental` keeps `OUT_DIR/.docvault-manifest.json`. A source with the same hash and all its outputs present is skipped. A deleted source has its outputs removed. `--verify-outputs` and `verify` also compare the hash of each output file.
- Every run writes `findings.md`, `findings.json`, `links.md` and `links.json` (links, backlinks and `#tags` of every source). `--sarif FILE` writes SARIF 2.1.0.
- The zip-bomb guard refuses an archive that is too large, has too many parts, or has a part with a compression ratio above `--max-zip-ratio`. It also checks archives nested one level deep.

## Design notes

- No dependencies. `src/zip.js` reads and writes zip files with `node:zlib`. `src/xml.js` is a small XML reader that gives a tree like Python ElementTree (tags as `{namespace}local`). `src/eml.js` is a small MIME reader. `src/html.js` is a forgiving HTML walker. `src/decimal.js` does exact decimal rounding with `BigInt`, so percent and currency text rounds half up like the original.
- One style: CommonJS in the whole project. The entry point is `bin/cli.js`, the command logic is in `src/cli.js`, and `src/pipeline.js` holds the run, manifest, baseline and verify code.
- The port is not a line-by-line copy. The scanner uses one table of `RegExp` rules with the `d` flag to get match spans, converters are plain functions that return Markdown, and the pipeline is synchronous.
- Rule kinds, messages, rounding, key order of `findings.json` and the order of findings are the same as in the original. The golden tests prove this on real output of the original.
- Output files use LF line ends on every system.

## Golden files

`golden/` holds nine cases. Each has `input/` (synthetic documents), `expected/` (the vault, reports, SARIF and manifest that the Python original wrote for that input), and `case.json` (options, exit code and summary lines). The tests run the port on each input and compare every output file with the expected one (the `converted:` time stamp and the output hashes in the manifest are not compared). See `golden/README.md`.

## Differences from the original

- `.pdf`, `.doc`, `.xls` and `.ppt` are not ported. The original reads PDF with the optional `pypdf` package and binary Office files with Microsoft Office on Windows (`office_convert.ps1`). The port lists these types as skipped, as it does for any other unsupported type.
- `--jobs N` is accepted and checked as a number, but the port runs in one process. The original makes the same output for every N.
- Zip files in `samples` and in the demo are written by the port, so their bytes (not their content) differ from the original samples. The generated email `handoff.eml` has a fixed boundary text, so a second demo run in the same folder converts 0 files (the original converts that one file again because its boundary is random).
- Detector patterns are JavaScript regular expressions. A leading `(?i)`, `(?m)` or `(?s)` flag and `(?P<name>...)` groups work as in Python. `(?x)` is refused. The built-in `\b` and `\d` are ASCII only.
- `--today` accepts only `YYYY-MM-DD` (Python 3.11 and later also accept other ISO 8601 forms).
- The HTML reader knows about 30 named character references. The MIME reader covers plain and HTML bodies, `multipart/mixed`, `alternative` and `related`, base64, quoted-printable, RFC 2047 words and RFC 2231 file names. It does not read nested `message/rfc822` parts or address groups.
- ZIP64 and encrypted zip parts are not supported. The text of an XML parse error differs from Python (the label is `ParseError`). Errors that the original names (`BadZipFile`, `ZipBombError`, `KeyError`, `ValueError`) have the same label and, for the cases in the golden files, the same text.
- The command-line parser is `node:util` `parseArgs`. It does not accept an abbreviated option such as `--max` for `--max-chars`. The usage text is different. Bad usage still exits with code 2.
- The original writes output files with the line end of the operating system. The port always writes LF.
- Not in the original and not in the port: HTML or SVG output, a web page.

## Limits

- Regex detection. It misses secrets in unusual formats and flags some random-looking identifiers.
- The 4-character prefix in a preview can still reveal a short or guessable secret. Treat the report as sensitive.
- A fingerprint is a truncated hash of the secret. Someone who holds the baseline file could test guesses for a weak password. Keep the baseline in a private repository.
- Anyone who edits a source can add `docvault:ignore` and hide a secret. Review the baseline file and the markers like code.
- Word: no images or text boxes, no endnotes, and a comment is not tied to the text it marks. Excel: stored values only (formulas are shown, not calculated). PowerPoint: slide text and notes only. Email: no PDF or Office attachments.
- Links come from Markdown-style text and Word hyperlinks only.
- Incremental mode trusts the hash taken before conversion. `--verify-outputs` shows edits, not who made them.
- A custom detector is a regex that you write. A pattern with heavy backtracking can make the scan slow. The rule file is trusted input.
- The zip guard uses the sizes in the zip directory and finds nested archives by file name only.
- This tool is a scanning aid. It does not make a document set compliant with any standard.

## Data

All data is synthetic. Every secret in the samples is fake and planted on purpose by `src/samples.js`.

All data is synthetic.

## License

MIT. See `LICENSE`.
