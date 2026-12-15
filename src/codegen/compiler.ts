import { Opcode } from './opcodes';
import { InstructionEmitter } from './emitter';
import { CompileContext } from './context';

import type { FunctionTemplate } from '../types/function-template.types';
import type { CapturedVar } from '../types/captured-var.types';
import type {
  Program,
  Statement,
  Expression,
  Identifier,
  Literal,
  ArrowFunctionExpression,
  ClassDeclaration,
  ClassExpression,
  VariableDeclaration,
  BinaryExpression,
  LogicalExpression,
  UnaryExpression,
  CallExpression,
  MemberExpression,
  AssignmentExpression,
  UpdateExpression,
  ConditionalExpression,
  ArrayExpression,
  ObjectExpression,
  TemplateLiteral,
  BlockStatement,
  ExpressionStatement,
  ReturnStatement,
  IfStatement,
  WhileStatement,
  DoWhileStatement,
  ForStatement,
  ForOfStatement,
  ThrowStatement,
  SwitchStatement,
  MethodDefinition,
  SequenceExpression,
  AwaitExpression,
  ImportExpression,
  NewExpression,
  Pattern,
  ObjectPattern,
  ArrayPattern,
  SimpleCallExpression,
  FunctionExpression,
  ConstructorDefinition,
  TryStatement,
  FunctionDeclaration,
  Property,
  AssignmentPattern,
  BreakStatement,
  ContinueStatement,
  PropertyDefinition,
  StaticBlock,
} from '../parser/ast';
import { analyzeCapturedLocals, ClosureAnalyzer } from './closure-analyzer';
import {
  ClassTemplate,
  ClassContext,
  FieldInfo,
  AccessorTemplate,
  AccessorInfo,
  FL_STATIC,
} from '../types';

type MemberAccessKind = 'get' | 'set' | 'has' | 'del';

interface LoopLabel {
  label: string;
  exitDepth: number;
}

interface ExitPoint {
  kind: 'finally' | 'forof';
  depth: number;
  finallyLabel?: string;
  iteratorReg?: number;
}

export class Compiler {
  private breakLabels: LoopLabel[] = [];
  private continueLabels: LoopLabel[] = [];

  private lastExportMap: Map<string, string> = new Map();

  private buf = new ArrayBuffer(8);
  private u32 = new Uint32Array(this.buf);
  private f64 = new Float64Array(this.buf);

  constructor(private readonly constants: any[]) {}

  private addConstant(value: any): number {
    const index = this.constants.indexOf(value);
    if (index !== -1) return index;
    this.constants.push(value);
    return this.constants.length - 1;
  }

  private reset() {
    this.breakLabels = [];
    this.continueLabels = [];
  }

  getLastExportMap(): Map<string, string> {
    return this.lastExportMap;
  }

  getConstants() {
    return [...this.constants];
  }

  compileModuleBody(program: Program, context: CompileContext, emitter: InstructionEmitter): void {
    this.reset();

    const moduleCells = context.moduleCells!;

    const allTopLevel = new Map<string, string>();
    context.inTopLevel = true;
    for (const stmt of program.body) {
      if (stmt.type === 'VariableDeclaration') {
        for (const d of stmt.declarations) {
          if (d.id.type === 'Identifier') {
            allTopLevel.set(d.id.name, stmt.kind);
          } else {
            this.reservePatternCells(d.id, allTopLevel, 'let');
          }
        }
      } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
        allTopLevel.set(stmt.id.name, 'const');
      } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
        allTopLevel.set(stmt.id.name, 'const');
      }
    }

    for (const stmt of program.exports) {
      if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) {
        const decl = stmt.declaration;
        if (decl.type === 'VariableDeclaration') {
          for (const d of decl.declarations) {
            if (d.id.type === 'Identifier') {
              allTopLevel.set(d.id.name, decl.kind);
            }
          }
        } else if (decl.type === 'ClassDeclaration' && decl.id) {
          allTopLevel.set(decl.id.name, 'const');
        } else if (decl.type === 'ArrowFunctionExpression' && decl.id) {
          allTopLevel.set(decl.id.name, 'const');
        } else if (decl.type === 'FunctionDeclaration' && decl.id) {
          allTopLevel.set(decl.id.name, 'const');
        }
      } else if (stmt.type === 'ExportDefaultDeclaration') {
        allTopLevel.set('default', 'const');
      }
    }

    for (const [name, kind] of allTopLevel) {
      const mutable = kind !== 'const';
      moduleCells.allocLocal(name, mutable);
    }

    const exportMap = new Map<string, string>(); // exportName → localName

    for (const stmt of program.exports) {
      if (stmt.type === 'ExportNamedDeclaration') {
        if (stmt.declaration) {
          const decl = stmt.declaration;
          if (decl.type === 'VariableDeclaration') {
            for (const d of decl.declarations) {
              if (d.id.type === 'Identifier') {
                exportMap.set(d.id.name, d.id.name);
              }
            }
          } else if (decl.type === 'ClassDeclaration' && decl.id) {
            exportMap.set(decl.id.name, decl.id.name);
          } else if (decl.type === 'ArrowFunctionExpression' && decl.id) {
            exportMap.set(decl.id.name, decl.id.name);
          } else if (decl.type === 'FunctionDeclaration' && decl.id) {
            exportMap.set(decl.id.name, decl.id.name);
          }
        }
        for (const spec of stmt.specifiers) {
          const exportName =
            spec.exported.type === 'Identifier' ? spec.exported.name : String(spec.exported.value);
          const localName = (spec.local as Identifier).name;
          exportMap.set(exportName, localName);
        }
      } else if (stmt.type === 'ExportDefaultDeclaration') {
        exportMap.set('default', 'default');
      }
    }

    this.lastExportMap = exportMap;

    for (const stmt of program.exports) {
      if (stmt.type === 'ExportNamedDeclaration') {
        if (stmt.declaration) {
          this.compileStatement(stmt.declaration, context, emitter);
        }
      } else if (stmt.type === 'ExportDefaultDeclaration') {
        const decl = stmt.declaration;
        const defaultCellIdx = moduleCells.getIndex('default')!;

        if (decl.type === 'ClassDeclaration') {
          this.compileClassDeclaration(decl as ClassDeclaration, context, emitter, true);
        } else if (decl.type === 'ArrowFunctionExpression') {
          const valueReg = this.compileArrowFunctionExpression(decl, context, emitter, 'default');
          emitter.emit(Opcode.InitCell, defaultCellIdx, valueReg, 0);
          context.allocator.freeTemp(valueReg);
        } else {
          const valueReg = this.compileExpression(decl, context, emitter);
          emitter.emit(Opcode.InitCell, defaultCellIdx, valueReg, 0);
          context.allocator.freeTemp(valueReg);
        }
      }
    }

    this.compileStatements(program.body, context, emitter);
    context.inTopLevel = false;
  }

  compileScript(program: Program, context: CompileContext, emitter: InstructionEmitter): void {
    this.reset();

    const moduleCells = context.moduleCells!;

    const allTopLevel = new Map<string, string>();
    for (const stmt of program.body) {
      if (stmt.type === 'VariableDeclaration') {
        for (const d of stmt.declarations) {
          if (d.id.type === 'Identifier') {
            allTopLevel.set(d.id.name, stmt.kind);
          } else {
            this.reservePatternCells(d.id, allTopLevel, 'let');
          }
        }
      } else if (stmt.type === 'FunctionDeclaration' && stmt.id) {
        allTopLevel.set(stmt.id.name, 'const');
      } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
        allTopLevel.set(stmt.id.name, 'const');
      }
    }

    for (const [name, kind] of allTopLevel) {
      const mutable = kind !== 'const';
      moduleCells.allocLocal(name, mutable);
    }

    context.inTopLevel = true;
    for (let i = 0, N = program.body.length - 1; i < N; i++) {
      this.compileStatement(program.body[i], context, emitter);
    }

    context.inTopLevel = false;
    const lastStmt = program.body[program.body.length - 1];

    if (lastStmt && lastStmt.type === 'ExpressionStatement') {
      const reg = this.compileExpression(lastStmt.expression, context, emitter);
      emitter.emit(Opcode.Return, reg, 0, 0);
    } else {
      if (lastStmt) {
        this.compileStatement(lastStmt, context, emitter);
      }
      emitter.emit(Opcode.ReturnVoid);
    }
  }

  private compileStatements(
    statements: Statement[],
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    for (const stmt of statements) {
      this.compileStatement(stmt, context, emitter);
    }
  }

  private compileStatement(
    stmt: Statement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    switch (stmt.type) {
      case 'VariableDeclaration':
        this.compileVariableDeclaration(stmt, context, emitter);
        break;
      case 'ExpressionStatement':
        this.compileExpressionStatement(stmt, context, emitter);
        break;
      case 'BlockStatement':
        this.compileBlockStatement(stmt, context, emitter);
        break;
      case 'ReturnStatement':
        this.compileReturnStatement(stmt, context, emitter);
        break;
      case 'IfStatement':
        this.compileIfStatement(stmt, context, emitter);
        break;
      case 'WhileStatement':
        this.compileWhileStatement(stmt, context, emitter);
        break;
      case 'DoWhileStatement':
        this.compileDoWhileStatement(stmt, context, emitter);
        break;
      case 'ForStatement':
        this.compileForStatement(stmt, context, emitter);
        break;
      case 'ForOfStatement':
        this.compileForOfStatement(stmt, context, emitter);
        break;
      case 'BreakStatement':
        this.compileBreakStatement(stmt, context, emitter);
        break;
      case 'ContinueStatement':
        this.compileContinueStatement(stmt, context, emitter);
        break;
      case 'ThrowStatement':
        this.compileThrowStatement(stmt, context, emitter);
        break;
      case 'TryStatement':
        this.compileTryStatement(stmt, context, emitter);
        break;
      case 'SwitchStatement':
        this.compileSwitchStatement(stmt, context, emitter);
        break;
      case 'ClassDeclaration':
        this.compileClassDeclaration(stmt, context, emitter);
        break;
      case 'FunctionDeclaration':
        this.compileFunctionDeclaration(stmt, context, emitter);
        break;
      case 'EmptyStatement':
        break;
      default:
        throw new Error(`Unknown statement type: ${(stmt as any).type}`);
    }
  }

  private compileVariableDeclaration(
    decl: VariableDeclaration,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (!context.inTopLevel) {
      for (const declarator of decl.declarations) {
        if (declarator.id.type === 'Identifier') {
          const name = declarator.id.name;
          if (context.capturedLocals.get(name) !== undefined) continue;
          context.allocator.allocLocal(name, decl.kind);
        } else {
          this.reservePatternRegisters(declarator.id, context, decl.kind);
        }
      }
    }

    for (const declarator of decl.declarations) {
      if (declarator.id.type !== 'Identifier') {
        if (declarator.init) {
          this.compileDestructuring(declarator.id, declarator.init, context, emitter);
        }
        continue;
      }

      const name = declarator.id.name;
      emitter.addSourceMapEntry(
        'declaration',
        name,
        decl.loc?.start?.line || 0,
        decl.loc?.start?.column || 0
      );

      let valueReg: number;
      if (declarator.init) {
        if (declarator.init.type === 'ArrowFunctionExpression') {
          valueReg = this.compileArrowFunctionExpression(declarator.init, context, emitter, name);
        } else if (declarator.init.type === 'ClassExpression') {
          valueReg = this.compileClassExpression(declarator.init, context, emitter, name);
        } else {
          valueReg = this.compileExpression(declarator.init, context, emitter);
        }
      } else {
        valueReg = context.allocator.allocTemp();
        emitter.emit(Opcode.LoadUndef, valueReg, 0, 0);
      }

      const capturedInfo = context.capturedLocals.get(name);
      if (capturedInfo !== undefined) {
        emitter.emit(Opcode.InitUpval, capturedInfo.idx, valueReg, 0);
      } else if (context.inTopLevel) {
        const cellIdx = context.moduleCells!.getIndex(name);
        if (cellIdx === undefined) throw new Error(`Internal: no cell for '${name}'`);
        emitter.emit(Opcode.InitCell, cellIdx, valueReg, 0);
      } else {
        const localReg = context.allocator.getLocalReg(name)!;
        if (valueReg !== localReg) {
          emitter.emit(Opcode.Mov, localReg, valueReg, 0);
        }
      }

      context.allocator.freeTemp(valueReg);
    }
  }

  private compileFunctionDeclaration(
    decl: FunctionDeclaration,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const childContext = new CompileContext('function', decl.params.length, context);
    childContext.isAsync = decl.async;

    const analyzer = new ClosureAnalyzer();
    const capturedLocalsSet = analyzeCapturedLocals(decl);
    childContext.capturedLocalsCount = capturedLocalsSet.size;
    let idx = 0;
    for (const [capturedName, mutable] of capturedLocalsSet) {
      childContext.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    const upvalues = analyzer.analyze(decl, context);
    for (let i = 0; i < upvalues.length; i++) {
      upvalues[i].localIndex = childContext.capturedLocalsCount + i;
    }
    childContext.capturedVars = upvalues;
    childContext.upvalueCount = childContext.capturedLocalsCount + upvalues.length;

    const targetReg = context.allocator.allocLocal(decl.id.name, 'const');

    const childEmitter = new InstructionEmitter();

    childEmitter.addSourceMapEntry(
      'declaration',
      decl.id.name,
      decl.loc!.start.line,
      decl.loc!.start.column
    );

    const restIndex = decl.params.findIndex((p) => p.type === 'RestElement');
    const hasRest = restIndex > -1;
    this.registerParams(decl.params, childContext, childEmitter);

    this.compileStatements(decl.body.body, childContext, childEmitter);
    childEmitter.emit(Opcode.ReturnVoid);

    const code = childEmitter.finalize();

    const functionTemplate: FunctionTemplate = {
      name: decl.id.name,
      flags: 0,
      keyReg: -1,
      maxRegs: childContext.allocator.getMaxRegs(),
      numParams: decl.params.length,
      hasRest,
      restIndex,
      source: context.source,
      sourceMap: childEmitter.getSourceMap(),
      capturedVars: childContext.capturedVars,
      capturedLocalsCount: childContext.capturedLocalsCount,
      upvalueCount: childContext.upvalueCount,
      code,
      classes: childContext.classes,
      functions: childContext.functions,
    };

    const funcIndex = context.addFunction(functionTemplate);
    emitter.emit(Opcode.CreateClosure, targetReg, funcIndex, 0);

    const capturedLocals = context.capturedLocals.get(decl.id.name);
    if (capturedLocals !== undefined) {
      emitter.emit(Opcode.InitUpval, capturedLocals.idx, targetReg, 0);
    } else if (context.mode === 'module' && context.moduleCells) {
      const idx = context.moduleCells.getIndex(decl.id.name);
      if (idx !== undefined) {
        emitter.emit(Opcode.InitCell, idx, targetReg);
      }
    }
    context.allocator.freeTemp(targetReg);
  }

  private compileExpressionStatement(
    stmt: ExpressionStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    this.compileExpression(stmt.expression, context, emitter);
  }

  private compileBlockStatement(
    stmt: BlockStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const inTopLevel = context.inTopLevel;
    context.inTopLevel = false;
    context.allocator.enterScope();
    this.compileStatements(stmt.body, context, emitter);
    context.allocator.exitScope();
    context.inTopLevel = inTopLevel;
  }

  private compileReturnStatement(
    stmt: ReturnStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (context.inFinally) {
      throw new SyntaxError(
        `'return' is not allowed inside 'finally' at (${stmt.loc?.start.line}:${stmt.loc?.start.column})`
      );
    }
    emitter.addSourceMapEntry(
      'return',
      undefined,
      stmt.loc?.start?.line || 0,
      stmt.loc?.start?.column || 0
    );

    let returnReg: number;
    if (stmt.argument) {
      returnReg = this.compileExpression(stmt.argument, context, emitter);
    } else {
      returnReg = context.allocator.allocTemp();
      emitter.emit(Opcode.LoadUndef, returnReg);
    }

    const exits: ExitPoint[] = [
      ...context.activeFinally.map((f) => ({
        kind: 'finally' as const,
        depth: f.depth,
        finallyLabel: f.finallyLabel,
      })),
      ...context.activeForOf.map((f) => ({
        kind: 'forof' as const,
        depth: f.depth,
        iteratorReg: f.iteratorReg,
      })),
    ].sort((a, b) => b.depth - a.depth);

    this.emitReturnChain(exits, 0, returnReg, context, emitter);
  }

  private emitReturnChain(
    exits: ExitPoint[],
    index: number,
    returnReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (index >= exits.length) {
      emitter.emit(Opcode.Return, returnReg, 0, 0);
      return;
    }

    const exit = exits[index];

    if (exit.kind === 'forof') {
      this.emitIteratorClose(exit.iteratorReg!, context, emitter);
      this.emitReturnChain(exits, index + 1, returnReg, context, emitter);
      return;
    }

    // finally
    const postLabel = emitter.nextLabel('ret_post');

    const setIp = emitter.emit(Opcode.SetCompletion, returnReg, 0, 0);
    emitter.patchAbsolute(setIp, postLabel, 3);

    const rtIp = emitter.emit(Opcode.ReturnThrough, returnReg, 0, 0);
    emitter.patchJumpOperand(rtIp, exit.finallyLabel!, 2);

    emitter.createLabel(postLabel);
    this.emitReturnChain(exits, index + 1, returnReg, context, emitter);
  }

  private compileIfStatement(
    stmt: IfStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    context.allocator.enterScope();
    const testReg = this.compileExpression(stmt.test, context, emitter);

    const elseLabel = emitter.nextLabel('else');

    emitter.emitJump(Opcode.JumpIfFalse, elseLabel, testReg);
    context.allocator.freeTemp(testReg);

    this.compileStatement(stmt.consequent, context, emitter);

    if (stmt.alternate) {
      const endLabel = emitter.nextLabel('end');
      emitter.emitJump(Opcode.Jump, endLabel);

      emitter.createLabel(elseLabel);
      this.compileStatement(stmt.alternate, context, emitter);

      emitter.createLabel(endLabel);
    } else {
      emitter.createLabel(elseLabel);
    }
    context.allocator.exitScope();
  }

  private compileSwitchStatement(
    stmt: SwitchStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const endLabel = emitter.nextLabel('switch_end');

    const discReg = this.compileExpression(stmt.discriminant, context, emitter);
    this.breakLabels.push({ label: endLabel, exitDepth: context.exitDepth });

    const caseLabels: string[] = [];
    const caseTests: number[] = [];

    for (let i = 0; i < stmt.cases.length; i++) {
      const caseLabel = emitter.nextLabel('case_' + i);
      caseLabels.push(caseLabel);

      if (stmt.cases[i].test) {
        const testReg = this.compileExpression(stmt.cases[i].test!, context, emitter);
        caseTests.push(testReg);
      } else {
        caseTests.push(-1);
      }
    }

    for (let i = 0; i < stmt.cases.length; i++) {
      if (caseTests[i] === -1) {
        emitter.emitJump(Opcode.Jump, caseLabels[i]);
      } else {
        const eqReg = context.allocator.allocTemp();
        emitter.emit(Opcode.Eqs, eqReg, discReg, caseTests[i]);
        emitter.emitJump(Opcode.JumpIfTrue, caseLabels[i], eqReg);
        context.allocator.freeTemp(eqReg);
      }
    }

    emitter.emitJump(Opcode.Jump, endLabel);

    for (let i = 0; i < stmt.cases.length; i++) {
      emitter.createLabel(caseLabels[i]);
      this.compileStatements(stmt.cases[i].consequent, context, emitter);
    }

    emitter.createLabel(endLabel);

    context.allocator.freeTemp(discReg);
    for (const testReg of caseTests) {
      if (testReg !== -1) {
        context.allocator.freeTemp(testReg);
      }
    }
    this.breakLabels.pop();
  }

  private compileWhileStatement(
    stmt: WhileStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    context.allocator.enterScope();
    const startLabel = emitter.nextLabel('while_start');
    const endLabel = emitter.nextLabel('while_end');

    this.breakLabels.push({ label: endLabel, exitDepth: context.exitDepth });
    this.continueLabels.push({ label: startLabel, exitDepth: context.exitDepth });

    emitter.createLabel(startLabel);
    emitter.emit(Opcode.Loop);

    const testReg = this.compileExpression(stmt.test, context, emitter);
    emitter.emitJump(Opcode.JumpIfFalse, endLabel, testReg);
    context.allocator.freeTemp(testReg);

    this.compileStatement(stmt.body, context, emitter);

    emitter.emitJump(Opcode.Jump, startLabel);

    emitter.createLabel(endLabel);

    this.breakLabels.pop();
    this.continueLabels.pop();
    context.allocator.exitScope();
  }

  private compileDoWhileStatement(
    stmt: DoWhileStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    context.allocator.enterScope();
    const startLabel = emitter.nextLabel('do_start');
    const endLabel = emitter.nextLabel('do_end');

    this.breakLabels.push({ label: endLabel, exitDepth: context.exitDepth });
    this.continueLabels.push({ label: startLabel, exitDepth: context.exitDepth });

    emitter.createLabel(startLabel);
    emitter.emit(Opcode.Loop);

    this.compileStatement(stmt.body, context, emitter);

    const testReg = this.compileExpression(stmt.test, context, emitter);
    emitter.emitJump(Opcode.JumpIfTrue, startLabel, testReg);
    context.allocator.freeTemp(testReg);

    emitter.createLabel(endLabel);

    this.breakLabels.pop();
    this.continueLabels.pop();
    context.allocator.exitScope();
  }

  private compileForStatement(
    stmt: ForStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const inTopLevel = context.inTopLevel;

    context.inTopLevel = false;

    context.allocator.enterScope();
    const startLabel = emitter.nextLabel('for_start');
    const updateLabel = emitter.nextLabel('for_update');
    const endLabel = emitter.nextLabel('for_end');

    this.breakLabels.push({ label: endLabel, exitDepth: context.exitDepth });
    this.continueLabels.push({ label: updateLabel, exitDepth: context.exitDepth });

    if (stmt.init) {
      if (stmt.init.type === 'VariableDeclaration') {
        this.compileVariableDeclaration(stmt.init, context, emitter);
      } else {
        const reg = this.compileExpression(stmt.init, context, emitter);
        context.allocator.freeTemp(reg);
      }
    }

    emitter.createLabel(startLabel);
    emitter.emit(Opcode.Loop);

    if (stmt.test) {
      const testReg = this.compileExpression(stmt.test, context, emitter);
      emitter.emitJump(Opcode.JumpIfFalse, endLabel, testReg);
      context.allocator.freeTemp(testReg);
    }

    this.compileStatement(stmt.body, context, emitter);

    emitter.createLabel(updateLabel);
    if (stmt.update) {
      if (
        stmt.update.type === 'UpdateExpression' &&
        !stmt.update.prefix &&
        stmt.update.argument.type === 'Identifier'
      ) {
        this.compileUpdateExpression(stmt.update, context, emitter);
      } else {
        const reg = this.compileExpression(stmt.update, context, emitter);
        context.allocator.freeTemp(reg);
      }
    }

    emitter.emitJump(Opcode.Jump, startLabel);

    emitter.createLabel(endLabel);

    this.breakLabels.pop();
    this.continueLabels.pop();
    context.allocator.exitScope();

    context.inTopLevel = inTopLevel;
  }

  private emitIteratorClose(
    iteratorReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const returnIndex = this.addConstant('return');
    const returnMethodReg = context.allocator.allocTemp();
    const fbIdx = emitter.allocFeedback();
    emitter.emit(Opcode.GetNamedProp, returnMethodReg, iteratorReg, returnIndex, fbIdx);

    const skipLabel = emitter.nextLabel('close_skip');
    emitter.emitJump(Opcode.JumpIfFalse, skipLabel, returnMethodReg);

    const callBlock = context.allocator.allocCallBlock(2);
    emitter.emit(Opcode.Mov, callBlock + 1, iteratorReg, 0);
    const fbIdxCall = emitter.allocFeedback();
    emitter.emit(Opcode.CallNamedMethod, callBlock, returnIndex, 0, fbIdxCall);
    if (context.isAwaitable) {
      emitter.emit(Opcode.Await, callBlock, callBlock);
    }
    context.allocator.releaseCallBlock(callBlock, 2);

    emitter.createLabel(skipLabel);
    context.allocator.freeTemp(returnMethodReg);
  }

  private compileForOfStatement(
    stmt: ForOfStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const inTopLevel = context.inTopLevel;
    context.inTopLevel = false;

    const isAwaitable = context.isAwaitable;
    context.isAwaitable = stmt.await;

    context.allocator.enterScope();

    const startLabel = emitter.nextLabel('forof_start');
    const loopLabel = emitter.nextLabel('forof_loop');
    const breakLabel = emitter.nextLabel('forof_break');
    const rethrowLabel = emitter.nextLabel('forof_rethrow');
    const endLabel = emitter.nextLabel('forof_end');

    const iterableReg = this.compileExpression(stmt.right, context, emitter);
    emitter.emit(Opcode.GetIterator, iterableReg, stmt.await ? 1 : 0, 0);
    const iteratorReg = iterableReg;

    const nextIndex = this.addConstant('next');
    const doneIndex = this.addConstant('done');
    const valueIndex = this.addConstant('value');

    let elementReg: number | undefined;
    let elementTarget: Identifier | Pattern | MemberExpression | undefined;
    let elementPattern: Pattern | undefined;

    if (stmt.left.type === 'VariableDeclaration') {
      const declarator = stmt.left.declarations[0];
      if (declarator.id.type === 'Identifier') {
        elementReg = context.allocator.allocLocal(declarator.id.name, stmt.left.kind);
      } else {
        this.reservePatternRegisters(declarator.id, context, stmt.left.kind);
        elementPattern = declarator.id;
      }
    } else if (stmt.left.type === 'Identifier') {
      const existing = context.allocator.getLocalReg(stmt.left.name);
      if (existing !== undefined) {
        elementReg = existing;
      } else {
        elementTarget = stmt.left;
      }
    } else if (stmt.left.type === 'MemberExpression') {
      elementTarget = stmt.left;
    } else if (stmt.left.type === 'ArrayPattern' || stmt.left.type === 'ObjectPattern') {
      elementPattern = stmt.left;
    } else {
      throw new SyntaxError(
        `Unsupported for-of binding at (${stmt.loc?.start.line}:${stmt.loc?.start.column})`
      );
    }

    emitter.createLabel(startLabel);

    context.exitDepth++;
    context.activeForOf.push({ iteratorReg, depth: context.exitDepth });

    this.breakLabels.push({ label: breakLabel, exitDepth: context.exitDepth });
    this.continueLabels.push({ label: loopLabel, exitDepth: context.exitDepth });

    emitter.createLabel(loopLabel);
    emitter.emit(Opcode.Loop);

    const resultBlock = context.allocator.allocCallBlock(2);
    emitter.emit(Opcode.Mov, resultBlock + 1, iteratorReg, 0);
    const fbIdxNext = emitter.allocFeedback();
    emitter.emit(Opcode.CallNamedMethod, resultBlock, nextIndex, 0, fbIdxNext);

    if (stmt.await) {
      emitter.emit(Opcode.Await, resultBlock, resultBlock);
    }

    const doneReg = context.allocator.allocTemp();
    const fbIdxDone = emitter.allocFeedback();
    emitter.emit(Opcode.GetNamedProp, doneReg, resultBlock, doneIndex, fbIdxDone);
    emitter.emitJump(Opcode.JumpIfTrue, endLabel, doneReg);

    const valueReg = context.allocator.allocTemp();
    const fbIdxValue = emitter.allocFeedback();
    emitter.emit(Opcode.GetNamedProp, valueReg, resultBlock, valueIndex, fbIdxValue);

    if (elementReg !== undefined) {
      emitter.emit(Opcode.Mov, elementReg, valueReg, 0);
    } else if (elementTarget !== undefined) {
      this.emitAssignment(elementTarget, valueReg, context, emitter);
    } else if (elementPattern !== undefined) {
      this.emitDestructuring(elementPattern, valueReg, context, emitter);
    }

    context.allocator.freeTemp(valueReg);
    context.allocator.freeTemp(doneReg);
    context.allocator.releaseCallBlock(resultBlock, 2);

    const catchReg = context.allocator.allocTemp();
    emitter.emit(Opcode.Try, catchReg, 0, 0);
    const tryIp = emitter.getInstructionCount() - 1;
    emitter.patchJump(tryIp, rethrowLabel);

    const savedInFinally = context.inFinally;
    context.inFinally = false;
    this.compileStatement(stmt.body, context, emitter);
    context.inFinally = savedInFinally;

    emitter.emit(Opcode.EndTry);
    emitter.emitJump(Opcode.Jump, loopLabel);

    emitter.createLabel(rethrowLabel);
    emitter.emit(Opcode.PopTry);
    this.emitIteratorClose(iteratorReg, context, emitter);
    emitter.emit(Opcode.Throw, catchReg, 0, 0);

    emitter.createLabel(breakLabel);
    emitter.emit(Opcode.PopTry);
    this.emitIteratorClose(iteratorReg, context, emitter);
    emitter.emitJump(Opcode.Jump, endLabel);

    emitter.createLabel(endLabel);

    context.activeForOf.pop();

    context.allocator.freeTemp(catchReg);
    context.allocator.freeTemp(iteratorReg);

    this.breakLabels.pop();
    this.continueLabels.pop();

    context.allocator.exitScope();

    context.isAwaitable = isAwaitable;
    context.inTopLevel = inTopLevel;
  }

  private compileBreakStatement(
    stmt: BreakStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (context.inFinally) {
      throw new SyntaxError(`'break' is not allowed inside 'finally' at (...)`);
    }

    const target = this.breakLabels[this.breakLabels.length - 1];
    if (!target) throw new SyntaxError('break outside of Loop');

    if (context.exitDepth === target.exitDepth) {
      emitter.emitJump(Opcode.Jump, target.label);
      return;
    }

    const exits: ExitPoint[] = [
      ...context.activeFinally
        .filter((f) => f.depth > target.exitDepth)
        .map((f) => ({ kind: 'finally' as const, depth: f.depth, finallyLabel: f.finallyLabel })),
      ...context.activeForOf
        .filter((f) => f.depth > target.exitDepth)
        .map((f) => ({ kind: 'forof' as const, depth: f.depth, iteratorReg: f.iteratorReg })),
    ].sort((a, b) => b.depth - a.depth);

    this.emitJumpChain(exits, 0, target.label, context, emitter);
  }

  private compileContinueStatement(
    stmt: ContinueStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (context.inFinally) {
      throw new SyntaxError(
        `'continue' is not allowed inside 'finally' at (${stmt.loc?.start.line}:${stmt.loc?.start.column})`
      );
    }

    const target = this.continueLabels[this.continueLabels.length - 1];
    if (!target) throw new SyntaxError('continue outside of Loop');

    if (context.exitDepth === target.exitDepth) {
      emitter.emitJump(Opcode.Jump, target.label);
      return;
    }

    const exits: ExitPoint[] = [
      ...context.activeFinally
        .filter((f) => f.depth > target.exitDepth)
        .map((f) => ({ kind: 'finally' as const, depth: f.depth, finallyLabel: f.finallyLabel })),
      ...context.activeForOf
        .filter((f) => f.depth > target.exitDepth)
        .map((f) => ({ kind: 'forof' as const, depth: f.depth, iteratorReg: f.iteratorReg })),
    ].sort((a, b) => b.depth - a.depth);

    this.emitJumpChain(exits, 0, target.label, context, emitter);
  }

  private emitJumpChain(
    exits: ExitPoint[],
    index: number,
    targetLabel: string,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (index >= exits.length) {
      emitter.emitJump(Opcode.Jump, targetLabel);
      return;
    }

    const exit = exits[index];

    if (exit.kind === 'forof') {
      this.emitIteratorClose(exit.iteratorReg!, context, emitter);
      this.emitJumpChain(exits, index + 1, targetLabel, context, emitter);
      return;
    }

    // finally
    const postLabel = emitter.nextLabel('jmp_post');

    const setIp = emitter.emit(Opcode.SetJumpCompletion, 0, 0, 0);
    emitter.patchAbsolute(setIp, targetLabel, 2);
    emitter.patchAbsolute(setIp, postLabel, 3);

    const jtIp = emitter.emit(Opcode.JumpThrough, 0, 0, 0);
    emitter.patchJumpOperand(jtIp, exit.finallyLabel!, 2);

    emitter.createLabel(postLabel);
    this.emitJumpChain(exits, index + 1, targetLabel, context, emitter);
  }

  private compileThrowStatement(
    stmt: ThrowStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (context.inFinally) {
      throw new SyntaxError(
        `'throw' is not allowed inside 'finally' at (${stmt.loc?.start.line}:${stmt.loc?.start.column})`
      );
    }

    emitter.addSourceMapEntry(
      'throw',
      undefined,
      stmt.loc?.start?.line || 0,
      stmt.loc?.start?.column || 0
    );

    const reg = this.compileExpression(stmt.argument, context, emitter);
    emitter.emit(Opcode.Throw, reg, 0, 0);
  }

  private compileTryStatement(
    stmt: TryStatement,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const hasCatch = !!stmt.handler;
    const hasFinally = !!stmt.finalizer;

    const catchLabel = hasCatch ? emitter.nextLabel('catch') : null;
    const finallyLabel = hasFinally ? emitter.nextLabel('finally') : null;
    const endLabel = emitter.nextLabel('end_try');

    const catchReg = hasCatch ? context.allocator.allocTemp() : -1;

    const tryIp = emitter.emit(Opcode.Try, catchReg, 0, 0, 0);

    if (hasCatch) {
      emitter.patchJumpOperand(tryIp, catchLabel!, 2);
    }
    if (hasFinally) {
      context.exitDepth++;
      emitter.patchJumpOperand(tryIp, finallyLabel!, 3);
      context.activeFinally.push({ finallyLabel: finallyLabel!, tryIp, depth: context.exitDepth });
    }

    const savedInFinally = context.inFinally;
    context.inFinally = false;
    this.compileStatement(stmt.block, context, emitter);

    emitter.emitJump(Opcode.Jump, hasFinally ? finallyLabel! : endLabel);
    context.inFinally = savedInFinally;

    // catch
    if (hasCatch) {
      const inTopLevel = context.inTopLevel;
      context.inTopLevel = false;

      const savedInFinally = context.inFinally;
      context.inFinally = false;

      emitter.createLabel(catchLabel!);

      context.allocator.enterScope();

      if (!hasFinally) {
        emitter.emit(Opcode.PopTry);
      }

      if (stmt.handler?.param) {
        this.reservePatternRegisters(stmt.handler.param, context, 'const');
        this.emitAssignmentPattern(stmt.handler.param, catchReg, context, emitter);
      }

      for (let i = 0; i < stmt.handler!.body.length; i++) {
        this.compileStatement(stmt.handler!.body[i], context, emitter);
      }
      context.inFinally = savedInFinally;

      context.allocator.exitScope();
      emitter.emitJump(Opcode.Jump, hasFinally ? finallyLabel! : endLabel);

      context.inTopLevel = inTopLevel;
    }

    // finally
    if (hasFinally) {
      emitter.createLabel(finallyLabel!);
      // emitter.emit(Opcode.PopTry);
      context.activeFinally.pop();

      const savedInFinally = context.inFinally;
      context.inFinally = true;

      this.compileStatement(stmt.finalizer!, context, emitter);
      context.inFinally = savedInFinally;

      emitter.createLabel(endLabel);
      emitter.emit(Opcode.EndTry);
    } else {
      emitter.createLabel(endLabel);
    }
  }

  private emitDestructuring(
    pattern: Pattern,
    initReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    switch (pattern.type) {
      case 'ObjectPattern':
        this.compileObjectDestructuring(pattern, initReg, context, emitter);
        break;
      case 'ArrayPattern':
        this.compileArrayDestructuring(pattern, initReg, context, emitter);
        break;
      default:
        throw new SyntaxError(
          `Unsupported destructuring pattern at (${pattern.loc?.start.line}:${pattern.loc?.start.column})`
        );
    }
  }

  private compileClassExpression(
    expression: ClassExpression,
    parentContext: CompileContext,
    emitter: InstructionEmitter,
    fallbackName?: string
  ): number {
    const className = expression.id?.name || fallbackName || '<anonymous>';
    const context = new CompileContext('class', 0, parentContext);
    const classContext = this.createClassContext(expression, className);

    if (expression.id?.name) {
      const analyzer = new ClosureAnalyzer();

      context.capturedLocals.set(expression.id.name, { idx: 0, mutable: false });

      let idx = 1; // ← с 1!
      let capturedLocalsSet = analyzeCapturedLocals(expression.body);
      context.capturedLocalsCount = 1 + capturedLocalsSet.size;
      for (const [capturedName, mutable] of capturedLocalsSet) {
        if (context.capturedLocals.has(capturedName)) continue;
        context.capturedLocals.set(capturedName, { idx: idx++, mutable });
      }

      let capturedVars = analyzer.analyze2(expression.body, parentContext);
      for (let i = 0; i < capturedVars.length; i++) {
        capturedVars[i].localIndex = context.capturedLocalsCount + i;
      }

      context.capturedVars = capturedVars;
      context.upvalueCount = context.capturedLocalsCount + capturedVars.length;
    }

    const classReg: number = parentContext.allocator.allocTemp();

    const superClassReg = this.compileSuperClass(expression.superClass, parentContext, emitter);
    classContext.superClassReg = superClassReg;

    const classTemplate = this.compileClassTemplate(expression, classContext, context, emitter);
    classTemplate.superClassReg = superClassReg;

    if (expression.id?.name) {
      classTemplate.capturedVars = context.capturedVars;
      classTemplate.upvalueCount = context.upvalueCount;
      classTemplate.capturedLocalsCount = context.capturedLocalsCount;
    }

    const id = parentContext.addClass(classTemplate);

    emitter.emit(Opcode.DefineClass, classReg, id, superClassReg);

    return classReg;
  }

  private compileClassDeclaration(
    decl: ClassDeclaration,
    context: CompileContext,
    emitter: InstructionEmitter,
    isExportDefaultDeclaration?: boolean
  ): number {
    const className = isExportDefaultDeclaration ? 'default' : decl.id.name;

    let destCellIdx = -1;
    let destLocalReg = -1;

    const info = context.capturedLocals.get(className);
    if (info) {
      destCellIdx = info.idx;
    } else if (context.mode === 'module' && context.moduleCells) {
      const idx = context.moduleCells.getIndex(className);
      if (idx !== undefined) {
        destCellIdx = idx;
      }
    }

    if (destCellIdx == -1) {
      destLocalReg = context.allocator.allocLocal(className, 'const');
    }

    let classReg: number;
    if (destLocalReg !== -1) {
      classReg = destLocalReg;
    } else {
      classReg = context.allocator.allocTemp();
    }

    emitter.addSourceMapEntry(
      'declaration',
      className,
      decl.loc?.start?.line || 0,
      decl.loc?.start?.column || 0
    );

    // if (context.hasClass(className)) {
    //   throw new SyntaxError(`Identifier '${className}' has already been declared at (${decl.loc?.start.line}:${decl.loc?.start.column})`)
    // }

    const classContext = this.createClassContext(decl, className);
    const superClassReg = this.compileSuperClass(decl.superClass, context, emitter);
    classContext.superClassReg = superClassReg;

    const classTemplate = this.compileClassTemplate(decl, classContext, context, emitter);
    classTemplate.superClassReg = superClassReg;

    const id = context.addClass(classTemplate);

    emitter.emit(Opcode.DefineClass, classReg, id, superClassReg);

    if (destCellIdx !== -1) {
      if (context.mode === 'module' && context.moduleCells) {
        emitter.emit(Opcode.InitCell, destCellIdx, classReg, 0);
        context.allocator.freeTemp(classReg);
      } else {
        emitter.emit(Opcode.InitUpval, destCellIdx, classReg, 0);
        context.allocator.freeTemp(classReg);
      }
    }

    return classReg;
  }

  private compileSuperClass(
    superClass: Expression | null | undefined,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    if (superClass) {
      return this.compileExpression(superClass, context, emitter);
    }
    return -1;
  }

  private createClassContext(decl: ClassDeclaration | ClassExpression, name: string): ClassContext {
    const fields = new Map<string, FieldInfo>();
    const methods = new Set<string>();
    const staticFields = new Map<string, FieldInfo>();
    const staticMethods = new Set<string>();
    const accessors = new Map<string, AccessorInfo>();
    const staticAccessors = new Map<string, AccessorInfo>();

    for (const member of decl.body.body) {
      switch (member.type) {
        case 'MethodDefinition':
          if (member.computed) {
            continue;
          }

          if (member.key.type === 'Identifier') {
            switch (member.kind) {
              case 'get':
              case 'set': {
                let targetMap = accessors;
                if (member.static) {
                  targetMap = staticAccessors;
                }
                let accessor = targetMap.get(member.key.name);
                if (accessor === undefined) {
                  accessor = { getter: false, setter: false };
                  targetMap.set(member.key.name, accessor);
                }

                if (member.kind === 'set') {
                  accessor.setter = true;
                } else {
                  accessor.getter = true;
                }
                break;
              }
              case 'method': {
                let targetMap = methods;
                if (member.static) {
                  targetMap = staticMethods;
                }
                targetMap.add(member.key.name);
                break;
              }
            }
          }
          break;
        case 'PropertyDefinition':
          if (member.computed) {
            continue;
          }

          if (member.key.type === 'Identifier') {
            let flags = 0;
            if (member.static) {
              flags |= FL_STATIC;
            }

            if (member.static) {
              staticFields.set(member.key.name, { flags });
            } else {
              fields.set(member.key.name, { flags });
            }
          }
          break;
      }
    }
    return {
      name,
      fields,
      methods,
      staticFields,
      staticMethods,
      staticAccessors,
      accessors,
      superClassReg: -1,
      get hasSuperClass() {
        return this.superClassReg !== -1;
      },
      // capturedThis: parentContext.mode === 'method' && parentContext.classContext ? {
      //   outerClass: parentContext.classContext.name,
      //   thisRegister: parentContext.allocator.getThisReg(),
      //   upvalueIndex: -1
      // } : undefined,

      hasField: (name: string) => fields.has(name),
      hasMethod: (name: string) => methods.has(name),
      hasStaticField: (name: string) => staticFields.has(name),
      hasStaticMethod: (name: string) => staticMethods.has(name),
      hasGetter: (name: string) =>
        (staticAccessors.get(name)?.getter ?? accessors.get(name)?.getter) || false,
      hasSetter: (name: string) =>
        (staticAccessors.get(name)?.setter ?? accessors.get(name)?.setter) || false,
    };
  }

  private compileClassTemplate(
    decl: ClassDeclaration | ClassExpression,
    classContext: ClassContext,
    parentContext: CompileContext,
    emitter: InstructionEmitter
  ): ClassTemplate {
    const fields = new Map<number, FieldInfo>();

    const methods: FunctionTemplate[] = [];
    const accessors: AccessorTemplate[] = [];

    const instanceSeen = new Map<string, string>();
    const staticSeen = new Map<string, string>();

    const instanceAccessorMap = new Map<string, AccessorTemplate>();
    const staticAccessorMap = new Map<string, AccessorTemplate>();

    let computedCount = 0;
    for (let i = 0; i < decl.body.body.length; i++) {
      const member = decl.body.body[i];

      switch (member.type) {
        case 'MethodDefinition': {
          const methodTemplate = this.compileMethod(decl, member, classContext, parentContext);
          const [keyReg, name] = this.resolveMemberKey(
            member.key,
            member.computed,
            parentContext,
            emitter
          );

          methodTemplate.keyReg = keyReg;
          let flags = 0;

          let seen = instanceSeen;
          let accMap = instanceAccessorMap;
          if (member.static) {
            seen = staticSeen;
            accMap = staticAccessorMap;
            flags |= FL_STATIC;
          }

          const isAccessor = member.kind === 'set' || member.kind === 'get';
          if (member.computed) {
            if (isAccessor) {
              const acc: AccessorTemplate = { keyReg, flags };
              if (member.kind === 'get') {
                acc.getter = methodTemplate;
              } else {
                acc.setter = methodTemplate;
              }
              accessors.push(acc);
            } else {
              methods.push(methodTemplate);
            }

            continue;
          }

          if (isAccessor) {
            let existingKind: string | undefined;
            if ((existingKind = seen.get(name)) !== undefined) {
              if (existingKind === 'accessor') {
                const acc = accMap.get(name);
                if (member.kind == 'get') {
                  if (acc?.getter) {
                    throw new TypeError(
                      `Duplicate getter '${name}' in class ` +
                        `'${classContext.name}' at (${member.loc?.start.line}:${member.loc?.start.column})`
                    );
                  }
                  acc!.getter = methodTemplate;
                } else {
                  if (acc?.setter) {
                    throw new TypeError(
                      `Duplicate setter '${name}' in class ` +
                        `'${classContext.name}'  at (${member.loc?.start.line}:${member.loc?.start.column})`
                    );
                  }
                  acc!.setter = methodTemplate;
                }
              } else {
                throw new TypeError(
                  `Duplicate member '${name}' in class '${classContext.name}' ` +
                    `(already declared as ${existingKind}) at (${member.loc?.start.line}:${member.loc?.start.column})`
                );
              }
            }

            const acc: AccessorTemplate = { name, keyReg: -1, flags };
            if (member.kind === 'get') {
              acc.getter = methodTemplate;
            } else {
              acc.setter = methodTemplate;
            }
            accessors.push(acc);
            accMap.set(name, acc);
            seen.set(name, 'accessor');
            continue;
          }

          let existingKind: string | undefined;
          if ((existingKind = seen.get(name)) !== undefined) {
            throw new TypeError(
              `Duplicate member '${name}' in class '${classContext.name}' ` +
                `(already declared as ${existingKind}) at (${member.loc?.start.line}:${member.loc?.start.column})`
            );
          }
          methods.push(methodTemplate);
          seen.set(name, 'method');
          break;
        }

        case 'PropertyDefinition': {
          const [keyReg, name] = this.resolveMemberKey(
            member.key,
            member.computed,
            parentContext,
            emitter
          );

          let flags = 0;
          if (member.static) {
            flags |= FL_STATIC;
          }

          if (keyReg >= 0) {
            computedCount++;

            // parentContext.allocator.reserveReg(keyReg)

            fields.set(i, {
              keyIndex: i,
              keyReg,
              flags,
            });
            continue;
          }

          let seen = instanceSeen;
          if (member.static) {
            seen = staticSeen;
          }

          let existingKind: string | undefined;
          if ((existingKind = seen.get(name)) !== undefined) {
            if (existingKind === 'field') {
              throw new TypeError(
                `Duplicate field '${name}' in class '${classContext.name}' at (${member.loc?.start.line}:${member.loc?.start.column})`
              );
            } else {
              throw new TypeError(
                `Duplicate field '${name}' in class '${classContext.name}' (already declared as ${existingKind})  at (${member.loc?.start.line}:${member.loc?.start.column})`
              );
            }
          }

          fields.set(i, {
            keyReg: -1,
            keyIndex: i,
            name,
            flags,
          });

          seen.set(name, 'field');
          break;
        }
      }
    }

    const init = this.compileFieldInitializers(decl, fields, classContext, parentContext);
    const ctor = this.compileConstructor(decl, classContext, parentContext);
    const sinit = this.compileStaticBlock(decl, fields, classContext, parentContext);

    return {
      name: classContext.name,
      ctor,
      init,
      sinit,
      methods,
      accessors,
      capturedVars: [],
      capturedLocalsCount: 0,
      upvalueCount: 0,
      fields: [...fields.values()],
      computedCount,
      loc: decl.body.loc,
    };
  }

  private resolveMemberKey(
    key: Expression,
    computed: boolean,
    ctx: CompileContext,
    emitter: InstructionEmitter
  ): [number, string] {
    if (computed) {
      if (key.type === 'Literal') {
        return [-1, String(key.value)];
      }

      const keyReg = this.compileExpression(key, ctx, emitter);
      return [keyReg, ''];
    }

    switch (key.type) {
      case 'Identifier':
        return [-1, key.name];
      case 'Literal':
        return [-1, String(key.value)];
      default:
        throw new TypeError(`Unsupported member key type`);
    }
  }

  private compileConstructor(
    decl: ClassDeclaration | ClassExpression,
    classContext: ClassContext,
    parentContext: CompileContext,
    init?: FunctionTemplate
  ): FunctionTemplate {
    const ctor = decl.body.ctor;
    const context = new CompileContext('method', ctor.value.params.length, parentContext);
    context.classContext = classContext;

    let idx = 0;
    let capturedLocalsSet = analyzeCapturedLocals(ctor.value);
    context.capturedLocalsCount = capturedLocalsSet.size;
    for (const [capturedName, mutable] of capturedLocalsSet) {
      context.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    const analyzer = new ClosureAnalyzer();
    let upvalues = analyzer.analyze(ctor.value, parentContext);
    for (let i = 0; i < upvalues.length; i++) {
      upvalues[i].localIndex = context.capturedLocalsCount + i;
    }

    context.capturedVars = upvalues;
    context.upvalueCount = context.capturedLocalsCount + upvalues.length;

    // if (classContext.capturedThis) {
    //   const captured = classContext.capturedThis;
    //   const capturedVar: CapturedVar = {
    //     name: `__outer_this_${captured.outerClass}`,
    //     reg: captured.thisRegister,
    //     upvalueIndex: context.capturedVars.length,
    //     isThis: true
    //   };
    //   context.capturedVars.push(capturedVar);
    //   captured.upvalueIndex = capturedVar.upvalueIndex;
    // }
    const emitter = new InstructionEmitter();

    const restIndex = ctor.value.params.findIndex((p) => p.type === 'RestElement');
    const hasRest = restIndex > -1;
    this.registerParams(ctor.value.params, context, emitter);

    context.allocator.setThisContext(true);
    context.allocator.setHomeContext(true);
    context.allocator.setSuperContext(classContext.hasSuperClass);
    context.allocator.setStaticContext(true);

    const body = ctor.value.body.body;

    const superCallIndex = body.findIndex(
      (stmt) =>
        stmt.type === 'ExpressionStatement' &&
        stmt.expression.type === 'CallExpression' &&
        stmt.expression.callee.type === 'Super'
    );
    if (superCallIndex >= 0) {
      this.compileStatement(body[superCallIndex], context, emitter);

      emitter.emit(
        Opcode.InitializeFields,
        context.allocator.getThisReg(),
        context.allocator.getStaticReg()
      );

      for (let i = superCallIndex + 1; i < body.length; i++) {
        this.compileStatement(body[i], context, emitter);
      }
    } else {
      emitter.emit(
        Opcode.InitializeFields,
        context.allocator.getThisReg(),
        context.allocator.getStaticReg()
      );
      this.compileStatements(body, context, emitter);
    }
    emitter.emit(Opcode.ReturnVoid);

    return {
      name: 'constructor',
      flags: 0,
      keyReg: -1,
      maxRegs: context.allocator.getMaxRegs(),
      numParams: ctor.value.params.length,
      thisReg: context.allocator.getThisReg(),
      homeReg: context.allocator.getHomeReg(),
      superReg: classContext.hasSuperClass ? context.allocator.getSuperReg() : -1,
      staticReg: context.allocator.getStaticReg(),
      hasRest,
      restIndex,
      source: context.source,
      sourceMap: emitter.getSourceMap(),
      capturedVars: context.capturedVars,
      upvalueCount: context.upvalueCount,
      capturedLocalsCount: context.capturedLocalsCount,
      code: emitter.finalize(),
      functions: context.functions,
      classes: context.classes,
    };
  }

  private compileFieldInitializers(
    decl: ClassDeclaration | ClassExpression,
    fields: Map<number, FieldInfo>,
    classContext: ClassContext,
    parentContext: CompileContext
  ): FunctionTemplate {
    const syntatic = this.defineSyntaticInit(decl, fields);
    const context = new CompileContext('method', 0, parentContext);

    context.allocator.setThisContext(true);
    context.allocator.setHomeContext(true);
    context.allocator.setStaticContext(true);
    context.allocator.setSuperContext(classContext.hasSuperClass);

    context.classContext = classContext;

    const analyzer = new ClosureAnalyzer();
    let capturedLocalsSet = analyzeCapturedLocals(syntatic.value);
    context.capturedLocalsCount = capturedLocalsSet.size;
    let idx = 0;
    if (classContext.innerName) {
      context.capturedLocals.set(classContext.innerName, { idx: idx++, mutable: false });
      context.capturedLocalsCount++;
    }
    for (const [capturedName, mutable] of capturedLocalsSet) {
      context.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    let capturedVars = analyzer.analyze(syntatic.value, parentContext);
    for (let i = 0; i < capturedVars.length; i++) {
      capturedVars[i].localIndex = context.capturedLocalsCount + i;
    }

    idx = 0;
    for (const [keyIndex, field] of fields) {
      if (field.keyReg !== -1) {
        field.keyIndex = context.capturedLocalsCount + idx;
        capturedVars.push({
          name: `__computed_key_${keyIndex}`,
          parentIndex: 0,
          localIndex: field.keyIndex,
          mutable: false,
        });
        idx++;
      }
    }

    context.capturedVars = capturedVars;
    context.upvalueCount = context.capturedLocalsCount + capturedVars.length;

    const emitter = new InstructionEmitter();
    emitter.addSourceMapEntry('declaration', '<init>', 0, 0);

    this.compileStatements(syntatic.value.body.body, context, emitter);
    emitter.emit(Opcode.ReturnVoid);

    return {
      name: '<init>',
      flags: 0,
      keyReg: -1,
      thisReg: context.allocator.getThisReg(),
      homeReg: context.allocator.getHomeReg(),
      maxRegs: context.allocator.getMaxRegs(),
      numParams: 0,
      hasRest: false,
      upvalueCount: context.upvalueCount,
      capturedLocalsCount: context.capturedLocalsCount,
      capturedVars: context.capturedVars,
      code: emitter.finalize(),
      functions: context.functions,
      classes: context.classes,
    };
  }

  private defineSyntaticInit(
    decl: ClassDeclaration | ClassExpression,
    fields: Map<number, FieldInfo>
  ): MethodDefinition {
    const body: Statement[] = [];

    for (let i = 0; i < decl.body.body.length; i++) {
      const member = decl.body.body[i];
      if (member.type === 'PropertyDefinition') {
        if (member.static) continue;
        const fieldInfo = fields.get(i)!;

        let property: Expression;
        if (member.computed) {
          property = {
            type: 'Identifier',
            name: `__computed_key_${fieldInfo.keyIndex}`,
          };
        } else {
          property = member.key;
        }

        body.push({
          type: 'ExpressionStatement',
          expression: {
            type: 'AssignmentExpression',
            operator: '=',
            left: {
              type: 'MemberExpression',
              object: { type: 'ThisExpression' },
              property,
              computed: member.computed,
              optional: false,
              loc: member.loc,
            },
            right: member.value ?? { type: 'Literal', value: undefined },
          },
        });
      }
    }

    return {
      type: 'MethodDefinition',
      key: { type: 'Identifier', name: '<init>' },
      value: {
        type: 'FunctionExpression',
        params: [],
        body: {
          type: 'BlockStatement',
          body,
        },
      },
      kind: 'method',
      computed: false,
      static: false,
    };
  }

  private compileMethod(
    decl: ClassDeclaration | ClassExpression,
    member: MethodDefinition,
    classContext: ClassContext,
    parentContext: CompileContext
  ): FunctionTemplate {
    const name = (member.key as Identifier).name ?? (member.key as Literal).value;
    const isStatic = member.static;
    const mode = isStatic ? 'static_method' : 'method';
    const context = new CompileContext(mode, member.value.params.length, parentContext);
    context.isAsync = member.value.async;

    context.classContext = classContext;

    const analyzer = new ClosureAnalyzer();
    let capturedLocalsSet = analyzeCapturedLocals(member.value);
    context.capturedLocalsCount = capturedLocalsSet.size;
    let idx = 0;
    for (const [capturedName, mutable] of capturedLocalsSet) {
      context.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    let capturedVars = analyzer.analyze(member.value, parentContext);
    for (let i = 0; i < capturedVars.length; i++) {
      capturedVars[i].localIndex = context.capturedLocalsCount + i;
    }

    context.capturedVars = capturedVars;
    context.upvalueCount = context.capturedLocalsCount + capturedVars.length;

    // if (classContext.capturedThis) {
    //   const captured = classContext.capturedThis;
    //   const capturedVar: CapturedVar = {
    //     name: `__outer_this_${captured.outerClass}`,
    //     reg: captured.thisRegister,
    //     upvalueIndex: context.capturedVars.length,
    //     isThis: true
    //   };
    //   context.capturedVars.push(capturedVar);
    //   captured.upvalueIndex = capturedVar.upvalueIndex;
    // }

    const emitter = new InstructionEmitter();
    emitter.addSourceMapEntry(
      'declaration',
      name,
      member.loc!.start.line,
      member.loc!.start.column
    );

    const restIndex = member.value.params.findIndex((p) => p.type === 'RestElement');
    const hasRest = restIndex > -1;
    this.registerParams(member.value.params, context, emitter);

    context.allocator.setThisContext(!isStatic);
    context.allocator.setHomeContext(!isStatic);
    context.allocator.setSuperContext(classContext.hasSuperClass);
    context.allocator.setStaticContext(true);

    this.compileStatements(member.value.body.body, context, emitter);
    emitter.emit(Opcode.ReturnVoid);

    let flags = 0;
    if (member.static) {
      flags |= FL_STATIC;
    }

    return {
      name,
      flags,
      keyReg: -1,
      maxRegs: context.allocator.getMaxRegs(),
      numParams: member.value.params.length,
      thisReg: !isStatic ? context.allocator.getThisReg() : -1,
      homeReg: !isStatic ? context.allocator.getHomeReg() : -1,
      superReg: classContext.hasSuperClass ? context.allocator.getSuperReg() : -1,
      staticReg: context.allocator.getStaticReg(),
      hasRest,
      restIndex,
      source: context.source,
      sourceMap: emitter.getSourceMap(),
      upvalueCount: context.upvalueCount,
      capturedLocalsCount: context.capturedLocalsCount,
      capturedVars: context.capturedVars,
      code: emitter.finalize(),
      functions: context.functions,
      classes: context.classes,
    };
  }

  private compileStaticBlock(
    decl: ClassDeclaration | ClassExpression,
    fields: Map<number, FieldInfo>,
    classContext: ClassContext,
    parentContext: CompileContext
  ): FunctionTemplate {
    const sinit = this.defineSyntaticStaticInit(decl, fields);
    const context = new CompileContext('static_block', 0, parentContext);
    const emitter = new InstructionEmitter();

    context.allocator.setSuperContext(classContext.hasSuperClass);
    context.allocator.setStaticContext(true);
    const staticReg = context.allocator.getStaticReg();

    const analyzer = new ClosureAnalyzer();
    let capturedLocalsSet = analyzeCapturedLocals(sinit);
    context.capturedLocalsCount = capturedLocalsSet.size;
    let idx = 0;
    for (const [capturedName, mutable] of capturedLocalsSet) {
      context.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    let capturedVars = analyzer.analyze(sinit, parentContext);
    for (let i = 0; i < capturedVars.length; i++) {
      capturedVars[i].localIndex = context.capturedLocalsCount + i;
    }

    idx = 0;
    for (const [keyIndex, field] of fields) {
      if (field.keyReg !== -1) {
        field.keyIndex = context.capturedLocalsCount + idx;
        capturedVars.push({
          name: `__computed_key_${keyIndex}`,
          parentIndex: 0,
          localIndex: field.keyIndex,
          mutable: false,
        });
        idx++;
      }
    }
    context.capturedVars = capturedVars;
    context.upvalueCount = context.capturedLocalsCount + capturedVars.length;

    this.compileStatements(sinit.body, context, emitter);

    emitter.emit(Opcode.ReturnVoid);

    return {
      name: '<sinit>',
      flags: 0,
      maxRegs: context.allocator.getMaxRegs(),
      numParams: 0,
      keyReg: -1,
      thisReg: -1,
      superReg: classContext.hasSuperClass ? context.allocator.getSuperReg() : -1,
      homeReg: staticReg,
      staticReg: staticReg,
      hasRest: false,
      upvalueCount: context.upvalueCount,
      capturedLocalsCount: context.capturedLocalsCount,
      source: context.source,
      sourceMap: emitter.getSourceMap(),
      capturedVars: context.capturedVars,
      code: emitter.finalize(),
      functions: context.functions,
      classes: context.classes,
    };
  }

  private defineSyntaticStaticInit(
    decl: ClassDeclaration | ClassExpression,
    fields: Map<number, FieldInfo>
  ): StaticBlock {
    const isSyntatic = decl.body.init === undefined;
    const sinit = decl.body.init ?? { type: 'StaticBlock', body: [], loc: decl.loc };

    const stmtList: ExpressionStatement[] = [];

    for (let i = 0; i < decl.body.body.length; i++) {
      const member = decl.body.body[i];
      if (member.type === 'PropertyDefinition') {
        if (!member.static) continue;

        const fieldInfo = fields.get(i)!;

        let property: Expression;
        if (member.computed) {
          property = {
            type: 'Identifier',
            name: `__computed_key_${fieldInfo.keyIndex}`,
          };
        } else {
          property = member.key;
        }

        stmtList.push({
          type: 'ExpressionStatement',
          expression: {
            type: 'AssignmentExpression',
            operator: '=',
            left: {
              type: 'MemberExpression',
              object: { type: 'Static' },
              property,
              computed: member.computed,
              optional: false,
              loc: member.loc,
            },
            right: member.value ?? { type: 'Literal', value: undefined },
          },
        });
      }
    }

    if (isSyntatic) {
      sinit.body.push(...stmtList);
    } else {
      sinit.body.unshift(...stmtList);
    }

    return sinit;
  }

  private compileExpression(
    expr: Expression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    switch (expr.type) {
      case 'Literal':
        return this.compileLiteral(expr, context, emitter, targetReg);
      case 'Identifier':
        return this.compileIdentifier(expr, context, emitter, targetReg);
      case 'BinaryExpression':
        return this.compileBinaryExpression(expr, context, emitter, targetReg);
      case 'LogicalExpression':
        return this.compileLogicalExpression(expr, context, emitter);
      case 'UnaryExpression':
        return this.compileUnaryExpression(expr, context, emitter, targetReg);
      case 'CallExpression':
        return this.compileCallExpression(expr, context, emitter);
      case 'MemberExpression':
        return this.compileMemberExpression(expr, context, emitter);
      case 'AssignmentExpression':
        return this.compileAssignmentExpression(expr, context, emitter, targetReg);
      case 'UpdateExpression':
        return this.compileUpdateExpression(expr, context, emitter);
      case 'ConditionalExpression':
        return this.compileConditionalExpression(expr, context, emitter, targetReg);
      case 'ArrayExpression':
        return this.compileArrayExpression(expr, context, emitter, targetReg);
      case 'ObjectExpression':
        return this.compileObjectExpression(expr, context, emitter, targetReg);
      case 'ArrowFunctionExpression':
        return this.compileArrowFunctionExpression(expr, context, emitter, undefined, targetReg);
      case 'ThisExpression':
        return context.allocator.getThisReg();
      case 'Super':
        return this.compileSuperExpression(context, emitter);
      case 'Static':
        return context.allocator.getStaticReg();
      case 'TemplateLiteral':
        return this.compileTemplateLiteral(expr, context, emitter, targetReg);
      case 'NewExpression':
        return this.compileNewExpression(expr, context, emitter, targetReg);
      case 'SequenceExpression':
        return this.compileSequenceExpression(expr, context, emitter);
      case 'AwaitExpression':
        return this.compileAwaitExpression(expr, context, emitter, targetReg);
      case 'ImportExpression':
        return this.compileImportExpression(expr, context, emitter);
      case 'ChainExpression':
        return this.compileExpression(expr.expression, context, emitter, targetReg);
      case 'ClassExpression':
        return this.compileClassExpression(expr, context, emitter);
      default:
        throw new Error(
          `Unknown expression type ${expr.type} at (${(expr as any).loc.start.line}:${(expr as any).loc.start.column})`
        );
    }
  }

  private compileLiteral(
    expr: Literal,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    if (targetReg === undefined || targetReg === -1) {
      targetReg = context.allocator.allocTemp();
    }

    if (expr.value === null) {
      emitter.emit(Opcode.LoadNull, targetReg);
    } else {
      switch (typeof expr.value) {
        case 'number':
          if (Number.isSafeInteger(expr.value)) {
            emitter.emit(Opcode.LoadInt, targetReg, expr.value, 0);
          } else {
            this.f64[0] = Number(expr.value);
            emitter.emit(Opcode.LoadFloat, targetReg, this.u32[0], this.u32[1]);
          }
          break;

        case 'boolean':
          emitter.emit(Opcode.LoadBool, targetReg, expr.value === true ? 1 : 0);
          break;

        case 'undefined':
          emitter.emit(Opcode.LoadUndef, targetReg);
          break;

        default:
          const constIndex = this.addConstant(expr.value);
          emitter.emit(Opcode.LoadK, targetReg, constIndex, 0);
          break;
      }
    }
    return targetReg;
  }

  /**
   * Module-level bindings live in `moduleCells`. Inside a function they are only
   * a fallback: a local, a parameter or a capture with the same name shadows
   * them (JS scoping). At module scope the cells *are* the bindings, so those
   * call sites consult them first.
   */
  private tryEmitModuleCellRead(
    name: string,
    dest: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): boolean {
    const cells = context.moduleCells;

    if (!cells || cells.getEntry(name) === undefined) return false;

    emitter.emit(Opcode.GetCell, dest, cells.getIndex(name)!, 0);
    return true;
  }

  private tryEmitModuleCellInit(
    name: string,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): boolean {
    const cells = context.moduleCells;

    if (!cells || cells.getEntry(name) === undefined) return false;

    emitter.emit(Opcode.InitCell, cells.getIndex(name)!, valueReg, 0);
    return true;
  }

  private tryEmitModuleCellWrite(
    name: string,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): boolean {
    const cells = context.moduleCells;

    if (!cells) return false;

    const entry = cells.getEntry(name);

    if (!entry) return false;
    if (!entry.mutable) throw new TypeError(`Assignment to constant '${name}'`);

    emitter.emit(Opcode.SetCell, cells.getIndex(name)!, valueReg, 0);
    return true;
  }

  private compileIdentifier(
    expr: Identifier,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const name = expr.name;
    const dest =
      targetReg !== undefined && targetReg !== -1 ? targetReg : context.allocator.allocTemp();

    if (context.globals) {
      const slot = context.globals.getProtectedSlot(name);
      if (slot != -1) {
        emitter.emit(Opcode.LoadGlobal, dest, slot);
        return dest;
      }
    }

    // Module scope: top-level bindings are the module cells themselves.
    if (context.mode === 'module' && this.tryEmitModuleCellRead(name, dest, context, emitter)) {
      return dest;
    }

    const capturedLocals = context.capturedLocals.get(name);
    if (capturedLocals !== undefined) {
      emitter.emit(Opcode.GetUpval, dest, capturedLocals.idx, 0);
      return dest;
    }

    const capturedVar = context.capturedVars.find((cv) => cv.name === name);
    if (capturedVar) {
      if (capturedVar.mutable) {
        emitter.emit(Opcode.GetUpval, dest, capturedVar.localIndex, 0);
        return dest;
      } else {
        if (capturedVar.localReg === undefined) {
          capturedVar.localReg = context.allocator.allocLocal(name);
          emitter.emit(Opcode.GetUpval, capturedVar.localReg, capturedVar.localIndex, 0);
        }
        return capturedVar.localReg;
      }
    }

    const localReg = context.allocator.getLocalReg(name);
    if (localReg !== undefined) {
      return localReg;
    }

    // Function scope: locals and captures shadow module-level bindings, so the
    // cells are consulted only after local resolution.
    if (this.tryEmitModuleCellRead(name, dest, context, emitter)) {
      return dest;
    }

    if (context.mode === 'method' && context.classContext?.hasField(name)) {
      const thisReg = context.allocator.getThisReg();
      const constIndex = this.addConstant(name);
      const fbIdx = emitter.allocFeedback();
      emitter.emit(Opcode.GetNamedProp, dest, thisReg, constIndex, fbIdx);
      return dest;
    }

    if (context.mode === 'method' && context.classContext?.hasMethod(name)) {
      const thisReg = context.allocator.getThisReg();
      const constIndex = this.addConstant(name);
      const fbIdx = emitter.allocFeedback();
      emitter.emit(Opcode.GetNamedProp, dest, thisReg, constIndex, fbIdx);
      return dest;
    }

    // if (context.classContext?.capturedThis) {
    //   const captured = context.classContext.capturedThis;

    //   const upvalueReg = context.allocator.allocTemp();
    //   emitter.emit(Opcode.GetUpval, upvalueReg, captured.upvalueIndex);

    //   const constIndex = this.addConstant(name);
    //   const fbIdx = emitter.allocFeedback()
    //   emitter.emit(Opcode.GetNamedProp, dest, upvalueReg, constIndex, fbIdx)

    //   context.allocator.freeTemp(upvalueReg);
    //   return dest;
    // }

    if (context.globals) {
      const slot = context.globals.getSlot(name);
      if (slot != -1) {
        emitter.emit(Opcode.LoadGlobal, dest, slot);
        return dest;
      }
    }

    throw new ReferenceError(
      `${name} is not defined at (${expr.loc?.start.line}:${expr.loc?.start.column})`
    );
  }

  private emitMemberAccess(
    member: MemberExpression,
    kind: MemberAccessKind,
    destReg: number,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter,
    objReg?: number
  ): void {
    let obj = objReg;
    if (obj === undefined) {
      if (member.object.type === 'ThisExpression') {
        obj = context.allocator.getThisReg();
      } else if (member.object.type === 'Super') {
        obj = context.allocator.getSuperReg();
      } else if (member.object.type === 'Static') {
        obj = context.allocator.getStaticReg();
      } else {
        obj = this.compileExpression(member.object, context, emitter);
      }
    }

    const fbIdx = emitter.allocFeedback();
    const op = this.resolveMemberOpcode(member, kind);

    switch (op) {
      case 'named':
        // a = obj, b = constIndex, c = dest/value
        if (kind === 'set') {
          emitter.emit(
            Opcode.SetNamedProp,
            obj,
            this.addConstant(this.getNamedKey(member)),
            valueReg,
            fbIdx
          );
        } else {
          const opcode =
            kind === 'get'
              ? Opcode.GetNamedProp
              : kind === 'has'
                ? Opcode.HasNamedProp
                : Opcode.DelNamedProp;
          emitter.emit(opcode, destReg, obj, this.addConstant(this.getNamedKey(member)), fbIdx);
        }
        break;

      case 'keyed':
        // a = obj, b = keyReg, c = dest/value
        const keyReg = this.compileExpression(member.property, context, emitter, -1);
        if (kind === 'set') {
          emitter.emit(Opcode.SetKeyedProp, obj, keyReg, valueReg, fbIdx);
        } else {
          const opcode =
            kind === 'get'
              ? Opcode.GetKeyedProp
              : kind === 'has'
                ? Opcode.HasKeyedProp
                : Opcode.DelKeyedProp;
          emitter.emit(opcode, destReg, obj, keyReg, fbIdx);
        }
        context.allocator.freeTemp(keyReg);
        break;

      case 'keyedImm':
        // a = obj, b = int32, c = dest/value
        const immKey = (member.property as Literal).value as number;
        if (kind === 'set') {
          emitter.emit(Opcode.SetKeyedPropImm, obj, immKey | 0, valueReg, fbIdx);
        } else {
          const opcode =
            kind === 'get'
              ? Opcode.GetKeyedPropImm
              : kind === 'has'
                ? Opcode.HasKeyedPropImm
                : Opcode.DelKeyedPropImm;
          emitter.emit(opcode, destReg, obj, immKey | 0, fbIdx);
        }
        break;
    }

    if (objReg === undefined) {
      context.allocator.freeTemp(obj);
    }
  }

  private getNamedKey(member: MemberExpression): string | number {
    if (member.property.type === 'Identifier') return member.property.name;
    if (member.property.type === 'Literal') return member.property.value as any;
    throw new SyntaxError(
      `Unexpected named property at (${member.loc?.start.line}:${member.loc?.start.column})`
    );
  }

  private resolveMemberOpcode(
    member: MemberExpression,
    kind: MemberAccessKind
  ): 'named' | 'keyed' | 'keyedImm' {
    if (!member.computed && member.property.type === 'Identifier') {
      return 'named';
    }
    if (member.computed) {
      if (member.property.type === 'Literal' && typeof member.property.value === 'number') {
        return 'keyedImm';
      }
      if (member.property.type === 'Literal') {
        return 'named';
      }
      return 'keyed';
    }
    throw new SyntaxError(
      `Unexpected property type in non-computed member expression at (${member.loc?.start.line}:${member.loc?.start.column})`
    );
  }

  private compileBinaryExpression(
    expr: BinaryExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    if (targetReg === undefined || targetReg === -1) {
      targetReg = context.allocator.allocTemp();
    }

    if (expr.operator === 'in') {
      return this.compileInExpression(expr, context, emitter, targetReg);
    }

    if (expr.right.type === 'Literal' && Number.isSafeInteger(expr.right.value)) {
      const left = this.compileExpression(expr.left, context, emitter);
      const opcode = this.getBinaryIntOpcode(expr.operator);
      if (opcode !== undefined) {
        emitter.emit(opcode, targetReg, left, expr.right.value as number);
        context.allocator.freeTemp(left);
        return targetReg;
      }
    }

    if (expr.right.type === 'Literal') {
      const left = this.compileExpression(expr.left, context, emitter);
      const opcode = this.getBinaryConstOpcode(expr.operator);

      if (opcode !== undefined) {
        const constIndex = this.addConstant(expr.right.value);
        emitter.emit(opcode, targetReg, left, constIndex);
        context.allocator.freeTemp(left);
        return targetReg;
      }

      const right = this.compileExpression(expr.right, context, emitter);
      emitter.emit(this.getBinaryOpcode(expr.operator), targetReg, left, right);
      context.allocator.freeTemp(left);
      context.allocator.freeTemp(right);
      return targetReg;
    }

    const left = this.compileExpression(expr.left, context, emitter);
    const right = this.compileExpression(expr.right, context, emitter);
    emitter.emit(this.getBinaryOpcode(expr.operator), targetReg, left, right);

    context.allocator.freeTemp(left);
    context.allocator.freeTemp(right);

    return targetReg;
  }

  private compileInExpression(
    expr: BinaryExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const dest =
      targetReg !== undefined && targetReg !== -1 ? targetReg : context.allocator.allocTemp();

    const objReg = this.compileExpression(expr.right, context, emitter, -1);

    let keyReg: number;
    if (expr.left.type === 'Literal' && typeof expr.left.value === 'string') {
      const constIndex = this.addConstant(expr.left.value);
      const fbIdx = emitter.allocFeedback();
      emitter.emit(Opcode.HasNamedProp, dest, objReg, constIndex, fbIdx);
      context.allocator.freeTemp(objReg);
      return dest;
    }

    if (expr.left.type === 'Literal' && typeof expr.left.value === 'number') {
      const fbIdx = emitter.allocFeedback();
      emitter.emit(Opcode.HasKeyedPropImm, dest, objReg, expr.left.value | 0, fbIdx);
      context.allocator.freeTemp(objReg);
      return dest;
    }

    keyReg = this.compileExpression(expr.left, context, emitter, -1);
    const fbIdx = emitter.allocFeedback();
    emitter.emit(Opcode.HasKeyedProp, dest, objReg, keyReg, fbIdx);
    context.allocator.freeTemp(keyReg);
    context.allocator.freeTemp(objReg);
    return dest;
  }

  private getBinaryOpcode(operator: string): Opcode {
    switch (operator) {
      case '+':
        return Opcode.Add;
      case '-':
        return Opcode.Sub;
      case '*':
        return Opcode.Mul;
      case '/':
        return Opcode.Div;
      case '%':
        return Opcode.Mod;
      case '**':
        return Opcode.Pow;
      case '&':
        return Opcode.And;
      case '|':
        return Opcode.Or;
      case '^':
        return Opcode.Xor;
      case '<<':
        return Opcode.Shl;
      case '>>':
        return Opcode.Shr;
      case '>>>':
        return Opcode.Ushr;
      case '==':
        return Opcode.Eq;
      case '!=':
        return Opcode.Neq;
      case '===':
        return Opcode.Eqs;
      case '!==':
        return Opcode.Neqs;
      case '<':
        return Opcode.Lt;
      case '<=':
        return Opcode.Le;
      case '>':
        return Opcode.Gt;
      case '>=':
        return Opcode.Ge;
      case 'instanceof':
        return Opcode.Instanceof;
      default:
        throw new Error(`Unknown binary operator: ${operator}`);
    }
  }

  private getBinaryConstOpcode(operator: string): Opcode | undefined {
    switch (operator) {
      case '+':
        return Opcode.Addk;
      case '-':
        return Opcode.Subk;
      case '*':
        return Opcode.Mulk;
      case '/':
        return Opcode.Divk;
      case '%':
        return Opcode.Modk;
      case '**':
        return Opcode.Powk;
      case '&':
        return Opcode.Andk;
      case '|':
        return Opcode.Ork;
      case '^':
        return Opcode.Xork;
      case '<<':
        return Opcode.Shlk;
      case '>>':
        return Opcode.Shrk;
      case '>>>':
        return Opcode.Ushrk;
      case '===':
        return Opcode.Eqsk;
      case '!==':
        return Opcode.Neqsk;
      case '==':
        return Opcode.Eqk;
      case '!=':
        return Opcode.Neqk;
      case '<':
        return Opcode.Ltk;
      case '<=':
        return Opcode.Lek;
      case '>':
        return Opcode.Gtk;
      case '>=':
        return Opcode.Gek;
      default:
        return undefined;
    }
  }

  private getBinaryIntOpcode(operator: string): Opcode | undefined {
    switch (operator) {
      case '+':
        return Opcode.Addi;
      case '-':
        return Opcode.Subi;
      case '*':
        return Opcode.Muli;
      case '/':
        return Opcode.Divi;
      case '%':
        return Opcode.Modi;
      case '**':
        return Opcode.Powi;
      case '&':
        return Opcode.Andi;
      case '|':
        return Opcode.Ori;
      case '^':
        return Opcode.Xori;
      case '<<':
        return Opcode.Shli;
      case '>>':
        return Opcode.Shri;
      case '>>>':
        return Opcode.Ushri;
      case '==':
        return Opcode.Eqi;
      case '!=':
        return Opcode.Neqi;
      case '===':
        return Opcode.Eqsi;
      case '!==':
        return Opcode.Neqsi;
      case '<':
        return Opcode.Lti;
      case '<=':
        return Opcode.Lei;
      case '>':
        return Opcode.Gti;
      case '>=':
        return Opcode.Gei;
      default:
        return undefined;
    }
  }

  private compileLogicalExpression(
    expr: LogicalExpression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    const dest = context.allocator.allocTemp();
    const endLabel = emitter.nextLabel('logical_end');

    const left = this.compileExpression(expr.left, context, emitter);
    emitter.emit(Opcode.Mov, dest, left, 0);

    switch (expr.operator) {
      case '&&':
        emitter.emitJump(Opcode.JumpIfFalse, endLabel, left);
        break;
      case '||':
        emitter.emitJump(Opcode.JumpIfTrue, endLabel, left);
        break;
      case '??':
        emitter.emitJump(Opcode.JumpNullish, endLabel, left);
        break;
    }

    const right = this.compileExpression(expr.right, context, emitter);
    emitter.emit(Opcode.Mov, dest, right, 0);

    context.allocator.freeTemp(left);
    context.allocator.freeTemp(right);

    emitter.createLabel(endLabel);

    return dest;
  }

  private compileUnaryExpression(
    expr: UnaryExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const dest =
      targetReg !== undefined && targetReg !== -1 ? targetReg : context.allocator.allocTemp();

    if (expr.operator === 'delete') {
      return this.compileDeleteExpression(expr.argument, dest, context, emitter);
    }

    const argument = this.compileExpression(expr.argument, context, emitter);
    switch (expr.operator) {
      case '-':
        emitter.emit(Opcode.Neg, dest, argument);
        break;
      case '+':
        emitter.emit(Opcode.Plus, dest, argument);
        break;
      case '!':
        emitter.emit(Opcode.Not, dest, argument);
        break;
      case '~':
        emitter.emit(Opcode.Bnot, dest, argument);
        break;
      case 'typeof':
        emitter.emit(Opcode.TypeOf, dest, argument);
        break;
      default:
        throw new Error(`Unknown unary operator: ${expr.operator}`);
    }
    context.allocator.freeTemp(argument);
    return dest;
  }

  private compileDeleteExpression(
    argument: Expression,
    dest: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    if (argument.type === 'MemberExpression') {
      const member = argument;

      if (member.optional) {
        const skipLabel = emitter.nextLabel('opt_skip');
        const endLabel = emitter.nextLabel('opt_end');
        const objReg = this.compileMemberObject(member, context, emitter);
        emitter.emitJump(Opcode.JumpIfNullish, skipLabel, objReg);
        this.emitMemberAccess(member, 'del', dest, 0, context, emitter, objReg);
        context.allocator.freeTemp(objReg);
        emitter.emitJump(Opcode.Jump, endLabel);
        emitter.createLabel(skipLabel);
        emitter.emit(Opcode.LoadUndef, dest);
        emitter.createLabel(endLabel);
      } else {
        this.emitMemberAccess(member, 'del', dest, 0, context, emitter);
      }
      return dest;
    }

    emitter.emit(Opcode.LoadBool, dest, 0);
    return dest;
  }

  private compileMemberObject(
    member: MemberExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    objArg?: number
  ): number {
    if (member.object.type === 'ThisExpression') return context.allocator.getThisReg();
    if (member.object.type === 'Super') return context.allocator.getSuperReg();
    if (member.object.type === 'Static') return context.allocator.getStaticReg();
    return this.compileExpression(member.object, context, emitter, objArg);
  }

  private emitOptionalMemberAccess(
    member: MemberExpression,
    kind: MemberAccessKind,
    dest: number,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const skipLabel = emitter.nextLabel('opt_skip');
    const endLabel = emitter.nextLabel('opt_end');

    const objReg = this.compileMemberObject(member, context, emitter);
    emitter.emitJump(Opcode.JumpIfNullish, skipLabel, objReg);
    this.emitMemberAccess(member, kind, dest, valueReg, context, emitter, objReg);
    context.allocator.freeTemp(objReg);

    if (kind === 'get') {
      emitter.emitJump(Opcode.Jump, endLabel);
      emitter.createLabel(skipLabel);
      emitter.emit(Opcode.LoadUndef, dest);
      emitter.createLabel(endLabel);
    } else {
      emitter.createLabel(skipLabel);
      emitter.createLabel(endLabel);
    }
  }

  private compileCallExpression(
    expr: SimpleCallExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    switch (expr.callee.type) {
      case 'MemberExpression':
        return this.compileMethodCallExpression(expr, context, emitter, targetReg);
      case 'Super':
        return this.compileSuperCallExpression(expr, context, emitter);
      default:
        const calleeReg = this.compileExpression(expr.callee, context, emitter);

        emitter.addSourceMapEntry(
          'call',
          (expr.callee as Identifier).name ?? (expr.callee as Literal).value ?? '<anonymous>',
          expr.callee.loc?.start?.line || 0,
          expr.callee.loc?.start?.column || 0
        );

        const nargs = expr.arguments.length;

        const skipLabel = expr.optional ? emitter.nextLabel('opt_skip') : null;
        const endLabel = expr.optional ? emitter.nextLabel('opt_end') : null;

        if (expr.optional) {
          emitter.emitJump(Opcode.JumpIfNullish, skipLabel!, calleeReg);
        }

        let block = 0;

        if (targetReg !== undefined && targetReg !== -1) {
          block = context.allocator.allocCallBlockAt(targetReg, nargs + 1);
        } else {
          block = context.allocator.allocCallBlock(nargs + 1);
        }

        const hasSpreadElement = expr.arguments.some((a) => a.type === 'SpreadElement');
        for (let i = 0; i < nargs; i++) {
          const arg = expr.arguments[i];
          let argReg: number;

          const blockArg = block + i + 1;
          if (arg.type === 'SpreadElement') {
            argReg = this.compileExpression(arg.argument, context, emitter, blockArg);
            this.emitSpreadArgument(argReg, context, emitter);
          } else {
            argReg = this.compileExpression(arg, context, emitter, blockArg);
          }
          if (blockArg != argReg) {
            emitter.emit(Opcode.Mov, blockArg, argReg, 0);
            context.allocator.freeTemp(argReg);
          }
        }

        if (hasSpreadElement) {
          emitter.emit(Opcode.CallWithSpread, block, calleeReg, nargs);
        } else {
          emitter.emit(nargs === 1 ? Opcode.Call1 : Opcode.Call, block, calleeReg, nargs);
        }

        if (expr.optional) {
          emitter.emitJump(Opcode.Jump, endLabel!);

          emitter.createLabel(skipLabel!);
          emitter.emit(Opcode.LoadUndef, block, 0, 0);

          emitter.createLabel(endLabel!);
        }

        context.allocator.releaseCallBlock(block + 1, nargs);
        if (targetReg !== undefined && targetReg != -1 && targetReg != block) {
          emitter.emit(Opcode.Mov, targetReg, block);
          context.allocator.freeTemp(block);
        }

        if (targetReg !== undefined && targetReg != -1) {
          return targetReg;
        }
        return block;
    }
    return -1;
  }

  private compileMethodCallExpression(
    expr: CallExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const member = expr.callee as MemberExpression;
    const nargs = expr.arguments.length;

    const isSuperCall = member.object.type === 'Super';

    let block = 0;
    if (targetReg !== undefined && targetReg !== -1) {
      block = context.allocator.allocCallBlockAt(targetReg, nargs + 2);
    } else {
      block = context.allocator.allocCallBlock(nargs + 2);
    }

    for (let i = 0; i < nargs; i++) {
      const arg = expr.arguments[i];

      let argReg: number;

      const blockReg = block + i + 1;
      if (arg.type === 'SpreadElement') {
        argReg = this.compileExpression(arg.argument, context, emitter, blockReg);
        this.emitSpreadArgument(argReg, context, emitter);
      } else {
        argReg = this.compileExpression(arg, context, emitter, blockReg);
      }
      if (argReg !== blockReg) {
        emitter.emit(Opcode.Mov, blockReg, argReg, 0);
        context.allocator.freeTemp(argReg);
      }
    }

    const objArg = block + nargs + 1;
    const protoReg = this.compileMemberObject(member, context, emitter, objArg);
    if (protoReg !== objArg) {
      emitter.emit(Opcode.Mov, objArg, protoReg, 0);
      context.allocator.freeTemp(protoReg);
    }

    let methodKeyReg: number;
    let isComputed = member.computed;

    if (!member.computed && member.property.type === 'Identifier') {
      methodKeyReg = this.addConstant(member.property.name);
    } else if (!member.computed && member.property.type === 'Literal') {
      methodKeyReg = this.addConstant(member.property.value);
    } else {
      methodKeyReg = this.compileExpression(member.property, context, emitter);
      isComputed = true;
    }

    emitter.addSourceMapEntry(
      'call',
      (member.property as Identifier).name ?? (member.property as Literal).value,
      member.property.loc?.start?.line || 0,
      member.property.loc?.start?.column || 0
    );

    const skipLabel = member.optional ? emitter.nextLabel('opt_skip') : null;
    const endLabel = member.optional ? emitter.nextLabel('opt_end') : null;

    if (member.optional) {
      emitter.emitJump(Opcode.JumpIfNullish, skipLabel!, objArg);
    }

    if (isComputed) {
      emitter.emit(
        isSuperCall ? Opcode.CallSuperKeyedMethod : Opcode.CallKeyedMethod,
        block,
        methodKeyReg,
        nargs
      );
    } else {
      emitter.emit(
        isSuperCall ? Opcode.CallSuperNamedMethod : Opcode.CallNamedMethod,
        block,
        methodKeyReg,
        nargs
      );
    }

    if (member.optional) {
      emitter.emitJump(Opcode.Jump, endLabel!);

      emitter.createLabel(skipLabel!);
      emitter.emit(Opcode.LoadUndef, block, 0, 0);

      emitter.createLabel(endLabel!);
    }

    if (targetReg !== undefined && targetReg != -1 && targetReg != block) {
      emitter.emit(Opcode.Mov, targetReg, block);
    }

    context.allocator.releaseCallBlock(block + 1, nargs + 2);
    if (targetReg !== undefined && targetReg != -1) {
      return targetReg;
    }
    return block;
  }

  private compileSuperCallExpression(
    expr: CallExpression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    let superReg: number;
    let thisReg: number;
    if (context.mode === 'static_method' || context.mode === 'static_block') {
      thisReg = context.allocator.getStaticReg();
      superReg = context.allocator.getSuperReg();
    } else {
      thisReg = context.allocator.getThisReg();
      superReg = context.allocator.getSuperReg();
    }

    emitter.addSourceMapEntry(
      'call',
      '<super>',
      expr.callee.loc?.start?.line || 0,
      expr.callee.loc?.start?.column || 0
    );

    const nargs = expr.arguments.length;
    const block = context.allocator.allocCallBlock(nargs + 2);

    for (let i = 0; i < nargs; i++) {
      const arg = expr.arguments[i];

      let argReg: number;

      const blockReg = block + i + 1;
      if (arg.type === 'SpreadElement') {
        argReg = this.compileExpression(arg.argument, context, emitter, blockReg);
        this.emitSpreadArgument(argReg, context, emitter);
      } else {
        argReg = this.compileExpression(arg, context, emitter, blockReg);
      }
      if (argReg !== blockReg) {
        emitter.emit(Opcode.Mov, blockReg, argReg, 0);
        context.allocator.freeTemp(argReg);
      }
    }

    emitter.emit(Opcode.Mov, block + nargs + 1, superReg, 0);

    emitter.emit(Opcode.CallSuper, block, thisReg, nargs);

    context.allocator.freeTemp(superReg);
    context.allocator.releaseCallBlock(block, nargs + 2);

    return block;
  }

  private compileMemberExpression(
    member: MemberExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const dest =
      targetReg !== undefined && targetReg !== -1 ? targetReg : context.allocator.allocTemp();

    if (member.optional) {
      this.emitOptionalMemberAccess(member, 'get', dest, 0, context, emitter);
    } else {
      this.emitMemberAccess(member, 'get', dest, 0, context, emitter);
    }

    return dest;
  }

  private compileAssignmentExpression(
    expr: AssignmentExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const savedInAssignment = context.inAssignment;
    context.inAssignment = true;

    if (expr.operator !== '=' && expr.left.type === 'Identifier') {
      // Fast path: only when the target is a plain local register — writing the
      // result back into it updates the variable. Module cells / upvalues /
      // protected globals are read into a temp register by `compileIdentifier`,
      // so a compound assignment (`i += 1`) written there never reaches the
      // actual binding — those go through `emitAssignment` below.
      const localReg = this.localRegisterOf(expr.left.name, context);

      if (localReg !== undefined) {
        const opcode = this.getBinaryOpcode(expr.operator.slice(0, -1));

        const right = this.compileExpression(expr.right, context, emitter);

        emitter.emit(opcode, localReg, localReg, right);
        context.allocator.freeTemp(right);

        context.inAssignment = savedInAssignment;

        return localReg;
      }
    }

    if (targetReg === undefined || targetReg === -1) {
      targetReg = context.allocator.allocTemp();
    }
    let right = this.compileExpression(expr.right, context, emitter);

    if (expr.operator !== '=') {
      const targetValue = this.compileAssignmentTargetValue(expr.left, context, emitter);
      const computedRight = context.allocator.allocTemp();
      const opcode = this.getBinaryOpcode(expr.operator.slice(0, -1));

      emitter.emit(opcode, computedRight, targetValue, right);
      context.allocator.freeTemp(targetValue);
      context.allocator.freeTemp(right);
      right = computedRight;
    }

    this.emitAssignment(expr.left, right, context, emitter);
    emitter.emit(Opcode.Mov, targetReg, right, 0);
    context.allocator.freeTemp(right);

    context.inAssignment = savedInAssignment;
    return targetReg;
  }

  /**
   * Local register for `name` if it resolves to a plain register (mirrors the
   * precedence in `compileIdentifier`).
   *
   * Returns `undefined` for module cells, captured locals/vars and protected
   * globals — `compileIdentifier` reads those into a temp register, so the
   * result of a compound assignment must be stored via `emitAssignment`.
   */
  private localRegisterOf(name: string, context: CompileContext): number | undefined {
    if (context.globals) {
      const slot = context.globals.getProtectedSlot(name);
      if (slot !== undefined && slot !== -1) return undefined;
    }

    if (
      context.mode === 'module' &&
      context.moduleCells &&
      context.moduleCells.getEntry(name) !== undefined
    ) {
      return undefined;
    }

    if (context.capturedLocals.get(name) !== undefined) return undefined;
    if (context.capturedVars.find((cv) => cv.name === name)) return undefined;

    return context.allocator.getLocalReg(name);
  }

  private compileAssignmentTargetValue(
    target: Pattern | MemberExpression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    if (target.type === 'Identifier') {
      return this.compileIdentifier(target, context, emitter);
    }

    if (target.type === 'MemberExpression') {
      return this.compileMemberExpression(target, context, emitter);
    }

    throw new SyntaxError(
      `Unsupported assignment target at (${target.loc?.start.line}:${target.loc?.start.column})`
    );
  }

  private emitAssignment(
    target: Pattern | MemberExpression,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (target.type === 'Identifier') {
      this.emitAssignmentToIdentifier(target.name, valueReg, context, emitter);
      return;
    }
    if (target.type === 'ArrayPattern' || target.type === 'ObjectPattern') {
      if (target.type === 'ArrayPattern') {
        this.compileArrayDestructuring(target, valueReg, context, emitter);
      } else {
        this.compileObjectDestructuring(target, valueReg, context, emitter);
      }
      return;
    }

    if (target.type === 'MemberExpression') {
      const member = target;
      const objReg = this.compileExpression(member.object, context, emitter);

      if (!member.computed && member.property.type === 'Identifier') {
        const constIndex = this.addConstant(member.property.name);
        const fbIdx = emitter.allocFeedback();
        emitter.emit(Opcode.SetNamedProp, objReg, constIndex, valueReg, fbIdx);
      } else {
        if (member.property.type === 'Literal' && typeof member.property.value === 'number') {
          const fbIdx = emitter.allocFeedback();
          emitter.emit(Opcode.SetKeyedPropImm, objReg, member.property.value | 0, valueReg, fbIdx);
        } else if (member.property.type === 'Literal') {
          const constIndex = this.addConstant(member.property.value);
          const fbIdx = emitter.allocFeedback();
          emitter.emit(Opcode.SetNamedProp, objReg, constIndex, valueReg, fbIdx);
        } else {
          const indexReg = this.compileExpression(member.property, context, emitter);
          const fbIdx = emitter.allocFeedback();
          emitter.emit(Opcode.SetKeyedProp, objReg, indexReg, valueReg, fbIdx);
          context.allocator.freeTemp(indexReg);
        }
      }

      context.allocator.freeTemp(objReg);
      return;
    }

    throw new SyntaxError(
      `Unsupported assignment target at (${target.loc?.start.line}:${target.loc?.start.column})`
    );
  }

  private emitAssignmentToIdentifier(
    name: string,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (context.globals && context.globals.isProtected(name)) {
      throw new ReferenceError(`'${name}' cannot be assigned`);
    }

    if (
      context.mode === 'module' &&
      this.tryEmitModuleCellWrite(name, valueReg, context, emitter)
    ) {
      return;
    }

    const capturedLocal = context.capturedLocals.get(name);
    if (capturedLocal) {
      if (!capturedLocal.mutable) {
        throw new TypeError(`Assignment to constant variable '${name}'`);
      }
      emitter.emit(Opcode.SetUpval, capturedLocal.idx, valueReg, 0);
      return;
    }

    // 2. upvalue
    const capturedVar = context.capturedVars.find((cv) => cv.name === name);
    if (capturedVar) {
      if (!capturedVar.mutable) {
        throw new TypeError(`Assignment to constant variable '${name}'`);
      }
      emitter.emit(Opcode.SetUpval, capturedVar.localIndex, valueReg, 0);
      return;
    }

    const info = context.allocator.getLocalInfo(name);
    if (info !== undefined) {
      if (info.isConst) {
        throw new TypeError(`Assignment to constant '${name}'`);
      }
      if (info.index !== valueReg) {
        emitter.emit(Opcode.Mov, info.index, valueReg, 0);
      }
      return;
    }

    // Locals and captures shadow module-level bindings (see compileIdentifier).
    if (this.tryEmitModuleCellWrite(name, valueReg, context, emitter)) {
      return;
    }

    if (context.mode === 'method' && context.classContext?.hasField(name)) {
      const thisReg = context.allocator.getThisReg();
      const constIndex = this.addConstant(name);
      const fbIdx = emitter.allocFeedback();
      emitter.emit(Opcode.SetNamedProp, thisReg, constIndex, valueReg, fbIdx);
      return;
    }

    if (context.globals && context.globals.has(name)) {
      throw new TypeError(`'${name}' is a global and cannot be assigned`);
    }

    throw new ReferenceError(`${name} is not defined`);
  }

  private compileUpdateExpression(
    expr: UpdateExpression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    const op = expr.operator === '++' ? Opcode.Inc : Opcode.Dec;

    if (expr.argument.type === 'Identifier') {
      const name = expr.argument.name;

      const currentValue = this.compileIdentifier(expr.argument, context, emitter);

      if (expr.prefix) {
        emitter.emit(op, currentValue, currentValue, 0);

        this.emitAssignmentToIdentifier(name, currentValue, context, emitter);

        return currentValue;
      } else {
        if (context.inAssignment) {
          const dest = context.allocator.allocTemp();
          emitter.emit(Opcode.Mov, dest, currentValue, 0);

          emitter.emit(op, currentValue, currentValue, 0);

          this.emitAssignmentToIdentifier(name, currentValue, context, emitter);

          return dest;
        } else {
          emitter.emit(op, currentValue, currentValue, 0);
          this.emitAssignmentToIdentifier(name, currentValue, context, emitter);
          return currentValue;
        }
      }
    }

    if (expr.argument.type === 'MemberExpression') {
      const member = expr.argument;

      let objReg: number;
      if (member.object.type === 'ThisExpression') {
        objReg = context.allocator.getThisReg();
      } else if (member.object.type === 'Super') {
        objReg = context.allocator.getSuperReg();
      } else if (member.object.type === 'Static') {
        objReg = context.allocator.getStaticReg();
      } else {
        objReg = this.compileExpression(member.object, context, emitter);
      }

      let keyReg: number;
      let isComputed = false;
      let isConst = false;

      if (!member.computed && member.property.type === 'Identifier') {
        keyReg = this.addConstant(member.property.name);
      } else {
        isComputed = true;
        if (member.property.type === 'Literal') {
          keyReg = Number(member.property.value);
          isConst = true;
        } else {
          keyReg = this.compileExpression(member.property, context, emitter);
        }
      }

      const currentValue = context.allocator.allocTemp();
      const fbIdx = emitter.allocFeedback();
      if (isComputed) {
        emitter.emit(
          isConst ? Opcode.GetKeyedPropImm : Opcode.GetKeyedProp,
          currentValue,
          objReg,
          keyReg,
          fbIdx
        );
      } else {
        emitter.emit(Opcode.GetNamedProp, currentValue, objReg, keyReg, fbIdx);
      }

      if (expr.prefix) {
        const newValue = context.allocator.allocTemp();
        const fbIdx = emitter.allocFeedback();
        emitter.emit(op, newValue, currentValue, 0);

        if (isComputed) {
          emitter.emit(
            isConst ? Opcode.SetKeyedPropImm : Opcode.SetKeyedProp,
            objReg,
            keyReg,
            newValue,
            fbIdx
          );
        } else {
          emitter.emit(Opcode.SetNamedProp, objReg, keyReg, newValue, fbIdx);
        }

        context.allocator.freeTemp(currentValue);
        return newValue;
      } else {
        const fbIdx = emitter.allocFeedback();
        const dest = context.allocator.allocTemp();
        emitter.emit(Opcode.Mov, dest, currentValue, 0);

        const newValue = context.allocator.allocTemp();
        emitter.emit(op, newValue, currentValue, 0);

        if (isComputed) {
          emitter.emit(
            isConst ? Opcode.SetKeyedPropImm : Opcode.SetKeyedProp,
            objReg,
            keyReg,
            newValue,
            fbIdx
          );
        } else {
          emitter.emit(Opcode.SetNamedProp, objReg, keyReg, newValue, fbIdx);
        }

        context.allocator.freeTemp(newValue);
        context.allocator.freeTemp(currentValue);
        return dest;
      }
    }

    throw new SyntaxError(
      `Unsupported update target at (${expr.loc?.start.line}:${expr.loc?.start.column})`
    );
  }

  private compileConditionalExpression(
    expr: ConditionalExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const dest = targetReg ?? context.allocator.allocTemp();

    const elseLabel = emitter.nextLabel('cond_else');
    const endLabel = emitter.nextLabel('cond_end');

    const testReg = this.compileExpression(expr.test, context, emitter);
    emitter.emitJump(Opcode.JumpIfFalse, elseLabel, testReg);
    context.allocator.freeTemp(testReg);

    const consequentReg = this.compileExpression(expr.consequent, context, emitter);
    emitter.emit(Opcode.Mov, dest, consequentReg, 0);
    context.allocator.freeTemp(consequentReg);

    emitter.emitJump(Opcode.Jump, endLabel);

    emitter.createLabel(elseLabel);
    const alternateReg = this.compileExpression(expr.alternate, context, emitter);
    emitter.emit(Opcode.Mov, dest, alternateReg, 0);
    context.allocator.freeTemp(alternateReg);

    emitter.createLabel(endLabel);

    return dest;
  }

  private compileArrayExpression(
    expr: ArrayExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const nargs = expr.elements.length;
    let block = 0;

    if (targetReg !== undefined && targetReg !== -1) {
      block = context.allocator.allocCallBlockAt(targetReg, nargs + 1);
    } else {
      block = context.allocator.allocCallBlock(nargs + 1);
    }

    for (let i = 0; i < nargs; i++) {
      const element = expr.elements[i];

      let argReg: number;
      const blockArg = block + i + 1;

      if (element === null) {
        emitter.emit(Opcode.LoadHole, blockArg);
      } else {
        switch (element.type) {
          case 'SpreadElement':
            argReg = this.compileExpression(element.argument, context, emitter, -1);
            this.emitCheckIterable(argReg, context, emitter);
            emitter.emit(Opcode.SpreadArray, blockArg, argReg);
            context.allocator.freeTemp(argReg);
            break;
          default:
            argReg = this.compileExpression(element, context, emitter, blockArg);
            if (blockArg != argReg) {
              emitter.emit(Opcode.Mov, blockArg, argReg);
              context.allocator.freeTemp(argReg);
            }
            break;
        }
      }
    }

    emitter.emit(Opcode.NewArray, block, block + 1, nargs);
    if (targetReg && targetReg !== -1 && targetReg !== block) {
      emitter.emit(Opcode.Mov, targetReg, block);
    }
    context.allocator.releaseCallBlock(block + 1, nargs + 1);
    if (targetReg !== undefined && targetReg !== -1) {
      return targetReg;
    }

    return block;
  }

  private compileObjectExpression(
    expr: ObjectExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    if (targetReg === undefined || targetReg === -1) {
      targetReg = context.allocator.allocTemp();
    }

    const nargs = expr.properties.length * 2;
    let block = 0;

    if (targetReg !== undefined && targetReg !== -1) {
      block = context.allocator.allocCallBlockAt(targetReg, nargs + 1);
    } else {
      block = context.allocator.allocCallBlock(nargs + 1);
    }

    for (let i = 0; i < expr.properties.length; i++) {
      const prop = expr.properties[i];

      const keyArg = block + 1 + i * 2;
      const valueArg = keyArg + 1;

      let keyReg = keyArg;
      let keyName: string | undefined;
      switch (prop.type) {
        case 'SpreadElement':
          const spreadReg = this.compileExpression(prop.argument, context, emitter, -1);
          emitter.emit(Opcode.SpreadObject, keyArg, spreadReg, 0);
          context.allocator.freeTemp(spreadReg);
          break;

        case 'Property':
          if (prop.computed) {
            keyReg = this.compileExpression(prop.key, context, emitter, keyArg);
            if (keyArg !== keyReg) {
              emitter.emit(Opcode.Mov, keyArg, keyReg);
              context.allocator.freeTemp(keyReg);
            }
          } else {
            if (prop.key.type === 'Identifier') {
              keyName = prop.key.name;
              const constIndex = this.addConstant(keyName);
              emitter.emit(Opcode.LoadK, keyArg, constIndex);
            } else if (prop.key.type === 'Literal') {
              keyReg = this.compileLiteral(prop.key, context, emitter, keyArg);
            }

            if (keyReg !== keyArg) {
              emitter.emit(Opcode.Mov, keyArg, keyReg);
            }
          }

          let valueReg = 0;

          if (prop.value.type === 'FunctionExpression') {
            valueReg = this.compileFunctionExpression(
              prop.value,
              context,
              emitter,
              valueArg,
              keyName,
              keyReg
            );
          } else {
            valueReg = this.compileExpression(prop.value as Expression, context, emitter, valueArg);

            if (valueArg !== valueReg) {
              emitter.emit(Opcode.Mov, valueArg, valueReg);
              context.allocator.freeTemp(valueReg);
            }
          }
          break;
      }
    }

    emitter.emit(Opcode.NewObject, block, block + 1, nargs);
    if (targetReg && targetReg !== -1 && targetReg !== block) {
      emitter.emit(Opcode.Mov, targetReg, block);
    }

    context.allocator.releaseCallBlock(block + 1, nargs + 1);
    if (targetReg && targetReg !== -1 && targetReg !== block) {
      return targetReg;
    }
    return block;
  }

  private compileFunctionExpression(
    func: FunctionExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg: number,
    name?: string,
    keyReg?: number
  ): number {
    const childContext = new CompileContext('method', func.params.length, context);
    childContext.isAsync = func.async;

    childContext.allocator.setThisContext(true);
    childContext.allocator.setHomeContext(true);

    const analyzer = new ClosureAnalyzer();
    const capturedLocalsSet = analyzeCapturedLocals(func);
    childContext.capturedLocalsCount = capturedLocalsSet.size;
    let idx = 0;
    for (const [capturedName, mutable] of capturedLocalsSet) {
      childContext.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    const upvalues = analyzer.analyze(func, context);
    for (let i = 0; i < upvalues.length; i++) {
      upvalues[i].localIndex = childContext.capturedLocalsCount + i;
    }
    childContext.capturedVars = upvalues;
    childContext.upvalueCount = childContext.capturedLocalsCount + upvalues.length;

    const childEmitter = new InstructionEmitter();
    childEmitter.addSourceMapEntry(
      'declaration',
      name,
      func.loc!.start.line,
      func.loc!.start.column
    );

    const restIndex = func.params.findIndex((p) => p.type === 'RestElement');
    const hasRest = restIndex > -1;
    this.registerParams(func.params, childContext, childEmitter);

    this.compileStatements(func.body.body, childContext, childEmitter);
    childEmitter.emit(Opcode.ReturnVoid);

    const functionTemplate: FunctionTemplate = {
      name: name,
      keyReg: keyReg ?? -1,
      flags: 0,
      maxRegs: childContext.allocator.getMaxRegs(),
      numParams: func.params.length,
      hasRest,
      restIndex,
      thisReg: childContext.allocator.getThisReg(),
      homeReg: childContext.allocator.getHomeReg(),
      capturedVars: childContext.capturedVars,
      upvalueCount: childContext.upvalueCount,
      capturedLocalsCount: childContext.capturedLocalsCount,
      code: childEmitter.finalize(),
      functions: childContext.functions,
      classes: childContext.classes,
      sourceMap: childEmitter.getSourceMap(),
    };

    const funcIndex = context.addFunction(functionTemplate);

    emitter.emit(Opcode.CreateClosure, targetReg, funcIndex, 1);

    return targetReg;
  }

  private compileArrowFunctionExpression(
    expr: ArrowFunctionExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    name?: string,
    targetReg?: number
  ): number {
    const childContext = new CompileContext('function', expr.params.length, context);
    childContext.isAsync = expr.async;

    const analyzer = new ClosureAnalyzer();
    const capturedLocalsSet = analyzeCapturedLocals(expr);
    childContext.capturedLocalsCount = capturedLocalsSet.size;
    let idx = 0;
    for (const [capturedName, mutable] of capturedLocalsSet) {
      childContext.capturedLocals.set(capturedName, { idx: idx++, mutable });
    }

    const upvalues = analyzer.analyze(expr, context);
    for (let i = 0; i < upvalues.length; i++) {
      upvalues[i].localIndex = childContext.capturedLocalsCount + i;
    }
    childContext.capturedVars = upvalues;
    childContext.upvalueCount = childContext.capturedLocalsCount + upvalues.length;

    if (expr.id?.type === 'Identifier' && expr.id.name) {
      name = expr.id.name;
      targetReg = context.allocator.allocLocal(name, 'const');
    } else {
      targetReg = targetReg ?? context.allocator.allocTemp();
    }

    const childEmitter = new InstructionEmitter();

    childEmitter.addSourceMapEntry(
      'declaration',
      name,
      expr.loc!.start.line,
      expr.loc!.start.column
    );

    const restIndex = expr.params.findIndex((p) => p.type === 'RestElement');
    const hasRest = restIndex > -1;
    this.registerParams(expr.params, childContext, childEmitter);

    if (expr.body.type === 'BlockStatement') {
      this.compileStatements(expr.body.body, childContext, childEmitter);
      childEmitter.emit(Opcode.ReturnVoid);
    } else {
      const returnReg = this.compileExpression(expr.body, childContext, childEmitter);
      childEmitter.emit(Opcode.Return, returnReg, 0, 0);
    }

    const code = childEmitter.finalize();

    const functionTemplate: FunctionTemplate = {
      name,
      flags: 0,
      keyReg: -1,
      maxRegs: childContext.allocator.getMaxRegs(),
      numParams: expr.params.length,
      hasRest,
      restIndex,
      source: context.source,
      sourceMap: childEmitter.getSourceMap(),
      capturedVars: childContext.capturedVars,
      capturedLocalsCount: childContext.capturedLocalsCount,
      upvalueCount: childContext.upvalueCount,
      code,
      functions: childContext.functions,
      classes: childContext.classes,
    };

    const funcIndex = context.addFunction(functionTemplate);
    emitter.emit(Opcode.CreateClosure, targetReg, funcIndex, 0);
    return targetReg;
  }


  private compileSuperExpression(context: CompileContext, emitter: InstructionEmitter): number {
    return context.allocator.getSuperReg();
  }

  private compileTemplateLiteral(
    expr: TemplateLiteral,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    if (targetReg === undefined || targetReg === -1) {
      targetReg = context.allocator.allocTemp();
    }

    if (expr.expressions.length === 0) {
      const constIndex = this.addConstant(expr.quasis[0].value);
      emitter.emit(Opcode.LoadK, targetReg, constIndex, 0);
      return targetReg;
    }

    const templateInfo = expr.quasis.map((q) => q.value);
    const templateIndex = this.addConstant(templateInfo);

    const numExprs = expr.expressions.length;
    const block = context.allocator.allocCallBlockAt(targetReg, numExprs + 1);

    for (let i = 0; i < numExprs; i++) {
      const blockArg = block + 1 + i;
      const exprReg = this.compileExpression(expr.expressions[i], context, emitter, blockArg);
      if (blockArg !== exprReg) {
        emitter.emit(Opcode.Mov, blockArg, exprReg, 0);
        context.allocator.freeTemp(exprReg);
      }
    }

    emitter.emit(Opcode.Template, block, templateIndex, numExprs);
    context.allocator.releaseCallBlock(block + 1, numExprs + 1);
    if (targetReg && targetReg !== -1 && targetReg !== block) {
      emitter.emit(Opcode.Mov, targetReg, block);
      context.allocator.freeTemp(block);
    }
    if (targetReg !== undefined && targetReg !== -1) {
      return targetReg;
    }
    return block;
  }

  private compileNewExpression(
    expr: NewExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    const calleeReg = this.compileExpression(expr.callee, context, emitter);

    const nargs = expr.arguments.length;
    let block = 0;

    if (targetReg !== undefined && targetReg !== -1) {
      block = context.allocator.allocCallBlockAt(targetReg, nargs + 1);
    } else {
      block = context.allocator.allocCallBlock(nargs + 1);
    }

    for (let i = 0; i < nargs; i++) {
      const arg = expr.arguments[i];

      let argReg: number;
      const blockArg = block + i + 1;
      switch (arg.type) {
        case 'SpreadElement':
          argReg = this.compileExpression(arg.argument, context, emitter, blockArg);
          this.emitSpreadArgument(argReg, context, emitter);
          break;
        default:
          argReg = this.compileExpression(arg, context, emitter, targetReg);
          break;
      }

      if (blockArg !== argReg) {
        emitter.emit(Opcode.Mov, blockArg, argReg);
        context.allocator.freeTemp(argReg);
      }
    }

    emitter.emit(Opcode.NewInstance, block, calleeReg, nargs);
    context.allocator.freeTemp(calleeReg);
    context.allocator.releaseCallBlock(block + 1, nargs + 1);

    if (targetReg && targetReg !== -1 && targetReg !== block) {
      emitter.emit(Opcode.Mov, targetReg, block);
      context.allocator.freeTemp(block);
    }
    if (targetReg !== undefined && targetReg !== -1) {
      return targetReg;
    }
    return block;
  }

  private compileSequenceExpression(
    expr: SequenceExpression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    let lastReg = -1;

    for (let i = 0; i < expr.expressions.length; i++) {
      if (lastReg >= 0) {
        context.allocator.freeTemp(lastReg);
      }
      lastReg = this.compileExpression(expr.expressions[i], context, emitter);
    }

    return lastReg;
  }

  private compileAwaitExpression(
    expr: AwaitExpression,
    context: CompileContext,
    emitter: InstructionEmitter,
    targetReg?: number
  ): number {
    if (context.mode !== 'module' && context.isAsync === false) {
      throw new SyntaxError(
        `await is only valid in async functions and the top level bodies of modules`
      );
    }

    if (targetReg === undefined || targetReg === -1) {
      targetReg = context.allocator.allocTemp();
    }

    const argumentReg = this.compileExpression(expr.argument, context, emitter);
    emitter.emit(Opcode.Await, targetReg, argumentReg, 0);
    context.allocator.freeTemp(argumentReg);

    return targetReg;
  }

  private compileImportExpression(
    expr: ImportExpression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    const sourceReg = this.compileExpression(expr.source, context, emitter);
    const dest = context.allocator.allocTemp();

    emitter.emit(Opcode.Import, dest, sourceReg, 0);

    context.allocator.freeTemp(sourceReg);

    return dest;
  }

  private emitSpreadArgument(argReg: number, context: CompileContext, emitter: InstructionEmitter) {
    this.emitCheckIterable(argReg, context, emitter);
    emitter.emit(Opcode.SpreadArray, argReg, argReg);
  }

  private compileDestructuring(
    pattern: Pattern,
    init: Expression,
    context: CompileContext,
    emitter: InstructionEmitter
  ): number {
    const initReg = this.compileExpression(init, context, emitter);

    switch (pattern.type) {
      case 'ObjectPattern':
        this.compileObjectDestructuring(pattern, initReg, context, emitter);
        break;

      case 'ArrayPattern':
        this.compileArrayDestructuring(pattern, initReg, context, emitter);
        break;

      // case 'RestElement':
      //   switch (pattern.argument.type) {
      //     case 'Identifier':
      //       const localReg = context.allocator.allocLocal(pattern.argument.name);
      //       emitter.emit(Opcode.Mov, localReg, initReg, 0);
      //       break;

      //     case 'MemberExpression':
      //       break;

      //     case 'ObjectPattern':
      //       break;
      //   }
      //   break;

      // case 'AssignmentPattern':
      //   switch (pattern.left.type) {
      //     case 'Identifier':
      //       const localReg = context.allocator.allocLocal(pattern.left.name);
      //       emitter.emit(Opcode.Mov, localReg, initReg, 0);
      //       this.emitDefaultCheck(emitter, context, localReg, pattern.right);
      //       break;

      //     case 'ArrayPattern':
      //       // const valueReg = pattern.right
      //       // this.emitAssignment(prop.argument, block, context, emitter)
      //       break;

      //     case 'ObjectPattern':
      //       break;

      //     default:
      //       throw new SyntaxError(`Invalid destructuring assignment target at (${pattern.loc?.start.line}:${pattern.loc?.start.column})`)
      //   }
      //   break;
    }

    return initReg;
  }

  private compileArrayDestructuring(
    pattern: ArrayPattern,
    initReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const symIndex = this.addConstant(Symbol.iterator);
    const symReg = context.allocator.allocTemp();
    emitter.emit(Opcode.LoadK, symReg, symIndex);

    const iterBlock = context.allocator.allocCallBlock(2);
    emitter.emit(Opcode.Mov, iterBlock + 1, initReg, 0);
    const fbIdxIter = emitter.allocFeedback();
    emitter.emit(Opcode.CallKeyedMethod, iterBlock, symReg, 0, fbIdxIter);
    const iteratorReg = context.allocator.allocTemp();
    emitter.emit(Opcode.Mov, iteratorReg, iterBlock, 0);
    context.allocator.releaseCallBlock(iterBlock, 2);
    context.allocator.freeTemp(symReg);

    const nextIndex = this.addConstant('next');
    const valueIndex = this.addConstant('value');

    for (let i = 0; i < pattern.elements.length; i++) {
      const element = pattern.elements[i];
      if (!element) continue;

      if (element.type === 'RestElement') {
        const restReg = this.compileRestElement(
          context,
          emitter,
          iteratorReg,
          nextIndex,
          valueIndex
        );
        this.emitAssignmentPattern(element.argument, restReg, context, emitter);
        context.allocator.freeTemp(restReg);
        continue;
      }

      const resultBlock = context.allocator.allocCallBlock(2);
      emitter.emit(Opcode.Mov, resultBlock + 1, iteratorReg, 0);
      const fbIdxNext = emitter.allocFeedback();
      emitter.emit(Opcode.CallNamedMethod, resultBlock, nextIndex, 0, fbIdxNext);
      const resultReg = resultBlock;

      const valueReg = context.allocator.allocTemp();
      const fbIdxValue = emitter.allocFeedback();
      emitter.emit(Opcode.GetNamedProp, valueReg, resultReg, valueIndex, fbIdxValue);

      if (element.type === 'Identifier') {
        this.emitAssignmentPattern(element, valueReg, context, emitter);
      } else if (element.type === 'AssignmentPattern') {
        this.emitDefaultCheckCells(emitter, context, valueReg, element);
      } else if (element.type === 'ArrayPattern') {
        this.compileArrayDestructuring(element, valueReg, context, emitter);
      } else if (element.type === 'ObjectPattern') {
        this.compileObjectDestructuring(element, valueReg, context, emitter);
      }

      context.allocator.freeTemp(valueReg);
      context.allocator.releaseCallBlock(resultBlock, 2);
    }

    context.allocator.freeTemp(iteratorReg);
  }

  private compileRestElement(
    context: CompileContext,
    emitter: InstructionEmitter,
    iteratorReg: number,
    nextIndex: number,
    valueIndex: number
  ): number {
    const arrBlock = context.allocator.allocCallBlock(1);
    emitter.emit(Opcode.NewArray, arrBlock, arrBlock + 1, 0);
    const arrReg = context.allocator.allocTemp();
    emitter.emit(Opcode.Mov, arrReg, arrBlock, 0);
    context.allocator.releaseCallBlock(arrBlock, 1);

    const startLabel = emitter.nextLabel('rest_start');
    const endLabel = emitter.nextLabel('rest_end');

    emitter.createLabel(startLabel);
    emitter.emit(Opcode.Loop);

    const resultBlock = context.allocator.allocCallBlock(2);
    emitter.emit(Opcode.Mov, resultBlock + 1, iteratorReg, 0);
    const fbIdxNext = emitter.allocFeedback();
    emitter.emit(Opcode.CallNamedMethod, resultBlock, nextIndex, 0, fbIdxNext);

    const doneReg = context.allocator.allocTemp();
    const doneIndex = this.addConstant('done');
    const fbIdxDone = emitter.allocFeedback();
    emitter.emit(Opcode.GetNamedProp, doneReg, resultBlock, doneIndex, fbIdxDone);
    emitter.emitJump(Opcode.JumpIfTrue, endLabel, doneReg);

    const valueReg = context.allocator.allocTemp();
    const fbIdxValue = emitter.allocFeedback();
    emitter.emit(Opcode.GetNamedProp, valueReg, resultBlock, valueIndex, fbIdxValue);

    const pushIndex = this.addConstant('push');
    const pushBlock = context.allocator.allocCallBlock(3);
    emitter.emit(Opcode.Mov, pushBlock + 1, valueReg, 0);
    emitter.emit(Opcode.Mov, pushBlock + 2, arrReg, 0);
    const fbIdxPush = emitter.allocFeedback();
    emitter.emit(Opcode.CallNamedMethod, pushBlock, pushIndex, 1, fbIdxPush);

    context.allocator.releaseCallBlock(pushBlock, 3);
    context.allocator.freeTemp(valueReg);
    context.allocator.freeTemp(doneReg);
    context.allocator.releaseCallBlock(resultBlock, 2);

    emitter.emitJump(Opcode.Jump, startLabel);
    emitter.createLabel(endLabel);

    return arrReg;
  }

  private compileObjectDestructuring(
    pattern: ObjectPattern,
    initReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    const extractedKeys: string[] = [];

    const keyRegs = new Map<number, number>();
    const propsRegs = new Map<number, number>();

    const nargs = pattern.properties.length;

    for (let i = 0; i < nargs; i++) {
      const prop = pattern.properties[i];

      switch (prop.type) {
        case 'RestElement':
          if (i !== pattern.properties.length - 1) {
            throw new SyntaxError(
              `Rest element must be last element (${prop.loc?.start.line}:${prop.loc?.start.column})`
            );
          }

          const block = context.allocator.allocCallBlock(nargs + 2);
          for (let j = 0; j < i; j++) {
            const srcReg: number | undefined = keyRegs.get(j);
            if (srcReg !== undefined) {
              emitter.emit(Opcode.Mov, block + j + 1, srcReg);
            }

            const constIdx = propsRegs.get(j);
            if (constIdx !== undefined) {
              emitter.emit(Opcode.LoadK, block + j + 1, constIdx);
            }
          }

          emitter.emit(Opcode.Mov, block + i + 2, initReg, 0);
          emitter.emit(Opcode.NewObjectWithoutProp, block, block + 1, i);

          this.reservePatternRegisters(prop.argument, context, 'let');

          this.emitAssignmentPattern(prop.argument, block, context, emitter);
          break;

        case 'Property':
          if (prop.computed) {
            const keyReg = this.compileExpression(prop.key, context, emitter, -1);
            const propReg = context.allocator.allocTemp();
            const fbIdx = emitter.allocFeedback();
            emitter.emit(Opcode.GetKeyedProp, propReg, initReg, keyReg, fbIdx);
            keyRegs.set(i, keyReg);

            if (prop.value.type === 'Identifier') {
              this.emitAssignmentPattern(prop.value, propReg, context, emitter);
            } else if (prop.value.type === 'AssignmentPattern') {
              this.emitDefaultCheckCells(emitter, context, propReg, prop.value);
            } else if (prop.value.type === 'ObjectPattern') {
              this.compileObjectDestructuring(prop.value, propReg, context, emitter);
            } else if (prop.value.type === 'ArrayPattern') {
              this.emitCheckIterable(propReg, context, emitter);
              this.compileArrayDestructuring(prop.value, propReg, context, emitter);
            }

            context.allocator.freeTemp(propReg);
            context.allocator.freeTemp(keyReg);
            continue;
          }

          let keyName: string;
          if (prop.key.type === 'Identifier') {
            keyName = prop.key.name;
          } else if (prop.key.type === 'Literal') {
            keyName = String(prop.key.value);
          } else {
            continue;
          }

          if (extractedKeys.includes(keyName)) {
            throw new SyntaxError(`Duplicate key '${keyName}' in object pattern`);
          }
          extractedKeys.push(keyName);

          const constIndex = this.addConstant(keyName);
          const propReg = context.allocator.allocTemp();
          const fbIdx = emitter.allocFeedback();
          emitter.emit(Opcode.GetNamedProp, propReg, initReg, constIndex, fbIdx);

          propsRegs.set(i, constIndex);

          if (prop.value.type === 'Identifier') {
            this.emitAssignmentPattern(prop.value, propReg, context, emitter);
          } else if (prop.value.type === 'AssignmentPattern') {
            this.emitDefaultCheckCells(emitter, context, propReg, prop.value);
          } else if (prop.value.type === 'ObjectPattern') {
            this.compileObjectDestructuring(prop.value, propReg, context, emitter);
          } else if (prop.value.type === 'ArrayPattern') {
            this.emitCheckIterable(propReg, context, emitter);
            this.compileArrayDestructuring(prop.value, propReg, context, emitter);
          }

          context.allocator.freeTemp(propReg);
          break;
      }
    }
  }

  emitCheckIterable(reg: number, context: CompileContext, emitter: InstructionEmitter) {
    emitter.emit(Opcode.CheckIterable, reg);
  }

  private emitDefaultCheckCells(
    emitter: InstructionEmitter,
    context: CompileContext,
    propReg: number,
    pattern: AssignmentPattern
  ): void {
    const hasValueReg = context.allocator.allocTemp();
    emitter.emit(Opcode.LoadUndef, hasValueReg, 0, 0);
    emitter.emit(Opcode.Neq, hasValueReg, propReg, hasValueReg);

    const skipLabel = emitter.nextLabel('default_skip');
    emitter.emitJump(Opcode.JumpIfTrue, skipLabel, hasValueReg);

    const defaultReg = this.compileExpression(pattern.right, context, emitter);
    emitter.emit(Opcode.Mov, propReg, defaultReg);
    context.allocator.freeTemp(defaultReg);

    emitter.createLabel(skipLabel);
    context.allocator.freeTemp(hasValueReg);

    switch (pattern.left.type) {
      case 'Identifier':
        this.emitAssignmentPattern(pattern.left, propReg, context, emitter);
        break;

      case 'ObjectPattern':
        this.compileObjectDestructuring(pattern.left, propReg, context, emitter);
        break;

      case 'ArrayPattern':
        this.emitCheckIterable(propReg, context, emitter);

        this.compileArrayDestructuring(pattern.left, propReg, context, emitter);
        break;
    }
  }

  private emitDefaultCheck(
    emitter: InstructionEmitter,
    context: CompileContext,
    targetReg: number,
    pattern: AssignmentPattern
  ): void {
    const hasValueReg = context.allocator.allocTemp();
    emitter.emit(Opcode.LoadUndef, hasValueReg, 0, 0);
    emitter.emit(Opcode.Neq, hasValueReg, targetReg, hasValueReg);

    const skipLabel = emitter.nextLabel('default_skip');
    emitter.emitJump(Opcode.JumpIfTrue, skipLabel, hasValueReg);

    const defaultReg = this.compileExpression(pattern.right, context, emitter);
    emitter.emit(Opcode.Mov, targetReg, defaultReg, 0);
    context.allocator.freeTemp(defaultReg);

    emitter.createLabel(skipLabel);
    context.allocator.freeTemp(hasValueReg);

    switch (pattern.left.type) {
      case 'Identifier':
        this.emitAssignmentPattern(pattern.left, targetReg, context, emitter);
        break;

      case 'ObjectPattern':
        this.compileObjectDestructuring(pattern.left, targetReg, context, emitter);
        break;

      case 'ArrayPattern':
        this.emitCheckIterable(targetReg, context, emitter);

        this.compileArrayDestructuring(pattern.left, targetReg, context, emitter);
        break;
    }
  }

  private registerParams(
    params: Pattern[],
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      this.registerParamPattern(param, i, context, emitter);
    }

    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      this.compileParamPattern(param, i, context, emitter);
    }
  }

  private registerParamPattern(
    param: Pattern,
    index: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    switch (param.type) {
      case 'Identifier':
        context.allocator.registerParam(param.name, index);
        break;

      case 'AssignmentPattern':
        // (a = 5) => {}
        if (param.left.type === 'Identifier') {
          context.allocator.registerParam(param.left.name, index);
        } else {
          this.registerParamPattern(param.left, index, context, emitter);
        }
        break;

      case 'RestElement':
        // (...args) => {}
        if (param.argument.type === 'Identifier') {
          context.allocator.registerParam(param.argument.name, index);
        } else {
          this.registerParamPattern(param.argument, index, context, emitter);
        }
        break;

      case 'ObjectPattern':
        for (const prop of param.properties) {
          if (prop.type === 'RestElement') {
            this.reservePatternRegisters(prop.argument, context, 'let');
          } else {
            this.reservePatternRegisters(prop.value, context, 'let');
          }
        }
        break;

      case 'ArrayPattern':
        // ([a, b]) => {}
        for (const element of param.elements) {
          if (element === null) continue;
          if (element.type === 'RestElement') {
            this.reservePatternRegisters(element.argument, context, 'let');
          } else {
            this.reservePatternRegisters(element, context, 'let');
          }
        }
        break;
    }
  }

  private compileParamPattern(
    param: Pattern,
    index: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ) {
    switch (param.type) {
      case 'Identifier':
        this.emitAssignmentPattern(param, index, context, emitter);
        break;

      case 'ObjectPattern':
        this.compileObjectDestructuring(param, index, context, emitter);
        break;

      case 'ArrayPattern':
        this.compileArrayDestructuring(param, index, context, emitter);
        break;

      case 'RestElement':
        if (param.argument.type === 'Identifier') {
          this.emitAssignmentPatternToIdentifier(param.argument.name, index, context, emitter);
        } else {
          this.compileParamPattern(param.argument, index, context, emitter);
        }
        break;

      case 'AssignmentPattern':
        this.emitDefaultCheck(emitter, context, index, param);
        break;
    }
  }

  private reservePatternRegisters(
    pattern: Pattern,
    context: CompileContext,
    kind: VariableDeclaration['kind']
  ): void {
    switch (pattern.type) {
      case 'Identifier':
        context.allocator.allocLocal(pattern.name, kind);
        break;

      case 'ObjectPattern':
        for (const prop of pattern.properties) {
          if (prop.type === 'Property') {
            this.reservePatternRegisters(prop.value, context, kind);
          } else if (prop.type === 'RestElement') {
            this.reservePatternRegisters(prop.argument, context, kind);
          }
        }
        break;

      case 'ArrayPattern':
        for (const element of pattern.elements) {
          if (element) {
            this.reservePatternRegisters(element, context, kind);
          }
        }
        break;

      case 'AssignmentPattern':
        this.reservePatternRegisters(pattern.left, context, kind);
        break;

      case 'RestElement':
        this.reservePatternRegisters(pattern.argument, context, kind);
        break;
    }
  }

  private reservePatternCells(
    pattern: Pattern,
    allTopLevel: Map<string, string>,
    kind: VariableDeclaration['kind']
  ) {
    switch (pattern.type) {
      case 'Identifier':
        allTopLevel.set(pattern.name, kind);
        break;

      case 'ObjectPattern':
        for (const prop of pattern.properties) {
          if (prop.type === 'Property') {
            this.reservePatternCells(prop.value, allTopLevel, kind);
          } else if (prop.type === 'RestElement') {
            this.reservePatternCells(prop.argument, allTopLevel, kind);
          }
        }
        break;

      case 'ArrayPattern':
        for (const element of pattern.elements) {
          if (element) {
            this.reservePatternCells(element, allTopLevel, kind);
          }
        }
        break;

      case 'AssignmentPattern':
        this.reservePatternCells(pattern.left, allTopLevel, kind);
        break;

      case 'RestElement':
        this.reservePatternCells(pattern.argument, allTopLevel, kind);
        break;
    }
  }

  private emitAssignmentPattern(
    target: Pattern | MemberExpression,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (target.type === 'Identifier') {
      this.emitAssignmentPatternToIdentifier(target.name, valueReg, context, emitter);
      return;
    }
    if (target.type === 'ArrayPattern' || target.type === 'ObjectPattern') {
      if (target.type === 'ArrayPattern') {
        this.compileArrayDestructuring(target, valueReg, context, emitter);
      } else {
        this.compileObjectDestructuring(target, valueReg, context, emitter);
      }
      return;
    }

    if (target.type === 'MemberExpression') {
      const member = target;
      const objReg = this.compileExpression(member.object, context, emitter);

      if (!member.computed && member.property.type === 'Identifier') {
        const constIndex = this.addConstant(member.property.name);
        const fbIdx = emitter.allocFeedback();
        emitter.emit(Opcode.SetNamedProp, objReg, constIndex, valueReg, fbIdx);
      } else {
        const indexReg = this.compileExpression(member.property, context, emitter);
        const fbIdx = emitter.allocFeedback();
        emitter.emit(Opcode.SetKeyedProp, objReg, indexReg, valueReg, fbIdx);
        context.allocator.freeTemp(indexReg);
      }

      context.allocator.freeTemp(objReg);
      return;
    }

    throw new SyntaxError(
      `Unsupported assignment target at (${target.loc?.start.line}:${target.loc?.start.column})`
    );
  }

  private emitAssignmentPatternToIdentifier(
    name: string,
    valueReg: number,
    context: CompileContext,
    emitter: InstructionEmitter
  ): void {
    if (context.globals && context.globals.isProtected(name)) {
      throw new ReferenceError(`'${name}' cannot be assigned`);
    }

    if (context.mode === 'module' && this.tryEmitModuleCellInit(name, valueReg, context, emitter)) {
      return;
    }

    const capturedLocal = context.capturedLocals.get(name);
    if (capturedLocal) {
      if (!capturedLocal.mutable) {
        throw new TypeError(`Assignment to constant variable '${name}'`);
      }
      // `mutable` describes the binding and must not be reused as an
      // "already initialised" marker: nested functions compiled later inherit it
      // and would then reject a legal assignment to a captured parameter.
      if (capturedLocal.initialized) {
        throw new TypeError(`Assignment to constant variable '${name}'`);
      }
      capturedLocal.initialized = true;
      emitter.emit(Opcode.InitUpval, capturedLocal.idx, valueReg, 0);
      return;
    }

    const capturedVar = context.capturedVars.find((cv) => cv.name === name);
    if (capturedVar) {
      if (!capturedVar.mutable) {
        throw new TypeError(`Assignment to constant variable '${name}'`);
      }
      if (capturedVar.initialized) {
        throw new TypeError(`Assignment to constant variable '${name}'`);
      }
      capturedVar.initialized = true;
      emitter.emit(Opcode.SetUpval, capturedVar.localIndex, valueReg, 0);
      return;
    }

    const info = context.allocator.getLocalInfo(name);
    if (info !== undefined) {
      if (info.index !== valueReg) {
        emitter.emit(Opcode.Mov, info.index, valueReg, 0);
      }
      return;
    }

    // Locals and parameters shadow module-level bindings (see compileIdentifier).
    if (this.tryEmitModuleCellInit(name, valueReg, context, emitter)) {
      return;
    }

    if (context.mode === 'method' && context.classContext?.hasField(name)) {
      const thisReg = context.allocator.getThisReg();
      const constIndex = this.addConstant(name);
      const fbIdx = emitter.allocFeedback();
      emitter.emit(Opcode.SetNamedProp, thisReg, constIndex, valueReg, fbIdx);
      return;
    }

    if (context.globals && context.globals.has(name)) {
      throw new TypeError(`'${name}' is a global and cannot be assigned`);
    }

    throw new ReferenceError(`${name} is not defined`);
  }
}
