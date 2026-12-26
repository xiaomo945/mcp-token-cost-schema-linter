# MCP Token Cost & Schema Linter (Open VSX, VS Code & GitHub Action)

![MCP Token Cost & Schema Linter](media/banner.png)

- **Install on Open VSX (Cursor / Windsurf / VSCodium)**: [open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter](https://open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter)
- **GitHub Marketplace Action**: [github.com/marketplace/actions/mcp-token-cost-schema-linter](https://github.com/marketplace/actions/mcp-token-cost-schema-linter)
- **Free Companion Web Tool**: [tryouraitools.com/tools/mcp-token-calculator/](https://tryouraitools.com/tools/mcp-token-calculator/?utm_source=github&utm_medium=readme&utm_campaign=mcp_linter)

Stop MCP server tool definitions from silently burning **5,000-25,000 wasted tokens per turn** in Cursor, Claude Desktop, Windsurf, and VS Code. Company card friendly: instant Creem PDF/VAT receipt, free local scan + optional Pro schema compression & SARIF CI export (zero IDE account required).

> **Free Local Scan + Free Browser Calculator & Optional Pro (1-Field IDE Key Activation, No Account Required):**
> - **Free Online MCP Token Cost Calculator**: [tryouraitools.com/tools/mcp-token-calculator/](https://tryouraitools.com/tools/mcp-token-calculator/?utm_source=github&utm_medium=readme&utm_campaign=mcp_token_linter)
> - **Pro Monthly ($49/mo, 15,000 live Hosted SecOps/FinOps checks/mo, cancel anytime)**: [Get Pro via Creem](https://www.creem.io/product/prod_3jJIDneSqoc7ERfdSgDAFw)
> - **Team Monthly ($149/mo, 75,000 live checks/mo for CI/CD teams)**: [Get Team via Creem](https://www.creem.io/product/prod_4TKWHkF3ryFThf6vxej1kP)
> - **1-Step Activation & Company Card Reimbursement**: Paste your Creem checkout ID (`ch_...`) via `MCP Linter: Enter License Key or Creem Checkout ID` (14-day local offline grace cache, or claim online at [Hosted SecOps Gateway /claim](https://mcp-secops-finops-gateway.f76560453.workers.dev/claim)), or run `MCP Linter: Copy Manager Expense Note`.

| Capability | Free (Built-In Local) | Pro ($49/mo) | Team ($149/mo) |
| :--- | :---: | :---: | :---: |
| Exact per-tool MCP token counter & status bar budget (`$(zap) MCP Tokens`) | Unlimited | Unlimited | Unlimited |
| Inline lint: oversized descriptions, missing required docs, bloated enums, duplicate params | Unlimited | Unlimited | Unlimited |
| Security checks: hardcoded secrets, unpinned `npx -y`, root FS mounts, prompt poisoning | Unlimited | Unlimited | Unlimited |
| Automated Schema Compression (cuts 30%-60% token overhead) + `.mcp-token-linter/` export | - | Included | Included |
| SARIF 2.1.0 + FinOps Markdown PR Report + Live Hosted SecOps MCP Audit | - | 15,000/mo | 75,000/mo |

## Companion GitHub Action (Free CI Token Budget Gate)

```yaml
- uses: xiaomo945/mcp-token-cost-schema-linter@v1
  with:
    working-directory: '.'
    max-tokens: '4000'
    sarif-output: '.mcp-token-linter/report.sarif.json'
```

## Supported Files
- `.cursor/mcp.json`, `.vscode/mcp.json`, `mcp.json`, `claude_desktop_config.json`
- `tools.json`, `mcp-tools.json`, `*.tools.json`

## Related Developer Security & Compliance Toolkits
- **VibeCheck RLS & Claude Security Audit**: [tryouraitools.com/tools/vibecheck-rls-claude-audit/](https://tryouraitools.com/tools/vibecheck-rls-claude-audit/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter)
- **Full Developer & Indie Toolkit Catalog**: [tryouraitools.com/kit/](https://tryouraitools.com/kit/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter)
- **Germany 2027 E-Rechnung / XRechnung API Sandbox**: [einvoice-api.tryouraitools.com/de-erechnung-2027/](https://einvoice-api.tryouraitools.com/de-erechnung-2027/?utm_source=openvsx&utm_medium=ext&utm_campaign=mcp_linter)

## Local Build & Test
```bash
npm test
npm run package
```
