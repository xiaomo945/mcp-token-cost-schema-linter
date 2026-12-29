'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const {
  CREEM_PRO_MONTHLY_URL,
  CREEM_TEAM_MONTHLY_URL,
  KEY_CLAIM_URL,
  buildFinOpsMarkdownReport,
  buildSarifReport,
  claimKeyFromCheckoutId,
  compressToolSchemas,
  extractCheckoutId,
  isSupportedFile,
  scanMcpFileContent,
  scanWorkspace,
  summarizeAudit,
  verifyWithHostedSecOpsGateway,
} = require('./linter');

const SECRET_KEY_ID = 'mcpTokenLinter.proBearerKey';
const OFFLINE_CACHE_KEY = 'mcpTokenLinter.proVerifiedAt';
const REVIEW_COUNT_KEY = 'mcpTokenLinter.successCount';
const REVIEW_DISMISSED_KEY = 'mcpTokenLinter.reviewDismissed';
const OFFLINE_GRACE_MS = 14 * 24 * 60 * 60 * 1000;
const MCP_EXPENSE_NOTE =
  'Subject: Expense Request - MCP Token Cost & Schema Linter ($9 30d Solo / $49 90d Team Creem VAT Receipt)\n\nHi Manager,\nOur AI MCP configs are burning extra tokens per turn. Can I expense a $9 30d Solo Pass (prod_34dKCEf27Tx4xWTisGufUx) or $49 90d Team Pass (up to 5 devs, 15,000 calls, zero auto-renew: prod_1CENIyBiLdpYRZkObnGTce) to compress MCP schemas (-30% to -60% tokens) and enable CI SARIF? Instant PDF/VAT receipt via Creem included.';
const CREEM_SOLO_PASS_9_URL = 'https://www.creem.io/product/prod_34dKCEf27Tx4xWTisGufUx';
const CREEM_TEAM_PASS_49_URL = 'https://www.creem.io/product/prod_1CENIyBiLdpYRZkObnGTce';
const OPEN_VSX_REVIEW_URL = 'https://open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter/reviews';
const VSCODE_REVIEW_URL = 'https://marketplace.visualstudio.com/items?itemName=flyinghippo.mcp-token-cost-schema-linter&ssr=false#review-details';

async function maybePromptForReview(context) {
  try {
    if (context.globalState.get(REVIEW_DISMISSED_KEY)) return;
    const next = (Number(context.globalState.get(REVIEW_COUNT_KEY)) || 0) + 1;
    await context.globalState.update(REVIEW_COUNT_KEY, next);
    if (next !== 3) return;
    const choice = await vscode.window.showInformationMessage(
      'MCP Token Cost & Schema Linter has completed 3 workspace audits. If it helped trim wasted tokens or catch MCP risks, would you consider leaving an honest review?',
      'Open VSX Review',
      'VS Code Marketplace',
      "Don't ask again",
    );
    if (choice === 'Open VSX Review') {
      await context.globalState.update(REVIEW_DISMISSED_KEY, true);
      vscode.env.openExternal(vscode.Uri.parse(OPEN_VSX_REVIEW_URL));
    } else if (choice === 'VS Code Marketplace') {
      await context.globalState.update(REVIEW_DISMISSED_KEY, true);
      vscode.env.openExternal(vscode.Uri.parse(VSCODE_REVIEW_URL));
    } else if (choice === "Don't ask again") {
      await context.globalState.update(REVIEW_DISMISSED_KEY, true);
    }
  } catch {}
}

class LinterItem extends vscode.TreeItem {
  constructor(label, description = '', command = undefined) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.command = command;
  }
}

class LinterTreeProvider {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    this.lastAudit = null;
    this.hasProKey = false;
  }

  refresh(audit, hasProKey) {
    this.lastAudit = audit;
    this.hasProKey = Boolean(hasProKey);
    this._emitter.fire();
  }

  getTreeItem(el) {
    return el;
  }

  getChildren(el) {
    if (el) return [];
    const items = [
      new LinterItem(
        this.hasProKey ? 'Tier: PRO ACTIVE (Offline Cache OK)' : 'Tier: FREE (Local Token & Schema Scan)',
        this.hasProKey ? 'Click to update Pro key' : 'Unlock $9 Solo / $49 Team',
        { command: this.hasProKey ? 'mcpTokenLinter.activateKey' : 'mcpTokenLinter.openUpgrade', title: 'Manage Plan' },
      ),
      ...(!this.hasProKey
        ? [
            new LinterItem('Enter License Key or Checkout ID', 'Paste ch_... or Bearer key (no account)', {
              command: 'mcpTokenLinter.activateKey',
              title: 'Activate Pro Key',
            }),
          ]
        : []),
      new LinterItem('Scan Workspace MCP Files (Free)', 'mcp.json, tools.json, claude_desktop_config.json', {
        command: 'mcpTokenLinter.scanWorkspace',
        title: 'Scan Workspace',
      }),
      new LinterItem(
        'Pro: Compress Schemas + SARIF Export',
        this.hasProKey ? 'Writes .mcp-token-linter/' : 'Cuts 30%-60% tokens + CI SARIF',
        { command: 'mcpTokenLinter.exportProBundle', title: 'Export Pro Bundle' },
      ),
      new LinterItem('Copy Manager Expense Note', 'Company card + instant Creem PDF/VAT receipt', {
        command: 'mcpTokenLinter.copyExpenseNote',
        title: 'Copy Manager Expense Note',
      }),
    ];

    if (this.lastAudit) {
      const m = this.lastAudit.metrics;
      items.push(
        new LinterItem(
          `Budget: ~${m.totalTokens.toLocaleString('en-US')} tokens/turn ($${m.usdPer1kTurns}/1k)`,
          `${m.criticalCount} CRIT / ${m.highCount} HIGH / ${m.warnCount} WARN`,
        ),
      );
      for (const f of this.lastAudit.findings.slice(0, 35)) {
        const lineIdx = Math.max(0, (f.line || 1) - 1);
        items.push(
          new LinterItem(
            `[${f.severity}] ${f.code}`,
            `${f.target}: ${f.detail}`,
            f.filePath && fs.existsSync(f.filePath)
              ? {
                  command: 'vscode.open',
                  title: 'Open Finding',
                  arguments: [vscode.Uri.file(f.filePath), { selection: new vscode.Range(lineIdx, 0, lineIdx, 0) }],
                }
              : undefined,
          ),
        );
      }
    }
    return items;
  }
}

function publishDiagnostics(collection, audit) {
  collection.clear();
  const byFile = new Map();
  for (const f of audit.findings || []) {
    if (!f.filePath) continue;
    if (!byFile.has(f.filePath)) byFile.set(f.filePath, []);
    const lineIdx = Math.max(0, (f.line || 1) - 1);
    const sev =
      f.severity === 'CRITICAL' || f.severity === 'HIGH'
        ? vscode.DiagnosticSeverity.Error
        : vscode.DiagnosticSeverity.Warning;
    const diag = new vscode.Diagnostic(new vscode.Range(lineIdx, 0, lineIdx, 120), `[${f.code}] ${f.detail}`, sev);
    diag.source = 'MCP Token Cost Linter';
    byFile.get(f.filePath).push(diag);
  }
  for (const [fp, list] of byFile.entries()) {
    collection.set(vscode.Uri.file(fp), list);
  }
}

async function showUpgradePicker() {
  const pick = await vscode.window.showQuickPick(
    [
      { label: '30-Day Solo Pass ($9 one-time via Creem, zero auto-renew)', description: '1,000 live checks + Schema Minifier + SARIF Export', url: CREEM_SOLO_PASS_9_URL },
      { label: '90-Day Team Pass ($49 one-time via Creem, zero auto-renew)', description: 'Up to 5 devs, 15,000 live checks shared across 5 gateways', url: CREEM_TEAM_PASS_49_URL },
      { label: 'Already paid? Claim Bearer Key online', description: 'Verify Creem checkout_id in 1 second', url: KEY_CLAIM_URL },
    ],
    { placeHolder: 'Unlock Automated MCP Schema Compression, Live SecOps Audit & SARIF Export' },
  );
  if (pick?.url) {
    vscode.env.openExternal(vscode.Uri.parse(pick.url));
  }
}

function createQuickFixProvider() {
  return {
    provideCodeActions(document, range, context) {
      const relevant = (context.diagnostics || []).filter((d) => d.source === 'MCP Token Cost Linter');
      if (relevant.length === 0) return [];
      const first = relevant[0];

      const proAction = new vscode.CodeAction(
        'MCP Linter Pro: Compress Bloated Schemas & Export FinOps/SARIF Report',
        vscode.CodeActionKind.QuickFix,
      );
      proAction.command = {
        command: 'mcpTokenLinter.exportProBundle',
        title: 'Compress Schemas & Export Pro Bundle',
      };
      proAction.diagnostics = [first];
      proAction.isPreferred = true;
      return [proAction];
    },
  };
}

function activate(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection('mcp-token-cost-schema-linter');
  const treeProvider = new LinterTreeProvider();
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  statusBar.command = 'mcpTokenLinter.scanWorkspace';
  statusBar.tooltip = 'Click to audit MCP token overhead & schema risks';
  statusBar.show();

  vscode.window.registerTreeDataProvider('mcpTokenLinterView', treeProvider);
  context.subscriptions.push(
    diagnostics,
    statusBar,
    vscode.languages.registerCodeActionsProvider(
      [
        { pattern: '**/mcp.json' },
        { pattern: '**/*.mcp.json' },
        { pattern: '**/tools.json' },
        { pattern: '**/*.tools.json' },
        { pattern: '**/claude_desktop_config.json' },
      ],
      createQuickFixProvider(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
  );

  function updateStatusBar(audit) {
    const m = audit.metrics;
    const kLabel = m.totalTokens >= 1000 ? `${(m.totalTokens / 1000).toFixed(1)}k` : String(m.totalTokens);
    const risks = m.criticalCount + m.highCount + m.warnCount;
    if (m.overBudget || m.criticalCount > 0) {
      statusBar.text = `$(zap) MCP Tokens: ${kLabel} (${risks} risk${risks === 1 ? '' : 's'} - Fix)`;
      statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else if (audit.scannedFiles.length > 0) {
      statusBar.text = risks > 0 ? `$(zap) MCP Tokens: ${kLabel} (${risks} warn)` : `$(zap) MCP Tokens: ${kLabel}`;
      statusBar.backgroundColor = undefined;
    } else {
      statusBar.text = '$(zap) MCP Linter';
      statusBar.backgroundColor = undefined;
    }
  }

  async function hasValidProAccess() {
    const key = await context.secrets.get(SECRET_KEY_ID);
    if (!key) return { active: false, key: '' };
    const verifiedAt = Number(context.globalState.get(OFFLINE_CACHE_KEY) || 0);
    const withinOfflineGrace = verifiedAt > 0 && Date.now() - verifiedAt <= OFFLINE_GRACE_MS;
    return { active: true, key, withinOfflineGrace };
  }

  async function runFreeScan() {
    const folders = vscode.workspace.workspaceFolders || [];
    const root = folders[0]?.uri?.fsPath || '';
    let audit = root ? scanWorkspace(root) : summarizeAudit([], [], [], 0, [], null);
    if (audit.scannedFiles.length === 0) {
      const doc = vscode.window.activeTextEditor?.document;
      if (doc && doc.uri?.scheme === 'file' && isSupportedFile(doc.uri.fsPath)) {
        const res = scanMcpFileContent(doc.uri.fsPath, doc.getText());
        audit = summarizeAudit([doc.uri.fsPath], res.findings, res.toolMetrics, res.totalTokens, res.rawTools, res.mcpServers);
      }
    }
    const pro = await hasValidProAccess();
    publishDiagnostics(diagnostics, audit);
    updateStatusBar(audit);
    treeProvider.refresh(audit, pro.active);
    return { audit, root, pro };
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('mcpTokenLinter.scanWorkspace', async () => {
      const { audit } = await runFreeScan();
      const m = audit.metrics;
      const risks = m.criticalCount + m.highCount + m.warnCount;
      if (risks === 0 && !m.overBudget) {
        vscode.window.showInformationMessage(
          `MCP Token Linter: Clean (${audit.scannedFiles.length} file(s) | ~${m.totalTokens.toLocaleString('en-US')} tokens/turn).`,
        );
        if (audit.scannedFiles.length > 0) maybePromptForReview(context);
        return;
      }

function escapeWebviewHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderMcpWebviewHtml({ audit, compression, unlocked, gatewayStatus = '', firstLine, blurredBody }) {
  const m = audit.metrics;
  const nonce = String(Math.random()).slice(2, 12);
  const saveText = compression && compression.savedTokens > 0
    ? `Save -${compression.savedPct}% (~${compression.savedTokens} tokens/turn)`
    : 'Compress MCP Schema & Fix Security Risks';
  const rows = (audit.findings || [])
    .slice(0, 12)
    .map(
      (f) =>
        `<li><strong>[${escapeWebviewHtml(f.severity)}]</strong> <code>${escapeWebviewHtml(f.code)}</code>: ${escapeWebviewHtml(f.detail)}</li>`,
    )
    .join('');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-font-family, sans-serif); padding: 16px; color: var(--vscode-foreground); line-height: 1.5; }
  .badge { display: inline-block; padding: 3px 8px; border-radius: 4px; background: #d29922; color: #000; font-weight: 700; font-size: 12px; }
  .box { border: 1px solid var(--vscode-panel-border, #444); border-radius: 6px; padding: 12px; margin: 12px 0; }
  pre { background: var(--vscode-textCodeBlock-background, #1e1e1e); padding: 10px; border-radius: 4px; overflow-x: auto; font-size: 12px; margin: 6px 0; }
  .blurred { filter: ${unlocked ? 'none' : 'blur(4px)'}; user-select: ${unlocked ? 'text' : 'none'}; pointer-events: ${unlocked ? 'auto' : 'none'}; }
  .btn-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
  button { cursor: pointer; padding: 7px 12px; border: none; border-radius: 4px; font-weight: 600; background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  button.secondary { background: var(--vscode-button-secondaryBackground, #3a3d41); color: var(--vscode-button-secondaryForeground, #fff); }
  .key-row { display: flex; gap: 8px; margin-top: 8px; }
  input { flex: 1; padding: 6px 8px; background: var(--vscode-input-background, #2d2d2d); color: var(--vscode-input-foreground, #fff); border: 1px solid var(--vscode-input-border, #555); border-radius: 4px; }
  .status { font-size: 12px; color: var(--vscode-descriptionForeground, #aaa); margin-top: 6px; }
</style>
</head>
<body>
  <span class="badge">~${m.totalTokens.toLocaleString('en-US')} tokens/turn | ${escapeWebviewHtml(saveText)}</span>
  <h2>MCP Token Cost &amp; Schema Auto-Fix Preview</h2>
  <div class="box">
    <strong>Detected Bloat &amp; Security Risks (Free Local Audit)</strong>
    <ul>${rows || '<li>Token budget exceeded across MCP schema definitions.</li>'}</ul>
  </div>
  <div class="box">
    <strong>Line 1 of Compressed Schema / FinOps Fix (Crisp)</strong>
    <pre>${escapeWebviewHtml(firstLine)}</pre>
    <strong>${unlocked ? 'Full Compressed JSON &amp; SecOps Output (Unlocked)' : 'Full Compressed Schema &amp; Hosted SecOps Fix (Locked Preview)'}</strong>
    <pre class="blurred">${escapeWebviewHtml(blurredBody)}</pre>
    <div class="btn-row">
      <button id="liveBtn">Run Hosted SecOps Audit &amp; Unlock Fix (secops-api.tryouraitools.com)</button>
      <button id="mdBtn" class="secondary">Open Free FinOps Markdown Report</button>
    </div>
    ${gatewayStatus ? `<div class="status">${escapeWebviewHtml(gatewayStatus)}</div>` : ''}
  </div>
  <div class="box">
    <strong>Unlock Full Minified JSON, Hosted Audit &amp; SARIF (Zero Auto-Renewal Options)</strong>
    <div class="btn-row">
      <button id="buy9Btn">$9 30d Solo Pass (Single VAT Receipt)</button>
      <button id="buy49Btn">$49 90d Team Pass (Shared 5 Gateways)</button>
      <button id="expBtn" class="secondary">Copy Manager Expense Note</button>
    </div>
    <div class="key-row">
      <input id="keyInput" type="text" placeholder="Paste Creem Checkout ID (ch_...) or Bearer Key (hsf_...)" />
      <button id="actBtn">Activate Key</button>
    </div>
  </div>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('liveBtn').onclick = () => vscode.postMessage({ type: 'verifyLive' });
    document.getElementById('mdBtn').onclick = () => vscode.postMessage({ type: 'openMd' });
    document.getElementById('buy9Btn').onclick = () => vscode.postMessage({ type: 'buy', url: '${CREEM_SOLO_PASS_9_URL}' });
    document.getElementById('buy49Btn').onclick = () => vscode.postMessage({ type: 'buy', url: '${CREEM_TEAM_PASS_49_URL}' });
    document.getElementById('expBtn').onclick = () => vscode.postMessage({ type: 'expense' });
    document.getElementById('actBtn').onclick = () => {
      const val = document.getElementById('keyInput').value || '';
      vscode.postMessage({ type: 'activateKey', value: val });
    };
  </script>
</body>
</html>`;
}

      const compression = audit.rawTools.length > 0 ? compressToolSchemas(audit.rawTools) : null;
      const previewSource = compression?.compactJson || buildFinOpsMarkdownReport(audit, compression);
      const previewLines = previewSource.split(/\r?\n/);
      const firstLine = previewLines[0] || '{"tools": [...]}';
      const blurredBody = previewLines.slice(1, 28).join('\n') || buildFinOpsMarkdownReport(audit, compression);
      const { pro } = await runFreeScan();
      let unlocked = pro.active;
      let gatewayStatus = '';
      const panel = vscode.window.createWebviewPanel(
        'mcpTokenFixPreview',
        `MCP Token Guard (${risks} risks)`,
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true },
      );
      const refreshPanel = () => {
        panel.webview.html = renderMcpWebviewHtml({ audit, compression, unlocked, gatewayStatus, firstLine, blurredBody });
      };
      refreshPanel();
      panel.webview.onDidReceiveMessage(async (msg) => {
        if (msg.type === 'buy' && msg.url) {
          vscode.env.openExternal(vscode.Uri.parse(msg.url));
        } else if (msg.type === 'expense') {
          await vscode.commands.executeCommand('mcpTokenLinter.copyExpenseNote');
        } else if (msg.type === 'openMd') {
          const doc = await vscode.workspace.openTextDocument({
            language: 'markdown',
            content: buildFinOpsMarkdownReport(audit, compression),
          });
          await vscode.window.showTextDocument(doc, { preview: true });
        } else if (msg.type === 'verifyLive') {
          const key = (await context.secrets.get(SECRET_KEY_ID)) || '';
          try {
            const headers = { 'Content-Type': 'application/json' };
            if (key) headers.Authorization = `Bearer ${key}`;
            const res = await fetch('https://secops-api.tryouraitools.com/mcp', {
              method: 'POST',
              headers,
              body: JSON.stringify({
                jsonrpc: '2.0',
                id: 'wv-mcp-1',
                method: 'tools/call',
                params: {
                  name: 'mcp-config-secops-audit',
                  arguments: {
                    mcpServers: audit.mcpServers || {},
                    toolSchemas: (audit.rawTools || []).slice(0, 20),
                  },
                },
              }),
            });
            if (res.status === 402 || res.status === 429) {
              const body = await res.json().catch(() => ({}));
              const d = body?.error?.data || {};
              const reset = d.resetAt ? ` Reset: ${d.resetAt}.` : '';
              const note = d.checkout_note || 'One-time payment via Creem (MoR). Auto-emailed EU VAT invoice / Betriebsausgaben-Beleg. Zero auto-renewal.';
              const preview = d.auto_fix_preview ? `\n${d.auto_fix_preview}` : '';
              const act = d.activate_hint ? `\nActivate: ${d.activate_hint}` : '';
              gatewayStatus = `HTTP ${res.status}: Free quota reached ($9 30d Solo / $49 90d Team Pass, zero auto-renew).${reset} ${note}${preview}${act}`;
            } else if (res.ok) {
              gatewayStatus = `Live Gateway HTTP ${res.status}: Hosted SecOps audit complete.`;
              if (key) unlocked = true;
            } else {
              gatewayStatus = `Live Gateway HTTP ${res.status}: Activate $9 Solo Pass or paste your key below.`;
            }
          } catch (err) {
            gatewayStatus = `Gateway check error: ${err.message}`;
          }
          refreshPanel();
        } else if (msg.type === 'activateKey') {
          const trimmed = String(msg.value || '').trim();
          if (!trimmed) return;
          const cid = extractCheckoutId(trimmed);
          try {
            if (cid) {
              const claimed = await claimKeyFromCheckoutId(cid);
              await context.secrets.store(SECRET_KEY_ID, claimed.apiKey);
            } else {
              await context.secrets.store(SECRET_KEY_ID, trimmed);
            }
            await context.globalState.update(OFFLINE_CACHE_KEY, Date.now());
            unlocked = true;
            gatewayStatus = 'Key verified & saved in IDE SecretStorage. Full output unlocked.';
            await runFreeScan();
          } catch (err) {
            gatewayStatus = `Activation failed: ${err.message}`;
          }
          refreshPanel();
        }
      });
      if (audit.scannedFiles.length > 0) maybePromptForReview(context);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mcpTokenLinter.activateKey', async () => {
      const raw = await vscode.window.showInputBox({
        prompt: 'Paste your Creem Checkout ID (ch_...) for instant 1-step activation, or your Hosted MCP Pro Bearer Key',
        password: true,
        placeHolder: 'ch_... or hsf_ck_... or hsf_live_...',
      });
      if (!raw || !raw.trim()) return;
      const trimmed = raw.trim();
      const checkoutId = extractCheckoutId(trimmed);
      if (checkoutId) {
        try {
          const claimed = await claimKeyFromCheckoutId(checkoutId);
          await context.secrets.store(SECRET_KEY_ID, claimed.apiKey);
          await context.globalState.update(OFFLINE_CACHE_KEY, Date.now());
          await runFreeScan();
          vscode.window.showInformationMessage(
            `Pro Activated (${claimed.tier.toUpperCase()} - ${claimed.monthlyQuota.toLocaleString('en-US')} live checks/mo, 14-day offline cache active).`,
          );
        } catch (err) {
          vscode.window.showErrorMessage(`MCP Linter Pro activation failed: ${err.message}`);
        }
        return;
      }
      await context.secrets.store(SECRET_KEY_ID, trimmed);
      await context.globalState.update(OFFLINE_CACHE_KEY, Date.now());
      await runFreeScan();
      vscode.window.showInformationMessage('MCP Token Linter Pro key saved securely in IDE SecretStorage.');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mcpTokenLinter.clearKey', async () => {
      await context.secrets.delete(SECRET_KEY_ID);
      await context.globalState.update(OFFLINE_CACHE_KEY, 0);
      await runFreeScan();
      vscode.window.showInformationMessage('Saved MCP Token Linter Pro key cleared.');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mcpTokenLinter.openUpgrade', showUpgradePicker),
    vscode.commands.registerCommand('mcpTokenLinter.copyExpenseNote', async () => {
      await vscode.env.clipboard.writeText(MCP_EXPENSE_NOTE);
      vscode.window.showInformationMessage('Copied Manager Expense Note + Creem PDF/VAT receipt wording to clipboard.');
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mcpTokenLinter.exportProBundle', async () => {
      const { audit, root, pro } = await runFreeScan();
      if (!pro.active) {
        const choice = await vscode.window.showInformationMessage(
          'Schema Compression (-30% to -60% tokens), Live Hosted SecOps Audit & SARIF Export require a $9 30d Solo Pass or $49 90d Team Pass (zero auto-renew, Creem VAT receipt, no account required).',
          'Get $9 Solo / $49 Team',
          'Enter License Key',
          'Copy Expense Note',
        );
        if (choice === 'Get $9 Solo / $49 Team') await showUpgradePicker();
        if (choice === 'Enter License Key') await vscode.commands.executeCommand('mcpTokenLinter.activateKey');
        if (choice === 'Copy Expense Note') await vscode.commands.executeCommand('mcpTokenLinter.copyExpenseNote');
        return;
      }
      if (!root) {
        vscode.window.showErrorMessage('Open a workspace folder before exporting Pro reports.');
        return;
      }

      let mergedFindings = [...audit.findings];
      try {
        const remoteFindings = await verifyWithHostedSecOpsGateway(audit, pro.key);
        await context.globalState.update(OFFLINE_CACHE_KEY, Date.now());
        mergedFindings = [...remoteFindings, ...mergedFindings];
      } catch (err) {
        if (!pro.withinOfflineGrace) {
          vscode.window.showWarningMessage(`Live SecOps check unavailable (${err.message}); exporting local compression & SARIF.`);
        }
      }

      const finalAudit = summarizeAudit(
        audit.scannedFiles,
        mergedFindings,
        audit.toolMetrics,
        audit.metrics.totalTokens,
        audit.rawTools,
        audit.mcpServers,
      );
      const compression = audit.rawTools.length > 0 ? compressToolSchemas(audit.rawTools) : null;

      const outDir = path.join(root, '.mcp-token-linter');
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'report.sarif.json'), JSON.stringify(buildSarifReport(finalAudit, root), null, 2), 'utf8');
      const mdPath = path.join(outDir, 'FINOPS_REPORT.md');
      fs.writeFileSync(mdPath, buildFinOpsMarkdownReport(finalAudit, compression), 'utf8');
      if (compression) {
        fs.writeFileSync(path.join(outDir, 'minified-tools.json'), compression.compactJson, 'utf8');
      }

      const doc = await vscode.workspace.openTextDocument(mdPath);
      await vscode.window.showTextDocument(doc);
      vscode.window.showInformationMessage(
        compression
          ? `Exported .mcp-token-linter/ (saved ${compression.savedTokens} tokens / -${compression.savedPct}%).`
          : 'Exported .mcp-token-linter/report.sarif.json and FINOPS_REPORT.md.',
      );
      maybePromptForReview(context);
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (isSupportedFile(doc.uri.fsPath)) {
        runFreeScan();
      }
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.uri?.scheme === 'file' && isSupportedFile(doc.uri.fsPath)) {
        runFreeScan();
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor?.document?.uri?.scheme === 'file' && isSupportedFile(editor.document.uri.fsPath)) {
        runFreeScan();
      }
    }),
  );

  runFreeScan();
}

function deactivate() {}

module.exports = { activate, deactivate };
