import { parse, transform } from '@astrojs/compiler';
import ts from 'typescript';

const domAttributes = {
  class: 'className', for: 'htmlFor', tabindex: 'tabIndex', colspan: 'colSpan',
  rowspan: 'rowSpan', readonly: 'readOnly', maxlength: 'maxLength', minlength: 'minLength',
  autocomplete: 'autoComplete', srcset: 'srcSet', 'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap', 'stroke-linejoin': 'strokeLinejoin',
  'fill-rule': 'fillRule', 'clip-rule': 'clipRule',
};

function diagnostic(file, line, message) {
  return new Error(`${file}:${line}: ${message}`);
}

function portableSource(unit, file, lineOffset) {
  const rewriter = (context) => {
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) &&
          node.expression.text === 'Astro' && node.name.text === 'props') {
        return context.factory.createIdentifier('__caraerProps');
      }
      if (ts.isIdentifier(node) && node.text === 'Astro') {
        const line = unit.getLineAndCharacterOfPosition(node.getStart(unit)).line;
        const expression = ts.isPropertyAccessExpression(node.parent) ? node.parent.getText(unit) : 'Astro';
        throw diagnostic(file, line + lineOffset, `${expression} is website-only. Pass this value through module props.`);
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (node) => ts.visitNode(node, visit);
  };
  return ts.transform(unit, [rewriter]);
}

function frontmatter(value, file, firstLine) {
  const unit = ts.createSourceFile(file + '.ts', value, ts.ScriptTarget.Latest, true);
  const transformed = portableSource(unit, file, firstLine);
  try {
    const printer = ts.createPrinter({ removeComments: true });
    const imports = [];
    const body = [];
    for (const statement of transformed.transformed[0].statements) {
      if (ts.isImportDeclaration(statement)) {
        imports.push(printer.printNode(ts.EmitHint.Unspecified, statement, unit));
      } else if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1 ||
            statement.declarationList.declarations[0].name.getText(unit) !== 'manifest') {
          throw diagnostic(file, firstLine + unit.getLineAndCharacterOfPosition(statement.getStart(unit)).line,
            'Move exported helpers into an imported TypeScript file.');
        }
      } else {
        body.push(printer.printNode(ts.EmitHint.Unspecified, statement, unit));
      }
    }
    const localNames = new Set(unit.statements.filter(ts.isVariableStatement).flatMap((statement) =>
      statement.declarationList.declarations.filter((declaration) => ts.isIdentifier(declaration.name))
        .map((declaration) => declaration.name.text)
    ));
    return { imports, body, localNames };
  } finally {
    transformed.dispose();
  }
}

export async function compileAstro(source, file, owner, decode) {
  const { ast, diagnostics } = await parse(source, { position: true });
  const fatal = diagnostics.find((item) => item.severity === 1);
  if (fatal) throw diagnostic(file, fatal.location?.line ?? 1, fatal.text);

  const hasStyles = ast.children.some((node) => node.name === 'style');
  const styled = hasStyles
    ? await transform(source, { filename: file, scopedStyleStrategy: 'attribute' })
    : null;
  const scope = styled ? `data-astro-cid-${styled.scope}` : null;

  function fail(node, message) {
    throw diagnostic(file, node.position?.start?.line ?? 1, message);
  }

  function expression(parts, node) {
    const value = parts.map((child) =>
      child.type === 'text' ? child.value : render(child)
    ).join('');
    const unit = ts.createSourceFile(file + '.tsx', `(${value})`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const transformed = portableSource(unit, file, node.position?.start?.line ?? 1);
    try {
      return ts.createPrinter().printNode(ts.EmitHint.Expression, transformed.transformed[0].statements[0].expression, unit);
    } finally {
      transformed.dispose();
    }
  }

  function attribute(attr, element) {
    if (attr.name.startsWith('client:') && element.type === 'component') {
      if (attr.name === 'client:load' && attr.kind === 'empty') return '';
      return fail(attr, `Unsupported island directive ${attr.name}. Use client:load for a portable React island.`);
    }
    if (attr.name.includes(':') && attr.name !== 'class:list' && !attr.name.startsWith('aria:')) {
      return fail(attr, `Unsupported Astro directive ${attr.name}.`);
    }
    if (attr.kind === 'spread') return ` {...${expression([{type: 'text', value: attr.name}], attr)}}`;
    const name = element.type === 'component' && !setup.localNames.has(element.name) && attr.name !== 'class:list'
      ? attr.name : domAttributes[attr.name] ?? attr.name;
    if (attr.kind === 'empty') return ` ${name}`;
    const value = attr.kind === 'expression'
      ? expression([{type: 'text', value: attr.value}], attr)
      : attr.kind === 'quoted'
        ? JSON.stringify(decode(attr.value))
        : fail(attr, `Unsupported attribute syntax for ${attr.name}.`);
    if (name === 'class:list') return ` className={__caraerClasses(${value})}`;
    return ` ${name}={${value}}`;
  }

  function render(node) {
    if (node.type === 'text') return `{${JSON.stringify(decode(node.value))}}`;
    if (node.type === 'comment' || node.type === 'frontmatter') return '';
    if (node.type === 'expression') return `{${expression(node.children, node)}}`;
    if (node.type === 'fragment' || node.type === 'root') {
      return `<>${node.children.map(render).join('')}</>`;
    }
    if (!['element', 'component', 'custom-element'].includes(node.type)) {
      return fail(node, `Unsupported Astro node ${node.type}.`);
    }
    if (node.name === 'script') return fail(node, 'Inline <script> cannot run as a React module. Use a portable React island.');
    if (node.name === 'style') {
      if (node.attributes.length) return fail(node, 'Style directives are unsupported in React modules.');
      return '';
    }
    if (node.name === 'slot') {
      if (node.attributes.length) return fail(node, 'Named and scoped slots are unsupported in React modules.');
      return `{__caraerProps.children ?? <>${node.children.map(render).join('')}</>}`;
    }
    const attrs = node.attributes.map((attr) => attribute(attr, node)).join('');
    const marker = scope && (node.type !== 'component' || setup.localNames.has(node.name)) ? ` ${scope}=""` : '';
    if (node.children.length === 0) return `<${node.name}${attrs}${marker} />`;
    return `<${node.name}${attrs}${marker}>${node.children.map(render).join('')}</${node.name}>`;
  }

  const front = ast.children.find((node) => node.type === 'frontmatter');
  const setup = front ? frontmatter(front.value, file, front.position.start.line) : { imports: [], body: [], localNames: new Set() };
  const markup = render(ast);
  const css = (styled?.css ?? []).join('\n');
  if (/@import\b/i.test(css)) throw diagnostic(file, 1, 'Import CSS as a module stylesheet instead of using @import.');
  return {
    code: [
      ...setup.imports,
      'function __caraerClasses(value) {',
      '  if (Array.isArray(value)) return value.map(__caraerClasses).filter(Boolean).join(" ");',
      '  if (value && typeof value === "object") return Object.keys(value).filter(key => value[key]).join(" ");',
      '  return typeof value === "string" ? value : "";',
      '}',
      'export default function AstroReactComponent(__caraerProps) {',
      ...setup.body,
      `return (${markup});`,
      '}',
    ].join('\n'),
    css: css ? `@scope ([data-caraer-module="${owner}"]) {\n${css}\n}` : '',
  };
}
