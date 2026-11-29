import ts from 'typescript';
import { transform } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { readFile, writeFile, mkdir, rm, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const packageRoot = fileURLToPath(new URL('.', import.meta.url));
const root = path.resolve(packageRoot, '../..');
const sourceRoot = path.join(root, 'src');
const dist = path.join(packageRoot, 'dist');
const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const program = ts.createProgram([path.join(sourceRoot, 'frontend.ts')], {
  ...options, noEmit: false, incremental: false, declaration: true, emitDeclarationOnly: true,
  noEmitOnError: true, rootDir: sourceRoot, outDir: dist, jsx: ts.JsxEmit.ReactJSX,
});
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.some(d => d.category === ts.DiagnosticCategory.Error)) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => root, getCanonicalFileName: f => f, getNewLine: () => '\n',
  }));
  process.exit(1);
}
const modules = program.getSourceFiles().filter(f => !f.isDeclarationFile && f.fileName.startsWith(sourceRoot + path.sep));
if (modules.some(f => /[\\/]app[\\/]api[\\/]|[\\/]lib[\\/](?:collection|task-extraction|tracking)[\\/]|[\\/]middleware\./.test(f.fileName)))
  throw Error('Server code entered the browser package: ' + modules.filter(f => /[\\/]app[\\/]api[\\/]|[\\/]lib[\\/](?:collection|task-extraction|tracking)[\\/]|[\\/]middleware\./.test(f.fileName)).map(f=>path.relative(root,f.fileName)).join(', '));
await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
const printer = ts.createPrinter();
function portable(code, filename) {
  const parsed = ts.createSourceFile(filename, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const rewrite = value => {
    if (!value.startsWith('@/') && !value.startsWith('.')) return value;
    const target = value.startsWith('@/') ? path.join(dist, value.slice(2)) : path.resolve(path.dirname(filename), value);
    const relative = path.relative(path.dirname(filename), target).split(path.sep).join('/');
    const result = relative.startsWith('.') ? relative : './' + relative;
    return /\.[a-z]+$/i.test(result) ? result : result + '.js';
  };
  const result = ts.transform(parsed, [context => {
    const visit = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = ts.factory.createStringLiteral(rewrite(node.moduleSpecifier.text));
        return ts.isImportDeclaration(node)
          ? ts.factory.updateImportDeclaration(node, node.modifiers, node.importClause, spec, node.attributes)
          : ts.factory.updateExportDeclaration(node, node.modifiers, node.isTypeOnly, node.exportClause, spec, node.attributes);
      }
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
        return ts.factory.updateImportTypeNode(node, ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral(rewrite(node.argument.literal.text))), node.attributes, node.qualifier, node.typeArguments, node.isTypeOf);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]))
        return ts.factory.updateCallExpression(node, node.expression, node.typeArguments, [ts.factory.createStringLiteral(rewrite(node.arguments[0].text))]);
      return ts.visitEachChild(node, visit, context);
    };
    return node => ts.visitNode(node, visit);
  }]);
  try { return printer.printFile(result.transformed[0]); } finally { result.dispose(); }
}
const declarations = [];
program.emit(undefined, (filename, text) => declarations.push([filename, text]));
for (const [filename, text] of declarations) {
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, portable(text, filename));
}
const digest = createHash('sha256');
for (const file of modules.sort((a, b) => a.fileName.localeCompare(b.fileName))) {
  const relative = path.relative(sourceRoot, file.fileName).split(path.sep).join('/');
  const output = path.join(dist, relative.replace(/\.tsx?$/, '.js'));
  digest.update(relative + '\0').update(file.text + '\0');
  const js = await transform(file.text, { loader: file.fileName.endsWith('.tsx') ? 'tsx' : 'ts', jsx: 'automatic', target: 'es2022', format: 'esm' });
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, portable(js.code, output));
}
const cssSource = await readFile(path.join(sourceRoot, 'app/globals.css'), 'utf8');
const css = await postcss([tailwind({ base: root })]).process(cssSource.replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../";'), { from: path.join(sourceRoot, 'app/globals.css') });
await writeFile(path.join(dist, 'embedded.css'), css.css);
await copyFile(path.join(root, 'public/deeplog.svg'), path.join(dist, 'icon.svg'));
digest.update(cssSource).update(await readFile(path.join(root, 'public/deeplog.svg'))).update(await readFile(path.join(packageRoot, 'package.json')));
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const modified = execFileSync('git', ['status', '--porcelain', '--', 'src', 'packages/frontend'], { cwd: root, encoding: 'utf8' }).trim().length > 0;
await writeFile(path.join(dist, 'source.json'), JSON.stringify({ repository: 'deeplog', commit, modified, sourceSha256: digest.digest('hex'), modules: modules.length }, null, 2) + '\n');
console.log(`Built ${modules.length} canonical browser modules.`);
