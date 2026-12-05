# Golden files

These files were made by running the Python original (`doc-vault-pipeline`) on synthetic input. All data is synthetic.

Each folder is one case:

- `input/` holds the input documents. `nocomments` and `baseline` use the input of `defects` (see `"input"` in `case.json`).
- `extra/` holds the option files (a detector file or a baseline file), where a case needs them.
- `expected/` holds the output folder that the original wrote (vault, `findings.md`, `findings.json`, `links.md`, `links.json`, `findings.sarif`, and the manifest when `--incremental` is set).
- `case.json` holds the options (`{out}` and `{extra}` stand for folders that the test sets), the exit code of the original, and its summary lines (without the `Report:` line, which shows a local path).

| Case | What it covers |
| --- | --- |
| `clean` | Seven documents with no secret. Exit 0. Splitting of a long text file. |
| `defects` | The demo input: five planted secrets, one inline suppression, links, tags, SARIF. Exit 0. |
| `formats` | Word merged cells, content controls, footnotes, comments; Excel formats and 1904 dates; PowerPoint; HTML; CSV; email attachments; a zip bomb, a file that is not a zip, a missing part. Exit 1 (three files fail). |
| `suppress` | Custom detectors, disabled built-in kind, inline markers, split parts, Unicode, `--today`. Exit 3. |
| `nocomments` | `--no-comments` on the demo input. Exit 3. |
| `baseline` | A baseline with an expired entry, an active entry, an entry without date and a stale entry. Exit 3. |
| `links` | Markdown links, wiki links, external links with credentials, tags, backlinks, broken and ambiguous links. |
| `mime` | Related, nested and base64 emails, RFC 2047 and 2231 names, quoted-printable, a Latin-1 body. |
| `csvhtml` | CSV with odd quoting and ragged rows; HTML with broken markup. |

`demo_stdout.txt` holds the summary lines of `python -m docvault demo` (without the lines that show local paths).

How the tests compare: text is compared after CRLF to LF, the `converted:` line is replaced, and in the manifest the `out_sha256` hashes are dropped (the original wrote CRLF files on Windows, so their hashes differ). The `sha256` line of each output is the hash of the source file, so the input files must keep their exact bytes. `.gitattributes` marks `golden/**/input/**` as `-text` for this reason.
