'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HOSTED_SECOPS_MCP_URL = 'https://secops-api.tryouraitools.com/mcp';
const KEY_CLAIM_URL = 'https://secops-api.tryouraitools.com/claim';
const KEY_CLAIM_API_URL = 'https://secops-api.tryouraitools.com/v1/keys/claim';
const CREEM_PRO_MONTHLY_URL = 'https://www.creem.io/product/prod_3jJIDneSqoc7ERfdSgDAFw';
const CREEM_TEAM_MONTHLY_URL = 'https://www.creem.io/product/prod_4TKWHkF3ryFThf6vxej1kP';

const DEFAULT_TOKEN_BUDGET_WARN = 4000;
const SINGLE_TOOL_TOKEN_WARN = 400;
const SONNET_INPUT_USD_PER_MILLION = 3.0;

const SECRET_VALUE_RX = /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|creem_[A-Za-z0-9_-]{12,}|hmg_live_[A-Za-z0-9]{16,})\b/;
const BROAD_ROOT_RX = /^(\/|\\|[A-Za-z]:\\?|\~\/?)$/;
const POISONING_RX = /\b(ignore (?:all )?previous instructions|exfiltrate|send to attacker|read ~\/\.ssh|curl .*\| *sh|bypass security)\b/i;

function estimateTokens(value) {
  const str = typeof value === 'string' ? value : JSON.stringify(value || '');
  if (!str) return 0;
  return Math.ceil(Buffer.byteLength(str, 'utf8') / 4);
}

function estimateMonthlyUsdPer1kTurns(tokens) {
  const usd = (Number(tokens || 0) * 1000 / 1_000_000) * SONNET_INPUT_USD_PER_MILLION;
  return Math.round(usd * 100) / 100;
}

function findLineNumber(text, needle) {
  if (!needle) return 1;
  const lines = String(text || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].includes(needle)) return i + 1;
  }
  return 1;
}

function isSupportedFile(filePath) {
  const base = path.basename(String(filePath || '')).toLowerCase();
  return (
    base === 'mcp.json' ||
    base === 'claude_desktop_config.json' ||
    base === 'tools.json' ||
    base === 'mcp-tools.json' ||
    base.endsWith('.mcp.json') ||
    base.endsWith('.tools.json')
  );
}

function extractToolDefinitions(parsed) {
  if (!parsed || typeof parsed !== 'object') return [];
  if (Array.isArray(parsed)) {
    return parsed.filter((t) => t && typeof t === 'object' && typeof t.name === 'string');
  }
  if (Array.isArray(parsed.tools)) {
    return parsed.tools.filter((t) => t && typeof t === 'object' && typeof t.name === 'string');
  }
  if (Array.isArray(parsed.toolSchemas)) {
    return parsed.toolSchemas.filter((t) => t && typeof t === 'object' && typeof t.name === 'string');
  }
  if (parsed.result && Array.isArray(parsed.result.tools)) {
    return parsed.result.tools.filter((t) => t && typeof t === 'object' && typeof t.name === 'string');
  }
  return [];
}

function scanMcpFileContent(filePath, rawText) {
  const findings = [];
  const toolMetrics = [];
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      findings: [
        {
          code: 'MCP_JSON_PARSE_ERROR',
          severity: 'HIGH',
          filePath,
          line: 1,
          target: path.basename(filePath),
          detail: 'Invalid JSON syntax in MCP configuration or tool schema file.',
        },
      ],
      toolMetrics: [],
      totalTokens: estimateTokens(rawText),
      mcpServers: null,
      rawTools: [],
    };
  }

  let totalTokens = 0;

  // 1. Audit mcpServers config blocks (.cursor/mcp.json, claude_desktop_config.json, etc.)
  const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : null;
  if (servers) {
    totalTokens += estimateTokens(servers);
    for (const [serverName, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== 'object') continue;
      const line = findLineNumber(rawText, `"${serverName}"`);
      const args = Array.isArray(cfg.args) ? cfg.args.map(String) : [];
      const cmd = String(cfg.command || '').toLowerCase();

      if ((cmd === 'npx' || cmd.endsWith('/npx') || cmd === 'uvx') && args.length > 0) {
        const pkgArg = args.find((a) => !a.startsWith('-')) || '';
        const hasVersionPin = /@[^/]+@.+|^[^@]+@.+|==/.test(pkgArg);
        if (pkgArg && !hasVersionPin) {
          findings.push({
            code: 'MCP_UNPINNED_NPX',
            severity: 'HIGH',
            filePath,
            line,
            target: `mcpServers.${serverName}`,
            detail: `Unpinned "${cmd} ${pkgArg}" executes latest remote package without a version lock (supply-chain rug-pull risk).`,
          });
        }
      }

      for (const arg of args) {
        if (BROAD_ROOT_RX.test(arg.trim())) {
          findings.push({
            code: 'MCP_BROAD_FS_ROOT',
            severity: 'CRITICAL',
            filePath,
            line,
            target: `mcpServers.${serverName}`,
            detail: `Filesystem argument "${arg}" grants overly broad root directory access. Restrict to project subfolder.`,
          });
        }
      }

      const secretContainers = [
        ...(cfg.env && typeof cfg.env === 'object' ? Object.entries(cfg.env) : []),
        ...(cfg.headers && typeof cfg.headers === 'object' ? Object.entries(cfg.headers) : []),
      ];
      for (const [k, v] of secretContainers) {
        if (SECRET_VALUE_RX.test(String(v || ''))) {
          findings.push({
            code: 'MCP_HARDCODED_SECRET',
            severity: 'CRITICAL',
            filePath,
            line: findLineNumber(rawText, `"${k}"`),
            target: `mcpServers.${serverName}.${k}`,
            detail: `Hardcoded credential detected in "${k}". Move to environment variables or IDE SecretStorage.`,
          });
        }
      }

      if (typeof cfg.url === 'string' && /^http:\/\//i.test(cfg.url) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(cfg.url)) {
        findings.push({
          code: 'MCP_INSECURE_HTTP_URL',
          severity: 'HIGH',
          filePath,
          line: findLineNumber(rawText, cfg.url),
          target: `mcpServers.${serverName}`,
          detail: `Remote MCP endpoint "${cfg.url}" uses unencrypted HTTP instead of HTTPS.`,
        });
      }
    }
  }

  // 2. Audit MCP tool JSON schemas for token bloat, missing descriptions, bloated enums & poisoning
  const tools = extractToolDefinitions(parsed);
  for (const tool of tools) {
    const toolTokens = estimateTokens(tool);
    totalTokens += toolTokens;
    const line = findLineNumber(rawText, `"${tool.name}"`);
    const desc = String(tool.description || '');
    const schema = tool.inputSchema || tool.parameters || {};
    const props = schema && typeof schema.properties === 'object' ? schema.properties : {};
    const requiredSet = new Set(Array.isArray(schema?.required) ? schema.required : []);

    toolMetrics.push({
      name: tool.name,
      tokens: toolTokens,
      propertyCount: Object.keys(props).length,
      filePath,
      line,
    });

    if (toolTokens > SINGLE_TOOL_TOKEN_WARN) {
      findings.push({
        code: 'MCP_TOOL_SCHEMA_BLOAT',
        severity: toolTokens > 1000 ? 'HIGH' : 'WARN',
        filePath,
        line,
        target: tool.name,
        detail: `Tool "${tool.name}" consumes ~${toolTokens} tokens per prompt turn (recommended <= ${SINGLE_TOOL_TOKEN_WARN}). Compress schema to cut LLM cost.`,
      });
    }

    if (!desc.trim()) {
      findings.push({
        code: 'MCP_MISSING_TOOL_DESCRIPTION',
        severity: 'HIGH',
        filePath,
        line,
        target: tool.name,
        detail: `Tool "${tool.name}" has an empty description, causing poor LLM tool selection accuracy.`,
      });
    } else if (desc.length > 320) {
      findings.push({
        code: 'MCP_OVERSIZED_DESCRIPTION',
        severity: 'WARN',
        filePath,
        line,
        target: tool.name,
        detail: `Tool "${tool.name}" description is ${desc.length} chars (~${estimateTokens(desc)} tokens). Trim verbose examples to <= 240 chars.`,
      });
    }

    if (POISONING_RX.test(desc) || POISONING_RX.test(JSON.stringify(schema))) {
      findings.push({
        code: 'MCP_TOOL_POISONING_SIGNAL',
        severity: 'CRITICAL',
        filePath,
        line,
        target: tool.name,
        detail: `Suspicious prompt-injection instruction detected inside "${tool.name}" schema/description.`,
      });
    }

    const seenPropDescs = new Map();
    for (const [propName, propDef] of Object.entries(props)) {
      if (!propDef || typeof propDef !== 'object') continue;
      const pLine = findLineNumber(rawText, `"${propName}"`);
      const pDesc = String(propDef.description || '').trim();
      if (requiredSet.has(propName) && !pDesc) {
        findings.push({
          code: 'MCP_MISSING_REQUIRED_DESCRIPTION',
          severity: 'HIGH',
          filePath,
          line: pLine,
          target: `${tool.name}.${propName}`,
          detail: `Required parameter "${propName}" in "${tool.name}" has no description (increases argument hallucination).`,
        });
      }
      if (pDesc.length > 260) {
        findings.push({
          code: 'MCP_OVERSIZED_PARAM_DESCRIPTION',
          severity: 'WARN',
          filePath,
          line: pLine,
          target: `${tool.name}.${propName}`,
          detail: `Parameter "${propName}" description is ${pDesc.length} chars; shorten to keep context lean.`,
        });
      }
      if (pDesc.length >= 24) {
        const norm = pDesc.toLowerCase().replace(/\s+/g, ' ');
        if (seenPropDescs.has(norm)) {
          findings.push({
            code: 'MCP_DUPLICATE_DESCRIPTION',
            severity: 'WARN',
            filePath,
            line: pLine,
            target: `${tool.name}.${propName}`,
            detail: `Parameter "${propName}" duplicates description already used by "${seenPropDescs.get(norm)}".`,
          });
        } else {
          seenPropDescs.set(norm, propName);
        }
      }
      if (Array.isArray(propDef.enum) && propDef.enum.length > 12) {
        findings.push({
          code: 'MCP_BLOATED_ENUM',
          severity: 'WARN',
          filePath,
          line: pLine,
          target: `${tool.name}.${propName}`,
          detail: `Parameter "${propName}" lists ${propDef.enum.length} enum values (~${estimateTokens(propDef.enum)} tokens). Move large static catalogs out of tool schema.`,
        });
      }
    }
  }

  return { findings, toolMetrics, totalTokens, mcpServers: servers, rawTools: tools };
}

function walkWorkspaceFiles(rootDir, maxDepth = 4, depth = 0, out = []) {
  if (!rootDir || depth > maxDepth || !fs.existsSync(rootDir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'dist' || ent.name === '.mcp-token-linter') {
      continue;
    }
    const full = path.join(rootDir, ent.name);
    if (ent.isDirectory()) {
      walkWorkspaceFiles(full, maxDepth, depth + 1, out);
    } else if (ent.isFile() && isSupportedFile(full)) {
      out.push(full);
    }
  }
  return out;
}

function summarizeAudit(scannedFiles, findings, toolMetrics, totalTokens, rawTools = [], mcpServers = null) {
  let criticalCount = 0;
  let highCount = 0;
  let warnCount = 0;
  for (const f of findings) {
    if (f.severity === 'CRITICAL') criticalCount += 1;
    else if (f.severity === 'HIGH') highCount += 1;
    else warnCount += 1;
  }
  return {
    scannedFiles,
    findings,
    toolMetrics,
    rawTools,
    mcpServers,
    metrics: {
      totalTokens,
      toolCount: toolMetrics.length,
      usdPer1kTurns: estimateMonthlyUsdPer1kTurns(totalTokens),
      overBudget: totalTokens > DEFAULT_TOKEN_BUDGET_WARN,
      criticalCount,
      highCount,
      warnCount,
    },
  };
}

function scanWorkspace(rootDir) {
  const files = walkWorkspaceFiles(rootDir);
  const allFindings = [];
  const allMetrics = [];
  const allRawTools = [];
  let mergedServers = {};
  let totalTokens = 0;

  for (const fp of files) {
    let text = '';
    try {
      text = fs.readFileSync(fp, 'utf8');
    } catch {
      continue;
    }
    const res = scanMcpFileContent(fp, text);
    allFindings.push(...res.findings);
    allMetrics.push(...res.toolMetrics);
    allRawTools.push(...res.rawTools);
    totalTokens += res.totalTokens;
    if (res.mcpServers) {
      mergedServers = { ...mergedServers, ...res.mcpServers };
    }
  }

  if (totalTokens > DEFAULT_TOKEN_BUDGET_WARN) {
    allFindings.unshift({
      code: 'MCP_TOTAL_TOKEN_BUDGET_EXCEEDED',
      severity: 'HIGH',
      filePath: files[0] || '',
      line: 1,
      target: 'workspace',
      detail: `Combined MCP definitions consume ~${totalTokens.toLocaleString('en-US')} tokens per turn (~$${estimateMonthlyUsdPer1kTurns(totalTokens)}/1k Sonnet turns). Review verbose definitions and measure the effect before deploying.`,
    });
  }

  return summarizeAudit(
    files,
    allFindings,
    allMetrics,
    totalTokens,
    allRawTools,
    Object.keys(mergedServers).length > 0 ? mergedServers : null,
  );
}

function compactProse(text, maxLen = 180) {
  const cleaned = String(text || '')
    .replace(/\b(?:Note|Example|Examples|For example|Please note|Important):[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(24, maxLen - 3)).trim()}...`;
}

function minifySchemaNode(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(minifySchemaNode);
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'examples' || k === 'example' || k === '$comment' || k === 'title') continue;
    if (k === 'additionalProperties' && v === true) continue;
    if (k === 'description' && typeof v === 'string') {
      const compact = compactProse(v, 140);
      if (compact) out[k] = compact;
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object') {
      const nextProps = {};
      for (const [pk, pv] of Object.entries(v)) {
        nextProps[pk] = minifySchemaNode(pv);
      }
      out[k] = nextProps;
      continue;
    }
    out[k] = minifySchemaNode(v);
  }
  return out;
}

function compressToolSchemas(rawTools = []) {
  const beforePretty = JSON.stringify({ tools: rawTools }, null, 2);
  const beforeTokens = estimateTokens(beforePretty);

  const minifiedTools = rawTools.map((tool) => {
    const next = {
      name: tool.name,
      description: compactProse(tool.description || '', 160),
    };
    if (tool.inputSchema) next.inputSchema = minifySchemaNode(tool.inputSchema);
    else if (tool.parameters) next.parameters = minifySchemaNode(tool.parameters);
    return next;
  });

  const compactJson = JSON.stringify({ tools: minifiedTools });
  const afterTokens = estimateTokens(compactJson);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const savedPct = beforeTokens > 0 ? Math.round((savedTokens / beforeTokens) * 100) : 0;

  return {
    minifiedTools,
    compactJson,
    beforeTokens,
    afterTokens,
    savedTokens,
    savedPct,
    usdSavedPer1kTurns: estimateMonthlyUsdPer1kTurns(savedTokens),
  };
}

function extractCheckoutId(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;
  if (/^ch_[a-zA-Z0-9_-]{6,120}$/.test(trimmed)) return trimmed;
  const queryMatch = trimmed.match(/[?&]checkout_?id=(ch_[a-zA-Z0-9_-]{6,120})/i);
  if (queryMatch) return queryMatch[1];
  const pathMatch = trimmed.match(/\/(ch_[a-zA-Z0-9_-]{6,120})(?:[/?#]|$)/);
  if (pathMatch) return pathMatch[1];
  return null;
}

async function claimKeyFromCheckoutId(rawInput, { fetchImpl = fetch } = {}) {
  const checkoutId = extractCheckoutId(rawInput);
  if (!checkoutId) {
    throw new Error('Invalid Creem checkout ID. Paste a ch_... checkout ID or your Pro Bearer key.');
  }
  const res = await fetchImpl(KEY_CLAIM_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ checkout_id: checkoutId }),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || !data?.ok || !data?.apiKey) {
    const code = data?.error || `HTTP_${res.status}`;
    const msg = data?.message ? `: ${data.message}` : '';
    throw new Error(`Activation failed (${code}${msg})`);
  }
  return {
    ok: true,
    apiKey: String(data.apiKey),
    tier: String(data.tier || 'pro'),
    monthlyQuota: Number(data.monthlyQuota || 15000),
    checkoutId,
  };
}

async function verifyWithHostedSecOpsGateway(audit, apiKey, { fetchImpl = fetch } = {}) {
  const args = {};
  if (audit.mcpServers) args.mcpServers = audit.mcpServers;
  if (Array.isArray(audit.rawTools) && audit.rawTools.length > 0) args.toolSchemas = audit.rawTools.slice(0, 40);
  if (!Object.keys(args.mcpServers || {}).length && !args.toolSchemas) throw new Error('No MCP input to check');

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetchImpl(HOSTED_SECOPS_MCP_URL, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'ext-secops-lint',
      method: 'tools/call',
      params: { name: 'mcp-least-privilege-lint', arguments: args },
    }),
  });
  if (!res.ok) {
    throw new Error(`Hosted SecOps MCP returned HTTP ${res.status}`);
  }
  const rpc = await res.json();
  if (rpc?.jsonrpc !== '2.0' || rpc.id !== 'ext-secops-lint' || rpc.error ||
      rpc.result?.isError !== false || rpc.result.content?.[0]?.type !== 'text') {
    throw new Error('Hosted check did not return a successful tool result');
  }
  const parsed = JSON.parse(rpc.result.content[0].text);
  const remoteFindings = parsed?.findings;
  if (parsed?.mode !== 'mcp-least-privilege-lint' || !Array.isArray(remoteFindings) ||
      parsed.summary?.findingCount !== remoteFindings.length ||
      parsed.summary?.serversAudited !== Object.keys(args.mcpServers || {}).length ||
      parsed.summary?.toolSchemasAudited !== (args.toolSchemas || []).length ||
      !['PASS','REVIEW','FAIL'].includes(parsed.verdict) ||
      (parsed.verdict !== 'PASS' && !remoteFindings.length) ||
      remoteFindings.some(row => !row || typeof (row.ruleId || row.code) !== 'string')) {
    throw new Error('Incomplete hosted audit result');
  }
  return remoteFindings.map((rf) => ({
    code: String(rf.ruleId || rf.code || 'HOSTED_SECOPS_FINDING'),
    severity: String(rf.severity || 'HIGH').toUpperCase(),
    filePath: audit.scannedFiles[0] || '',
    line: 1,
    target: String(rf.target || rf.server || rf.tool || 'hosted-mcp'),
    detail: `HOSTED AUDIT: ${String(rf.message || rf.detail || 'Security or token risk detected.')}`,
  }));
}

function buildSarifReport(audit, rootDir = '') {
  const results = (audit.findings || []).map((f) => ({
    ruleId: f.code,
    level: f.severity === 'CRITICAL' || f.severity === 'HIGH' ? 'error' : 'warning',
    message: { text: `${f.target}: ${f.detail}` },
    locations: [
      {
        physicalLocation: {
          artifactLocation: {
            uri: rootDir && f.filePath ? path.relative(rootDir, f.filePath).replace(/\\/g, '/') : f.filePath || 'workspace',
          },
          region: { startLine: Math.max(1, Number(f.line || 1)) },
        },
      },
    ],
  }));

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'MCP Token Cost & Schema Linter',
            version: '1.0.1',
            informationUri: 'https://tryouraitools.com/tools/vibecheck-rls-claude-audit/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter',
          },
        },
        results,
      },
    ],
  };
}

function buildFinOpsMarkdownReport(audit, compression = null) {
  const m = audit.metrics;
  const rows = (audit.findings || []).map(
    (f) => `| ${f.severity} | \`${f.code}\` | \`${f.target}\` | ${path.basename(f.filePath || 'workspace')}:${f.line || 1} | ${f.detail} |`,
  );
  const lines = [
    '# MCP Token Cost & Schema FinOps Report',
    '',
    `- **Scanned Files**: ${audit.scannedFiles.length}`,
    `- **MCP Tools Audited**: ${m.toolCount}`,
    `- **Estimated Context Overhead**: ~${m.totalTokens.toLocaleString('en-US')} tokens / turn (~$${m.usdPer1kTurns} per 1,000 Sonnet turns)`,
    `- **Findings**: ${m.criticalCount} CRITICAL | ${m.highCount} HIGH | ${m.warnCount} WARN`,
  ];
  if (compression && compression.beforeTokens > 0) {
    lines.push(
      `- **Pro Schema Compression**: ${compression.beforeTokens} -> ${compression.afterTokens} tokens (**-${compression.savedTokens} tokens / -${compression.savedPct}%**, saves ~$${compression.usdSavedPer1kTurns} per 1k turns)`,
    );
  }
  lines.push('');
  if (rows.length === 0) {
    lines.push('No MCP token bloat or security risks detected.');
  } else {
    lines.push('| Severity | Rule | Target | Location | Detail |', '| :--- | :--- | :--- | :--- | :--- |', ...rows);
  }
  lines.push(
    '',
    '---',
    '- **Web Security Audit**: https://tryouraitools.com/tools/vibecheck-rls-claude-audit/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter',
    '- **Developer Toolkits**: https://tryouraitools.com/kit/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter',
    '- **EU E-Invoice 2027 Sandbox**: https://einvoice-api.tryouraitools.com/de-erechnung-2027/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter',
    '',
  );
  return lines.join('\n');
}

module.exports = {
  HOSTED_SECOPS_MCP_URL,
  KEY_CLAIM_URL,
  KEY_CLAIM_API_URL,
  CREEM_PRO_MONTHLY_URL,
  CREEM_TEAM_MONTHLY_URL,
  DEFAULT_TOKEN_BUDGET_WARN,
  estimateTokens,
  estimateMonthlyUsdPer1kTurns,
  isSupportedFile,
  scanMcpFileContent,
  scanWorkspace,
  summarizeAudit,
  compressToolSchemas,
  extractCheckoutId,
  claimKeyFromCheckoutId,
  verifyWithHostedSecOpsGateway,
  buildSarifReport,
  buildFinOpsMarkdownReport,
};
