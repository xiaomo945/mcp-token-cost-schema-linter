# MCP Token Cost & Schema Linter (Open VSX, VS Code & GitHub Action)

Stop MCP server tool definitions from silently burning **5,000-25,000 wasted tokens per turn** in Cursor, Claude Desktop, Windsurf, and VS Code. Free local scan + optional Pro schema compression & SARIF CI export (zero IDE account required).

> **Free Local Scan + Optional Pro (1-Field IDE Key Activation, No Account Required):**
> - **Pro Monthly ($49/mo, 15,000 live Hosted SecOps/FinOps checks/mo, cancel anytime)**: [Get Pro via Creem](https://www.creem.io/product/prod_3jJIDneSqoc7ERfdSgDAFw)
> - **Team Monthly ($149/mo, 75,000 live checks/mo for CI/CD teams)**: [Get Team via Creem](https://www.creem.io/product/prod_4TKWHkF3ryFThf6vxej1kP)
> - **1-Step Activation**: Paste your Creem checkout ID (`ch_...`) directly into Command Palette -> `MCP Linter: Enter License Key or Creem Checkout ID` (14-day local offline grace cache, or claim online at [Hosted SecOps Gateway /claim](https://mcp-secops-finops-gateway.f76560453.workers.dev/claim)).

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

## Local Build & Test
```bash
npm test
npm run package
```
