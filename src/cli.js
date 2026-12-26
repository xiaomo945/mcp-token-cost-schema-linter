#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildFinOpsMarkdownReport, buildSarifReport, scanWorkspace } = require('./linter');

const args = process.argv.slice(2);
const dirIdx = args.indexOf('--dir');
const targetDir = path.resolve(dirIdx !== -1 && args[dirIdx + 1] ? args[dirIdx + 1] : process.cwd());
const maxIdx = args.indexOf('--max-tokens');
const maxTokens = maxIdx !== -1 && args[maxIdx + 1] ? Number(args[maxIdx + 1]) : 4000;
const sarifIdx = args.indexOf('--sarif');
const sarifOut = sarifIdx !== -1 && args[sarifIdx + 1] ? path.resolve(args[sarifIdx + 1]) : null;

const audit = scanWorkspace(targetDir);
const md = buildFinOpsMarkdownReport(audit);
console.log(md);

if (sarifOut) {
  fs.mkdirSync(path.dirname(sarifOut), { recursive: true });
  fs.writeFileSync(sarifOut, JSON.stringify(buildSarifReport(audit, targetDir), null, 2), 'utf8');
}

const failedBudget = Number.isFinite(maxTokens) && audit.metrics.totalTokens > maxTokens;
if (audit.metrics.criticalCount > 0 || failedBudget) {
  process.exitCode = 1;
}
