import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative, dirname } from 'node:path';
import ts from 'typescript';
async function files(dir) {return (await Promise.all((await readdir(dir,{withFileTypes:true})).filter(e=>e.name!=='dist'&&e.name!=='node_modules').map(e=>e.isDirectory()?files(resolve(dir,e.name)):resolve(dir,e.name)))).flat();}
const errors=[];
for(const file of await files(resolve('modules'))) {
 if(!file.endsWith('.ts'))continue;
 const owner=relative(resolve('modules'),file).split('/')[0];
 const ast=ts.createSourceFile(file,await readFile(file,'utf8'),ts.ScriptTarget.Latest,true);
 function visit(node) {
  let spec;
  if((ts.isImportDeclaration(node)||ts.isExportDeclaration(node))&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier))spec=node.moduleSpecifier.text;
  if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||(ts.isIdentifier(node.expression)&&node.expression.text==='require'))) {
    const arg=node.arguments[0];if(!arg||!ts.isStringLiteral(arg))errors.push(`${file}: nonliteral module import`);else spec=arg.text;
  }
  if(spec) {
    if(/^@zoiko\/(control|execution|finance|governance)\//.test(spec)) errors.push(`${file}: private module import ${spec}`);
    if(spec.startsWith('.')) {
      const target=relative(resolve('modules'),resolve(dirname(file),spec)).split('/')[0];
      if(target!==owner)errors.push(`${file}: module escape ${spec}`);
    }
  }
  ts.forEachChild(node,visit);
 }
 visit(ast);
}
if(errors.length)throw new Error(errors.join('\n'));
console.info('Module public import boundaries verified');
