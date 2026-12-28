const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const base=process.env.MCP_TEST_ROOT || path.resolve(__dirname,'..');
test('IDE bundle distinguishes cancel, local choice, HTTP failures and invalid results',async t=>{
 const commands={},noop=()=>{},C=class {},old=Module._load,orig=global.fetch;
 const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mcp-export-'));
 fs.writeFileSync(path.join(root,'tools.json'),JSON.stringify({tools:[{name:'example',description:'Display a test item',inputSchema:{type:'object',properties:{}}}]}));
 let choice,status,calls=0;
 const warnings=[],requests=[];
 const api={TreeItem:C,EventEmitter:class{fire(){}},Diagnostic:C,DiagnosticSeverity:{},Range:C,ThemeColor:C,Uri:{file:s=>s},StatusBarAlignment:{},CodeActionKind:{},
 commands:{registerCommand:(k,f)=>commands[k]=f},
 languages:{createDiagnosticCollection:()=>({clear:noop,set:noop}),registerCodeActionsProvider:noop},
 window:{createStatusBarItem:()=>({show:noop}),registerTreeDataProvider:noop,onDidChangeActiveTextEditor:noop,showTextDocument:noop,showInformationMessage:noop,showWarningMessage:(m,opts,...items)=>{
 if(!opts){warnings.push(m);return}
 assert.equal(opts.modal,true);assert.ok(items.includes('Export locally'));assert.ok(items.includes('Send for this check'));return choice}},
 workspace:{workspaceFolders:[{uri:{fsPath:root}}],onDidSaveTextDocument:noop,onDidOpenTextDocument:noop,openTextDocument:noop}};
 t.after(()=>{Module._load=old;global.fetch=orig;fs.rmSync(root,{recursive:true,force:true})});
 Module._load=function(n,...args){return n==='vscode'?api:old.call(this,n,...args)};
 global.fetch=async (url,init)=>{calls++;requests.push([!!init.signal,init.redirect]);return new Response('invalid',{status})};
 require(path.join(base,'src/extension.js')).activate({subscriptions:[],globalState:{get:noop},secrets:{get:async()=>'synthetic-test-only'}});
 const run=commands['mcpTokenLinter.exportProBundle'],dir=path.join(root,'.mcp-token-linter');
 await run();assert.equal(fs.existsSync(dir),false);assert.equal(calls,0);
 const check=msg=>{assert.ok(fs.readFileSync(path.join(dir,'FINOPS_REPORT.md'),'utf8').startsWith(msg));assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'report.sarif.json'))).runs[0].properties.hostedCoverage,msg)};
 choice='Export locally';await run();check('Local only. Hosted check skipped.');assert.equal(calls,0);
 choice='Send for this check';
 for(status of [402,429,200]){await run();check('Local only. Hosted check unavailable or invalid.')}
 assert.deepEqual(requests,Array(3).fill([true,'error']));assert.equal(calls,3);assert.equal(warnings.length,3);
});
