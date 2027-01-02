# MCP Token Cost & Schema Linter (Open VSX, VS Code & GitHub Action)

> **$0 unlimited local scan** + **2 free calls/day per IP** live SecOps check | **$9 30d Solo Pass** ([Get $9](https://www.creem.io/product/prod_34dKCEf27Tx4xWTisGufUx)) · **$49 90d Team Pass** (5 devs, 15,000 calls/mo, zero auto-renew, shared across 5 gateways: [Get $49](https://www.creem.io/product/prod_1CENIyBiLdpYRZkObnGTce)) · [Claim / Copy mcp.json](https://secops-api.tryouraitools.com/claim) · [GitHub Action CI](https://github.com/marketplace/actions/mcp-token-cost-schema-linter)

![MCP Token Cost & Schema Linter](media/banner.png)

![MCP Token Cost & Schema Linter 30s Demo](media/demo-30s.gif)

- **Install on VS Code Marketplace**: [marketplace.visualstudio.com/items?itemName=flyinghippo.mcp-token-cost-schema-linter](https://marketplace.visualstudio.com/items?itemName=flyinghippo.mcp-token-cost-schema-linter)
- **Install on Open VSX (Cursor / Windsurf / VSCodium)**: [open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter](https://open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter)
- **Free Companion Web Tool**: [tryouraitools.com/tools/mcp-token-calculator/](https://tryouraitools.com/tools/mcp-token-calculator/?utm_source=github&utm_medium=readme&utm_campaign=mcp_linter)

```bash
code --install-extension flyinghippo.mcp-token-cost-schema-linter
```


| Capability | Free (Built-In Local) | 30-Day Solo Pass ($9 one-time) | 90-Day Team Pass ($49 one-time) |
| :--- | :---: | :---: | :---: |
| Exact per-tool MCP token counter & status bar budget (`$(zap) MCP Tokens`) | Unlimited | Unlimited | Unlimited |
| Inline lint: oversized descriptions, missing required docs, secrets, unpinned `npx -y` | Unlimited | Unlimited | Unlimited |
| Automated Schema Compression (-30% to -60% tokens) + SARIF 2.1.0 & FinOps PR Report | - | Included | Included |
| Live Hosted SecOps MCP Audit (`secops-api.tryouraitools.com`) | 2/day per IP | 1,000 / 30 days | 15,000/mo (90d term, up to 5 devs) |
| Renewal model | None | Zero auto-renew | Zero auto-renew |

**Data boundary**: Use sanitized copies only for live hosted checks; never submit credentials, customer records, or confidential schemas. Local CLI runs never consume hosted calls.

**Known issue note**: Hosted preview status may reflect tool errors under HTTP 200; rely on local CLI exit status and explicit findings for gating.

## Does this schema fit a 55-token budget?

```json
{"tools":[{"name":"lookup_order","description":"Look up an order by its public reference.","inputSchema":{"type":"object","properties":{"reference":{"type":"string","description":"Public order reference."}},"required":["reference"]}}]}
```

Save as `demo/tools.json` and run:
```sh
node src/cli.js --dir demo --max-tokens 55
node src/cli.js --dir demo --max-tokens 56 --sarif demo/report.sarif.json
```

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
- **Toolkit Catalog**: [tryouraitools.com/kit/](https://tryouraitools.com/kit/?utm_source=github&utm_medium=readme&utm_campaign=mcp_linter)

Pairs token budgeting with static **MCP security** schema checks (secrets and prompt-injection patterns in tool descriptions).

## Feedback & Reviews

Found a real issue caught before CI/prod? Please [leave a quick review on VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=flyinghippo.mcp-token-cost-schema-linter&ssr=false#review-details) (or open a GitHub issue) so we can prioritize new checks.
