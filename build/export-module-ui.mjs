// Run from the runtime checkout with the portal checkout as argument.
// Distribute a pinned subset. Installed apps do not require a private UI checkout.
import { build, transform } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
const portal=createRequire(resolve(process.argv[2],'package.json'));
const postcss=createRequire(portal.resolve('vite'))('postcss');
const entry=portal.resolve('@caraer/ui');
const root=dirname(entry);
const read=path=>readFile(join(root,path),'utf8');
const source=ts.createSourceFile(entry,await readFile(entry,'utf8'),ts.ScriptTarget.Latest);
const button=source.statements.find(s=>ts.isExportDeclaration(s)&&s.exportClause?.elements?.some(e=>e.name.text==='Button'));
if(!button?.moduleSpecifier)throw Error('Missing public Button export');
const base=postcss.parse(await read('styles.css'));
const license=await read('assets/fonts/OFL.txt');
base.walkAtRules('import',r=>r.remove());
for (const rule of [...base.nodes]){
  if(rule.name!=='font-face')continue;
  const src=rule.nodes.find(d=>d.prop==='src');
  const file=src?.value.match(/TitilliumWeb-(?:Regular|SemiBold)\.ttf/);
  if(!file){rule.remove();continue}
  const bytes=await readFile(join(root,'assets/fonts',file[0]));
  src.value='url(data:font/ttf;base64,'+bytes.toString('base64')+') format("truetype")';
}
const rules=postcss.parse(await read('ui.module.css'));
rules.walkRules(rule=>{
  if(!/\.(button|spinner)\b/.test(rule.selector)&&!rule.parent.name?.endsWith('keyframes'))rule.remove();
});
rules.walkAtRules(rule=>{if(!rule.nodes?.length)rule.remove()});
const css=await transform([await read('tokens.css'),base.toString(),rules.toString().replace(/:global\((:root[^\n]+)\) \.button/g,'$1 .button'),
 'body{min-width:0}html{background:transparent}'].join('\n'),{loader:'css',minify:true});
if(!css.code.includes('.button[')||!css.code.includes('font/ttf')||css.code.includes('url("./'))throw Error('Incomplete isolated UI');
const bundle=await build({stdin:{contents:
 'import "./focus-input";\n'+button.getText(source)+'\n'+
 'if(typeof document!=="undefined"){const style=document.createElement("style");style.textContent='+JSON.stringify(css.code)+';document.head.append(style)}',
 resolveDir:root},jsx:'automatic',platform:'browser',format:'esm',external:['react','react/jsx-runtime'],
 bundle:true,write:false,loader:{'.svg':'dataurl'},plugins:[{name:'isolated-button',setup(builder){
  builder.onLoad({filter:/ui\.module\.css$/},()=>({contents:'export default {button:"button",spinner:"spinner"}'}));
 }}]});
await writeFile(new URL('./module-sdk/ui.generated.mjs',import.meta.url),
 '// Generated from @caraer/ui by build/export-module-ui.mjs.\n'+
 bundle.outputFiles[0].text.replace(/^\/\/ .*$/gm,'')+
 '\n/*! '+license+' */\n');
