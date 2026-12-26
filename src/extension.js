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
  'Subject: Expense Request - MCP Token Cost & Schema Linter Pro ($49/mo Creem VAT Receipt)\n\nHi Manager,\nOur AI MCP configs are burning extra tokens per turn. Can I expense MCP Token Cost & Schema Linter Pro ($49/mo, cuts 30%-60% MCP schema tokens + live Hosted SecOps audit)? Creem issues an instant PDF/VAT receipt immediately at checkout.';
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
        this.hasProKey ? 'Click to update Pro key' : 'Unlock Pro ($49/mo)',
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
      { label: 'MCP SecOps & FinOps Pro ($49/mo via Creem)', description: '15,000 live checks/mo + Schema Minifier + SARIF Export', url: CREEM_PRO_MONTHLY_URL },
      { label: 'MCP SecOps & FinOps Team ($149/mo via Creem)', description: '75,000 live checks/mo for multi-repo CI/CD teams', url: CREEM_TEAM_MONTHLY_URL },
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

      const compression = audit.rawTools.length > 0 ? compressToolSchemas(audit.rawTools) : null;
      const saveHint = compression && compression.savedTokens > 0
        ? `Save -${compression.savedPct}% (~${compression.savedTokens} tokens/turn)`
        : 'Fix bloat & security warnings';

      const pick = await vscode.window.showQuickPick(
        [
          {
            label: `$(eye) Preview Schema Compression & FinOps Report (${saveHint})`,
            description: 'Local preview before exporting compressed JSON & SARIF',
            action: 'preview',
          },
          {
            label: '$(shield) Export Compressed JSON, SARIF & Hosted SecOps Audit (Pro)',
            description: 'Requires $49/mo Pro key (14-day offline grace via Creem)',
            action: 'export',
          },
          {
            label: '$(key) Unlock Pro ($49/mo / Team $149/mo) or Enter ch_... Key',
            description: 'Instant 1-field Creem activation at secops-api.tryouraitools.com',
            action: 'upgrade',
          },
          {
            label: '$(note) Copy 60s Manager Expense Note',
            description: 'Company card reimbursement wording + Creem VAT receipt',
            action: 'expense',
          },
        ],
        {
          placeHolder: `MCP Linter: ~${m.totalTokens.toLocaleString('en-US')} tokens/turn | ${risks} risk(s) - Choose action`,
        },
      );
      if (!pick) return;
      if (pick.action === 'preview') {
        const doc = await vscode.workspace.openTextDocument({
          language: 'markdown',
          content: buildFinOpsMarkdownReport(audit, compression),
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      } else if (pick.action === 'export') {
        await vscode.commands.executeCommand('mcpTokenLinter.exportProBundle');
      } else if (pick.action === 'upgrade') {
        await showUpgradePicker();
      } else if (pick.action === 'expense') {
        await vscode.commands.executeCommand('mcpTokenLinter.copyExpenseNote');
      }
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
          'Schema Compression (-30% to -60% tokens), Live Hosted SecOps Audit & SARIF Export require a Pro Key ($49/mo via Creem, no account required).',
          'Get Pro Key ($49/mo)',
          'Enter License Key',
          'Copy Expense Note',
        );
        if (choice === 'Get Pro Key ($49/mo)') await showUpgradePicker();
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
