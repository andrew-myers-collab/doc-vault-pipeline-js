'use strict';
// Write findings as SARIF 2.1.0 for code-scanning tools and CI.
const fs = require('node:fs');
const { PATTERNS } = require('./scan');
const { jsonText } = require('./util');

const SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const ERROR_KINDS = new Set(['private_key', 'cloud_access_key', 'bearer_token', 'connection_password']);

function result(x) {
  return {
    ruleId: x.kind,
    level: x.severity || (ERROR_KINDS.has(x.kind) ? 'error' : 'warning'),
    message: { text: `Possible ${x.kind.replace(/_/g, ' ')}: ${x.preview}` },
    locations: [{ physicalLocation: {
      artifactLocation: { uri: x.file },
      region: { startLine: x.line } } }],
    partialFingerprints: { 'docvaultFingerprint/v1': x.fingerprint },
  };
}

// Build the SARIF log. Suppressed findings stay in it with a suppressions entry.
function toSarif(summary) {
  // Custom kinds come from the detector file, so a kind with no finding still has a rule.
  const kinds = [...new Set(PATTERNS.map((p) => p[0]).concat((summary.detectors || {}).names || []))].sort();
  const results = summary.findings.map(result);
  for (const x of summary.suppressed || []) {
    const r = result(x);
    r.suppressions = [{ kind: x.reason === 'inline' ? 'inSource' : 'external',
      justification: `Suppressed by ${x.reason}.` }];
    results.push(r);
  }
  const notes = summary.errors.map((e) => ({ level: 'error', message: { text: `${e.file}: ${e.error}` } }));
  return {
    $schema: SCHEMA,
    version: '2.1.0',
    runs: [{
      tool: { driver: {
        name: 'docvault',
        rules: kinds.map((k) => ({ id: k, shortDescription: { text: `Plaintext secret: ${k}` } })) } },
      invocations: [{ executionSuccessful: summary.errors.length === 0, toolExecutionNotifications: notes }],
      results,
    }],
  };
}

function writeSarif(path, summary) {
  fs.writeFileSync(path, jsonText(toSarif(summary), 2), 'utf8');
}

module.exports = { toSarif, writeSarif };
