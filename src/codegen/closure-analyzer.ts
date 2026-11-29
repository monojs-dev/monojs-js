import { BaseNode, Expression, PropertyDefinition, Statement } from '../parser';
import { CapturedVar } from '../types/captured-var.types';
import { CompileContext } from './context';

function collectParamNames(param: any, out: Map<string, string>, kind: string): void {
  if (!param || typeof param !== 'object') return;

  if (param.type === 'Identifier') {
    out.set(param.name, kind);
  } else if (param.type === 'AssignmentPattern') {
    collectParamNames(param.left, out, kind);
  } else if (param.type === 'RestElement') {
    collectParamNames(param.argument, out, kind);
  } else if (param.type === 'ObjectPattern') {
    for (const prop of param.properties) {
      if (prop.type === 'RestElement') collectParamNames(prop.argument, out, kind);
      else collectParamNames(prop.value, out, kind);
    }
  } else if (param.type === 'ArrayPattern') {
    for (const el of param.elements) {
      if (el) collectParamNames(el, out, kind);
    }
  }
}

function collectDeclaredVarsWithKind(node: any, out: Map<string, string>): void {
  if (!node || typeof node !== 'object') return;

  if (node.type === 'VariableDeclaration') {
    for (const decl of node.declarations) {
      if (decl.id.type === 'Identifier') {
        out.set(decl.id.name, node.kind);
      }
    }
  }

  if (node.type === 'CatchClause') {
    if (node.param) {
      collectParamNames(node.param, out, 'const');
    }
  }

  if (node.type === 'ArrowFunctionExpression' && node.id?.type === 'Identifier') {
    out.set(node.id.name, 'const');
  }

  if (node.type === 'FunctionExpression' && node.id?.type === 'Identifier') {
    out.set(node.id.name, 'const');
  }

  if (node.type === 'FunctionDeclaration') {
    out.set(node.id.name, 'const');
  }

  if (node.type === 'ClassDeclaration') {
    out.set(node.id.name, 'const');
  }

  if (node.type === 'ClassExpression' && node.id?.type === 'Identifier') {
    out.set(node.id.name, 'const');
  }

  if (node.type === 'PropertyDefinition') {
    if (node.computed) {
      out.set(node.key.name, 'const');
    }
  }

  if (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration'
  ) {
    return;
  }

  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item === 'object' && item.type) collectDeclaredVarsWithKind(item, out);
      }
    } else if (child && typeof child === 'object' && child.type) {
      collectDeclaredVarsWithKind(child, out);
    }
  }
}

function collectAllIdentifiers(node: any, out: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'Identifier') out.add(node.name);

  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    if (
      key === 'id' &&
      (node.type === 'ClassDeclaration' ||
        node.type === 'ClassExpression' ||
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression')
    ) {
      continue;
    }

    if (
      key === 'key' &&
      !node.computed &&
      (node.type === 'MemberExpression' ||
        node.type === 'Property' ||
        node.type === 'MethodDefinition' ||
        node.type === 'PropertyDefinition')
    )
      continue;

    const child = node[key];

    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item === 'object' && item.type) collectAllIdentifiers(item, out);
      }
    } else if (child && typeof child === 'object' && child.type) {
      collectAllIdentifiers(child, out);
    }
  }
}

function forEachNestedFunction(node: any, cb: (fn: any) => void): void {
  if (!node || typeof node !== 'object') return;

  const isFn =
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'ClassBody' ||
    node.type === 'ClassDeclaration' ||
    node.type === 'ClassExpression';

  if (isFn) {
    cb(node);
    return;
  }

  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (const item of child) {
        if (item && typeof item === 'object' && item.type) forEachNestedFunction(item, cb);
      }
    } else if (child && typeof child === 'object' && child.type) {
      forEachNestedFunction(child, cb);
    }
  }
}

export function analyzeCapturedLocals(funcNode: any): Map<string, boolean> {
  const localKinds = new Map<string, string>();

  if (funcNode.params) {
    for (const param of funcNode.params) {
      collectParamNames(param, localKinds, 'param');
    }
  }

  let body = funcNode.body;
  if (
    body &&
    (body.type === 'BlockStatement' || body.type === 'Program' || body.type === 'ClassBody')
  ) {
    collectDeclaredVarsWithKind(body, localKinds);
  }

  const captured = new Map<string, boolean>();

  forEachNestedFunction(body, (nested) => {
    const nestedLocals = new Map<string, string>();
    if (nested.params) {
      for (const p of nested.params) collectParamNames(p, nestedLocals, 'param');
    }
    if (nested.body && nested.body.type === 'BlockStatement') {
      collectDeclaredVarsWithKind(nested.body, nestedLocals);
    }

    const nestedUsed = new Set<string>();
    collectAllIdentifiers(nested, nestedUsed);

    for (const v of nestedUsed) {
      if (nestedLocals.has(v)) continue;
      const kind = localKinds.get(v);
      if (kind === undefined) continue;

      captured.set(v, kind !== 'const');
    }
  });

  return captured;
}

/**
 * Module-level bindings (including `fun` / `class` / `let` / `const`) are
 * pre-allocated in `ModuleCellTable` and read through `GetCell`, which is
 * frame-independent. The register the module allocator holds for such a name is
 * only a staging register used to build the value, so a nested function does not
 * need to capture it — declaration order is irrelevant.
 */
function isModuleBinding(context: CompileContext, name: string): boolean {
  return context.mode === 'module' && context.moduleCells?.getEntry(name) !== undefined;
}

function collectFunctionLocals(fnNode: any, out: Set<string>): void {
  if (fnNode.params) {
    for (const param of fnNode.params) {
      const m = new Map<string, string>();
      collectParamNames(param, m, 'param');
      for (const k of m.keys()) out.add(k);
    }
  }
  if (fnNode.body && fnNode.body.type === 'BlockStatement') {
    const m = new Map<string, string>();
    collectDeclaredVarsWithKind(fnNode.body, m);
    for (const k of m.keys()) out.add(k);
  }
  forEachNestedFunction(fnNode.body, (nested) => {
    collectFunctionLocals(nested, out);
  });
}

export class ClosureAnalyzer {
  analyze(funcNode: any, parentContext: CompileContext): CapturedVar[] {
    const localVars = new Set<string>();

    if (funcNode.params) {
      for (const param of funcNode.params) {
        const m = new Map<string, string>();
        collectParamNames(param, m, 'param');
        for (const k of m.keys()) localVars.add(k);
      }
    }

    const body = funcNode.body;
    if (body && body.type === 'BlockStatement') {
      const m = new Map<string, string>();
      collectDeclaredVarsWithKind(body, m);
      for (const k of m.keys()) localVars.add(k);
    }
    const usedVars = new Set<string>();
    collectAllIdentifiers(funcNode, usedVars);

    const capturedVars: CapturedVar[] = [];

    for (const name of usedVars) {
      if (localVars.has(name)) continue;

      const parentCaptured = parentContext.capturedLocals?.get(name);
      if (parentCaptured) {
        capturedVars.push({
          name,
          parentIndex: parentCaptured.idx,
          localIndex: -1,
          mutable: parentCaptured.mutable,
        });
        continue;
      }

      const parentCapture = parentContext.capturedVars.find((cv) => cv.name === name);
      if (parentCapture) {
        capturedVars.push({
          name,
          parentIndex: parentCapture.localIndex,
          localIndex: -1,
          mutable: parentCapture.mutable,
        });
        continue;
      }

      const reg = parentContext.allocator.getLocalReg(name);
      if (reg !== undefined) {
        if (isModuleBinding(parentContext, name)) continue;

        throw new Error(
          `Cannot capture '${name}': the variable lives in a register instead of a cell. ` +
            `If it is declared inside a top-level block, move the declaration to the module top level.`
        );
      }
    }

    return capturedVars;
  }

  analyze2(funcNode: any, parentContext: CompileContext): CapturedVar[] {
    const localVars = new Set<string>();

    if (funcNode.params) {
      for (const param of funcNode.params) {
        const m = new Map<string, string>();
        collectParamNames(param, m, 'param');
        for (const k of m.keys()) localVars.add(k);
      }
    }

    const body = funcNode.body;
    if (body && body.type === 'BlockStatement') {
      const m = new Map<string, string>();
      collectDeclaredVarsWithKind(body, m);
      for (const k of m.keys()) localVars.add(k);
    } else if (body && body.type === 'ClassBody') {
      if (funcNode.id?.name) {
        localVars.add(funcNode.id.name);
      }

      for (const member of body.body) {
        if (member.type === 'MethodDefinition') {
          collectFunctionLocals(member.value, localVars);
        } else if (member.type === 'PropertyDefinition' && member.value) {
          if (
            member.value.type === 'ArrowFunctionExpression' ||
            member.value.type === 'FunctionExpression'
          ) {
            collectFunctionLocals(member.value, localVars);
          }
        } else if (member.type === 'StaticBlock') {
          const fakeBlock = { type: 'BlockStatement', body: member.body };
          const m = new Map<string, string>();
          collectDeclaredVarsWithKind(fakeBlock, m);
          for (const k of m.keys()) localVars.add(k);
        }
      }
    }

    const usedVars = new Set<string>();
    collectAllIdentifiers(funcNode, usedVars);

    const capturedVars: CapturedVar[] = [];

    for (const name of usedVars) {
      if (localVars.has(name)) continue;

      let found = false;
      let ctx: CompileContext | undefined = parentContext;
      for (; ctx && ctx.mode !== 'module'; ctx = ctx?.parent) {
        const parentCaptured = ctx.capturedLocals?.get(name);
        if (parentCaptured) {
          capturedVars.push({
            name,
            parentIndex: parentCaptured.idx,
            localIndex: -1,
            mutable: parentCaptured.mutable,
          });
          found = true;
          break;
        }

        const parentCapture = ctx.capturedVars.find((cv) => cv.name === name);
        if (parentCapture) {
          capturedVars.push({
            name,
            parentIndex: parentCapture.localIndex,
            localIndex: -1,
            mutable: parentCapture.mutable,
          });
          found = true;
          break;
        }
      }

      if (found) continue;

      const reg = parentContext.allocator.getLocalReg(name);
      if (reg !== undefined) {
        if (isModuleBinding(parentContext, name)) continue;

        throw new Error(
          `Cannot capture '${name}': the variable lives in a register instead of a cell. ` +
            `If it is declared inside a top-level block, move the declaration to the module top level.`
        );
      }
    }

    return capturedVars;
  }
}
