const LOOKUPS = new Set(['includes', 'indexOf', 'lastIndexOf', 'find', 'findIndex', 'some', 'every', 'filter']);

function isLookup(node) {
  const member = node.parent;
  return member?.type === 'MemberExpression' && member.object === node && LOOKUPS.has(member.property.name);
}

const noArrayLiterals = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow checking a value against an inline array of string literals; name the values as constants.' },
    messages: { literal: 'Move {{value}} into a named constant instead of checking against an inline array.' },
    schema: [],
  },
  create(context) {
    return {
      ArrayExpression(node) {
        if (!isLookup(node)) return;
        for (const element of node.elements) {
          if (element?.type === 'Literal' && typeof element.value === 'string') {
            context.report({ node: element, messageId: 'literal', data: { value: element.raw } });
          }
        }
      },
    };
  },
};

export default {
  meta: { name: 'titl' },
  rules: { 'no-array-literals': noArrayLiterals },
};
