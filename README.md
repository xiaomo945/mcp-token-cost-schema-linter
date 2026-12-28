# MCP Token Cost & Schema Linter (Open VSX, VS Code & GitHub Action)

![MCP Token Cost & Schema Linter](media/banner.png)

- **Install on Open VSX (Cursor / Windsurf / VSCodium)**: [open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter](https://open-vsx.org/extension/flyinghippo/mcp-token-cost-schema-linter)
- **GitHub Marketplace Action**: [github.com/marketplace/actions/mcp-token-cost-schema-linter](https://github.com/marketplace/actions/mcp-token-cost-schema-linter)
- **Free Companion Web Tool**: [tryouraitools.com/tools/mcp-token-calculator/](https://tryouraitools.com/tools/mcp-token-calculator/?utm_source=github&utm_medium=readme&utm_campaign=mcp_linter)

## Does this schema fit a 55-token budget?

Try this fictional tool definition in a new folder named `demo`. Save it as `demo/tools.json` in a local checkout of this repository.

```json
{"tools":[{"name":"lookup_order","description":"Look up an order by its public reference.","inputSchema":{"type":"object","properties":{"reference":{"type":"string","description":"Public order reference."}},"required":["reference"]}}]}
```

From the repository root, run these two commands separately with Node.js. The first deliberately exits with status 1.

```sh
node src/cli.js --dir demo --max-tokens 55
node src/cli.js --dir demo --max-tokens 56 --sarif demo/report.sarif.json
```

The example estimates **56 tokens**. It exceeds 55 and fits 56. This is a rough estimate based on UTF-8 bytes divided by four, rounded up. Your provider's tokenizer, model, caching and selected tools determine actual usage. A critical finding also causes exit status 1.

## Which option do I need?

| Job | What to use |
| --- | --- |
| Check a token budget or run a CI gate | Free local CLI or GitHub Action. The CLI writes Markdown to stdout and can export SARIF without a key. |
| See inline diagnostics | Free editor scan. Review flagged descriptions, configuration and tool parameters. |
| Export a compressed schema and a report bundle in the editor | Optional paid IDE export. Review changes before using them. Savings vary with the schema. |
| Run hosted checks across a team | Compare monthly hosted call limits below. Local CLI runs do not consume hosted calls. |

**1.0.7 release candidate.** Hosted checks ask before sending. With an active bundle key, select Export locally to skip the hosted request, or dismiss the dialog to cancel export. A failed hosted call produces local results marked as such in both reports. A local fallback after a failed request does not undo transmission. The hosted check covers server configurations and at most the first 40 tool schemas. Sanitize all inputs before sending.

**Data boundary for v1.0.6.** The IDE live check and paid bundle export can send server configuration and tool schemas to `secops-api.tryouraitools.com`. Use sanitized copies only. Never submit credentials, customer records or confidential schemas. For local-only work use the CLI and review reports before sharing.

**Known issue in the v1.0.6 live preview**. The preview requests an unrecognized tool name and can display completion on an HTTP 200 tool error. Do not rely on that status as evidence of a hosted check. Local CLI results are independent of this preview.

### Optional services

- [Free browser calculator](https://tryouraitools.com/tools/mcp-token-calculator/?utm_source=github&utm_medium=readme&utm_campaign=mcp_token_linter)
- [Pro monthly](https://www.creem.io/product/prod_3jJIDneSqoc7ERfdSgDAFw) costs $49 for 15,000 hosted tool calls per month.
- [Team monthly](https://www.creem.io/product/prod_4TKWHkF3ryFThf6vxej1kP) costs $149 for 75,000 hosted tool calls per month.
- Existing customers can use the [key claim page](https://secops-api.tryouraitools.com/claim). Keep checkout IDs and keys private.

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
