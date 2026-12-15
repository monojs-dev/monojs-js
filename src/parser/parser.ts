import {
  SourceLocation,
  BaseNode,
  Program,
  Statement,
  EmptyStatement,
  BlockStatement,
  IfStatement,
  WhileStatement,
  DoWhileStatement,
  ForStatement,
  ForOfStatement,
  VariableDeclaration,
  Expression,
  Pattern,
  ReturnStatement,
  ThrowStatement,
  TryStatement,
  CatchClause,
  BreakStatement,
  Identifier,
  ContinueStatement,
  WithStatement,
  SwitchStatement,
  SwitchCase,
  VariableDeclarator,
  ClassDeclaration,
  ClassExpression,
  BaseClass,
  MethodDefinition,
  PropertyDefinition,
  StaticBlock,
  ArrowFunctionExpression,
  ClassBody,
  ExpressionStatement,
  LabeledStatement,
  Literal,
  RestElement,
  AssignmentPattern,
  ArrayPattern,
  ObjectPattern,
  AssignmentProperty,
  Property,
  ConditionalExpression,
  AssignmentExpression,
  AssignmentOperator,
  MemberExpression,
  BinaryExpression,
  BinaryOperator,
  LogicalExpression,
  LogicalOperator,
  UnaryExpression,
  UnaryOperator,
  UpdateExpression,
  UpdateOperator,
  SpreadElement,
  NewExpression,
  ImportExpression,
  AwaitExpression,
  ThisExpression,
  Super,
  Static,
  ArrayExpression,
  ObjectExpression,
  TemplateLiteral,
  TemplateElement,
  SimpleCallExpression,
  Declaration,
  ExportSpecifier,
  ImportAttribute,
  ImportDeclaration,
  ImportDefaultSpecifier,
  ImportNamespaceSpecifier,
  ImportSpecifier,
  MaybeNamedClassDeclaration,
  FunctionExpression,
  ExportAllDeclaration,
  ExportDefaultDeclaration,
  ExportNamedDeclaration,
  SequenceExpression,
  MethodKind,
  ConstructorDefinition,
  FunctionDeclaration,
  CallExpression,
} from './ast';
import { Token, TokenType } from './token';

const FORBIDDEN_MEMBERS = new Set([
  'constructor',
  'prototype',
  '__proto__',
  'caller',
  'callee',
  'arguments',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

export class Parser {
  private tokens: Token[] = [];
  private pos = 0;
  private source: string;
  private currentLine = 0;
  private currentColumn = 0;

  constructor(source: string) {
    this.source = source;
    this.tokenize(source);
  }

  // ======================= Tokenizer =======================
  private tokenize(source: string): void {
    let i = 0;
    let line = 1;
    let column = 0;

    const tokens: Token[] = [];
    const KEYWORDS = new Set([
      'let',
      'const',
      'if',
      'else',
      'while',
      'do',
      'for',
      'of',
      'switch',
      'case',
      'break',
      'continue',
      'as',
      'return',
      'try',
      'catch',
      'finally',
      'throw',
      'import',
      'export',
      'from',
      'default',
      'true',
      'false',
      'null',
      'undefined',
      'typeof',
      'await',
      'async',
      'in',
      'this',
      'super',
      'static',
      'delete',
      'using',
      'class',
      'extends',
      'new',
      'instanceof',
      'get',
      'set',
      'constructor',
      'private',
      'public',
      'protected',
      'num',
      'string',
      'any',
      'bool',
      'object',
      'int',
      'float',
      'real',
      'fun',
    ]);

    const PUNCTUATORS = [
      '>>>',
      '===',
      '!==',
      '**=',
      '<<=',
      '>>=',
      '>>>=',
      '=>',
      '==',
      '!=',
      '<=',
      '>=',
      '&&',
      '||',
      '??',
      '?.',
      '?.[',
      '?.(',
      '...',
      '++',
      '--',
      '<<',
      '>>',
      '**',
      '+=',
      '-=',
      '*=',
      '/=',
      '%=',
      '&=',
      '|=',
      '^=',
      '{',
      '}',
      '(',
      ')',
      '[',
      ']',
      '.',
      ',',
      ';',
      ':',
      '?',
      '+',
      '-',
      '*',
      '/',
      '%',
      '<',
      '>',
      '=',
      '!',
      '~',
      '&',
      '|',
      '^',
      '`',
      '$',
    ].sort((a, b) => b.length - a.length);

    while (i < source.length) {
      let ch = source[i];

      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        if (ch === '\n') {
          line++;
          column = 0;
        } else {
          column++;
        }
        i++;
        continue;
      }

      if (ch === '/' && i + 1 < source.length) {
        if (source[i + 1] === '/') {
          i += 2;
          column += 2;
          while (i < source.length && source[i] !== '\n') {
            i++;
            column++;
          }
          continue;
        }
        if (source[i + 1] === '*') {
          const startLine = line;
          const startColumn = column;
          i += 2;
          column += 2;
          while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
            if (source[i] === '\n') {
              line++;
              column = 0;
            } else {
              column++;
            }
            i++;
          }
          if (i + 1 >= source.length) {
            throw new SyntaxError(`Unterminated block comment at ${startLine}:${startColumn}`);
          }
          i += 2;
          column += 2;
          continue;
        }
      }

      // String
      if (ch === '"' || ch === "'") {
        const quote = ch;
        const startLine = line;
        const startColumn = column;
        const startIndex = i;
        i++;
        column++;
        let value = '';
        let closed = false;

        while (i < source.length) {
          if (source[i] === quote) {
            i++;
            column++;
            closed = true;
            break;
          }
          if (source[i] === '\\' && i + 1 < source.length) {
            i++;
            column++;
            const escaped = source[i];
            switch (escaped) {
              case 'n':
                value += '\n';
                break;
              case 't':
                value += '\t';
                break;
              case 'r':
                value += '\r';
                break;
              case '0':
                value += '\0';
                break;
              case 'b':
                value += '\b';
                break;
              case 'f':
                value += '\f';
                break;
              case 'v':
                value += '\v';
                break;
              case '\\':
                value += '\\';
                break;
              case "'":
                value += "'";
                break;
              case '"':
                value += '"';
                break;
              case '`':
                value += '`';
                break;
              default:
                value += escaped;
            }
            i++;
            column++;
          } else {
            value += source[i];
            if (source[i] === '\n') {
              line++;
              column = 0;
            } else {
              column++;
            }
            i++;
          }
        }

        if (!closed) {
          throw new SyntaxError(`Unterminated string at ${startLine}:${startColumn}`);
        }

        const tokenStart = startIndex;
        tokens.push({
          type: TokenType.String,
          value,
          start: tokenStart,
          end: i,
          line: startLine,
          column: startColumn,
          stringValue: value,
          raw: source.slice(tokenStart, i),
        });
        continue;
      }

      // Template
      if (ch === '`') {
        const startLine = line;
        const startColumn = column;
        const startIndex = i;
        i++;
        column++;
        let value = '';
        let closed = false;

        while (i < source.length) {
          if (source[i] === '`') {
            i++;
            column++;
            closed = true;
            break;
          }
          if (source[i] === '\\' && i + 1 < source.length) {
            i++;
            column++;
            const escaped = source[i];
            switch (escaped) {
              case 'n':
                value += '\n';
                break;
              case 't':
                value += '\t';
                break;
              case 'r':
                value += '\r';
                break;
              case '0':
                value += '\0';
                break;
              case 'b':
                value += '\b';
                break;
              case 'f':
                value += '\f';
                break;
              case 'v':
                value += '\v';
                break;
              case '\\':
                value += '\\';
                break;
              case "'":
                value += "'";
                break;
              case '"':
                value += '"';
                break;
              case '`':
                value += '`';
                break;
              default:
                value += escaped;
            }
            i++;
            column++;
          } else {
            value += source[i];
            if (source[i] === '\n') {
              line++;
              column = 0;
            } else {
              column++;
            }
            i++;
          }
        }

        if (!closed) {
          throw new SyntaxError(`Unterminated template literal at ${startLine}:${startColumn}`);
        }

        const tokenStart = startIndex;
        tokens.push({
          type: TokenType.Template,
          value,
          start: tokenStart,
          end: i,
          line: startLine,
          column: startColumn,
          raw: source.slice(tokenStart, i),
        });
        continue;
      }

      // Number
      if (
        (ch >= '0' && ch <= '9') ||
        (ch === '.' && i + 1 < source.length && source[i + 1] >= '0' && source[i + 1] <= '9')
      ) {
        const startLine = line;
        const startColumn = column;
        let start = i;
        let isFloat = false;

        if (
          ch === '0' &&
          i + 1 < source.length &&
          (source[i + 1] === 'x' || source[i + 1] === 'X')
        ) {
          i += 2;
          column += 2;
          while (i < source.length && /[0-9a-fA-F]/.test(source[i])) {
            i++;
            column++;
          }
          const raw = source.slice(start, i);
          tokens.push({
            type: TokenType.Number,
            value: raw,
            start,
            end: i,
            line: startLine,
            column: startColumn,
            number: parseInt(raw, 16),
            isInt: true,
            raw,
          });
          continue;
        }

        if (
          ch === '0' &&
          i + 1 < source.length &&
          (source[i + 1] === 'b' || source[i + 1] === 'B')
        ) {
          i += 2;
          column += 2;
          while (i < source.length && (source[i] === '0' || source[i] === '1')) {
            i++;
            column++;
          }
          const raw = source.slice(start, i);
          tokens.push({
            type: TokenType.Number,
            value: raw,
            start,
            end: i,
            line: startLine,
            column: startColumn,
            number: parseInt(raw.slice(2), 2),
            isInt: true,
            raw,
          });
          continue;
        }

        if (ch === '0' && i + 1 < source.length && source[i + 1] === 'o') {
          i += 2;
          column += 2;
          while (i < source.length && (source[i] >= '0' || source[i] <= '7')) {
            i++;
            column++;
          }
          const raw = source.slice(start, i);
          tokens.push({
            type: TokenType.Number,
            value: raw,
            start,
            end: i,
            line: startLine,
            column: startColumn,
            number: parseInt(raw.slice(2), 8),
            isInt: true,
            raw,
          });
          continue;
        }

        while (i < source.length && source[i] >= '0' && source[i] <= '9') {
          i++;
          column++;
        }
        if (i < source.length && source[i] === '.') {
          isFloat = true;
          i++;
          column++;
          while (i < source.length && source[i] >= '0' && source[i] <= '9') {
            i++;
            column++;
          }
        }
        if (i < source.length && (source[i] === 'e' || source[i] === 'E')) {
          isFloat = true;
          i++;
          column++;
          if (i < source.length && (source[i] === '+' || source[i] === '-')) {
            i++;
            column++;
          }
          while (i < source.length && source[i] >= '0' && source[i] <= '9') {
            i++;
            column++;
          }
        }

        const raw = source.slice(start, i);
        tokens.push({
          type: TokenType.Number,
          value: raw,
          start,
          end: i,
          line: startLine,
          column: startColumn,
          number: isFloat ? parseFloat(raw) : parseInt(raw, 10),
          isInt: !isFloat,
          raw,
        });
        continue;
      }

      // Identifier or keyword
      if (ch === '_' || ch === '$' || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
        const startLine = line;
        const startColumn = column;
        let start = i;
        while (
          i < source.length &&
          (source[i] === '_' ||
            source[i] === '$' ||
            (source[i] >= 'a' && source[i] <= 'z') ||
            (source[i] >= 'A' && source[i] <= 'Z') ||
            (source[i] >= '0' && source[i] <= '9'))
        ) {
          i++;
          column++;
        }
        const value = source.slice(start, i);
        tokens.push({
          type: KEYWORDS.has(value) ? TokenType.Keyword : TokenType.Identifier,
          value,
          start,
          end: i,
          line: startLine,
          column: startColumn,
          raw: value,
        });
        continue;
      }

      // Punctuator
      let matched = false;
      for (const punct of PUNCTUATORS) {
        if (source.startsWith(punct, i)) {
          const startLine = line;
          const startColumn = column;
          tokens.push({
            type: TokenType.Punctuator,
            value: punct,
            start: i,
            end: i + punct.length,
            line: startLine,
            column: startColumn,
            raw: punct,
          });
          i += punct.length;
          column += punct.length;
          matched = true;
          break;
        }
      }

      if (!matched) {
        const startLine = line;
        const startColumn = column;
        tokens.push({
          type: TokenType.Punctuator,
          value: ch,
          start: i,
          end: i + 1,
          line: startLine,
          column: startColumn,
          raw: ch,
        });
        i++;
        column++;
      }
    }

    tokens.push({
      type: TokenType.EOF,
      value: '',
      start: i,
      end: i,
      line,
      column,
    });

    this.tokens = tokens;
  }

  // ======================= Helpers =======================
  private current(): Token {
    return this.tokens[this.pos] || this.tokens[this.tokens.length - 1];
  }

  private peek(n = 1): Token {
    return this.tokens[Math.min(this.pos + n, this.tokens.length - 1)];
  }

  private advance(): Token {
    const token = this.current();
    if (this.pos < this.tokens.length - 1) {
      this.pos++;
    }
    return token;
  }

  private expect(value: string): Token {
    const token = this.current();
    if (!this.is(value)) {
      throw new SyntaxError(
        `Expected "${value}" but got "${token.value}" at ${token.line}:${token.column}`
      );
    }
    return this.advance();
  }

  private expectType(type: TokenType): Token {
    const token = this.current();
    if (token.type !== type) {
      throw new SyntaxError(
        `Expected ${type} but got ${token.type} at ${token.line}:${token.column}`
      );
    }
    return this.advance();
  }

  private is(value: string): boolean {
    const token = this.current();
    // Literals may hold a `value` equal to a keyword or a punctuator
    // (`'('`, `'if'`, `')=`) — they must never match a syntax token.
    if (
      token.type === TokenType.String ||
      token.type === TokenType.Template ||
      token.type === TokenType.Number
    ) {
      return false;
    }
    return token.value === value;
  }

  private isType(type: TokenType): boolean {
    return this.current().type === type;
  }

  private match(value: string): boolean {
    if (this.is(value)) {
      this.advance();
      return true;
    }
    return false;
  }

  private matchType(type: TokenType): boolean {
    if (this.isType(type)) {
      this.advance();
      return true;
    }
    return false;
  }

  private createLoc(startToken: Token, endToken?: Token): SourceLocation {
    const end = endToken || this.tokens[Math.max(0, this.pos - 1)] || startToken;
    return {
      start: { line: startToken.line, column: startToken.column },
      end: { line: end.line, column: end.column + Math.max(0, end.value.length - 1) },
    };
  }

  private createNode<T extends BaseNode>(
    type: string,
    startToken: Token,
    props?: Omit<Partial<T>, 'type'>
  ): T {
    return {
      type,
      loc: this.createLoc(startToken),
      ...props,
    } as T;
  }

  // ======================= Program =======================
  parseProgram(): Program {
    const startToken = this.current();
    const body: Array<Statement> = [];
    const imports: Array<ImportDeclaration> = [];
    const exports: Array<ExportDefaultDeclaration | ExportAllDeclaration | ExportNamedDeclaration> =
      [];

    while (!this.isType(TokenType.EOF)) {
      if (this.is('import')) {
        const declOrExpr = this.parseImportDeclaration();
        if (declOrExpr.type === 'ImportExpression') {
          body.push({ type: 'ExpressionStatement', loc: declOrExpr.loc, expression: declOrExpr });
        } else {
          imports.push(declOrExpr);
        }
      } else if (this.is('export')) {
        exports.push(this.parseExportDeclaration());
      } else {
        body.push(this.parseStatement());
      }
    }

    return this.createNode<Program>('Program', startToken, { body, imports, exports });
  }

  // ======================= Statements =======================
  private parseStatement(): Statement {
    const startToken = this.current();

    switch (startToken.value) {
      case '{':
        return this.parseBlockStatement();
      case ';':
        this.advance();
        return this.createNode<EmptyStatement>('EmptyStatement', startToken);
      case 'if':
        return this.parseIfStatement();
      case 'while':
        return this.parseWhileStatement();
      case 'do':
        return this.parseDoWhileStatement();
      case 'for':
        return this.parseForStatement();
      case 'return':
        return this.parseReturnStatement();
      case 'throw':
        return this.parseThrowStatement();
      case 'try':
        return this.parseTryStatement();
      case 'break':
        return this.parseBreakStatement();
      case 'continue':
        return this.parseContinueStatement();
      // case 'with':
      //   return this.parseWithStatement();
      case 'switch':
        return this.parseSwitchStatement();
      case 'let':
      case 'const':
      case 'using':
        return this.parseVariableDeclaration();
      case 'await':
        if (this.peek().value === 'using') {
          return this.parseVariableDeclaration();
        }
        return this.parseExpressionStatement();
      case 'class':
        return this.parseClassDeclaration();
      case 'import':
        return this.parseExpressionStatement();
      default:
        const isAsync = this.match('async');
        if (this.is('fun')) {
          return this.parseFunctionDeclaration(isAsync);
        }
        if (startToken.type === TokenType.Identifier && this.peek().value === ':') {
          return this.parseLabeledStatement();
        }
        return this.parseExpressionStatement();
    }
  }

  parseFunctionDeclaration(isAsync: boolean): Statement {
    const startToken = this.advance(); // consume 'fun'

    const id = this.parseIdentifier();

    this.advance(); // consume '('

    const params: Pattern[] = [];
    if (this.is(')')) {
      this.advance(); // consume ')'
    } else {
      while (!this.is(')') && !this.isType(TokenType.EOF)) {
        params.push(this.parsePattern());
        if (!this.match(',')) break;
      }
      this.expect(')');
    }

    let body: BlockStatement;

    this.expect('{');
    const statements: Statement[] = [];
    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      statements.push(this.parseStatement());
    }
    this.expect('}');
    body = this.createNode<BlockStatement>('BlockStatement', startToken, { body: statements });

    return this.createNode<FunctionDeclaration>('FunctionDeclaration', startToken, {
      id,
      params,
      body,
      async: isAsync,
    });
  }

  private parseBlockStatement(): BlockStatement {
    const startToken = this.expect('{');
    const body: Statement[] = [];

    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      body.push(this.parseStatement());
    }

    this.expect('}');
    return this.createNode<BlockStatement>('BlockStatement', startToken, { body });
  }

  private parseIfStatement(): IfStatement {
    const startToken = this.expect('if');
    this.expect('(');
    const test = this.parseExpression();
    this.expect(')');
    const consequent = this.parseStatement();
    let alternate: Statement | null = null;

    if (this.match('else')) {
      alternate = this.parseStatement();
    }

    return this.createNode<IfStatement>('IfStatement', startToken, { test, consequent, alternate });
  }

  private parseWhileStatement(): WhileStatement {
    const startToken = this.expect('while');
    this.expect('(');
    const test = this.parseExpression();
    this.expect(')');
    const body = this.parseStatement();

    return this.createNode<WhileStatement>('WhileStatement', startToken, { test, body });
  }

  private parseDoWhileStatement(): DoWhileStatement {
    const startToken = this.expect('do');
    const body = this.parseStatement();
    this.expect('while');
    this.expect('(');
    const test = this.parseExpression();
    this.expect(')');
    this.match(';');

    return this.createNode<DoWhileStatement>('DoWhileStatement', startToken, { body, test });
  }

  private parseForStatement(): ForStatement | ForOfStatement {
    const startToken = this.expect('for');

    let isAwait = false;
    if (this.match('await')) {
      isAwait = true;
    }

    this.expect('(');

    let init: VariableDeclaration | Expression | null = null;
    let test: Expression | null = null;
    let update: Expression | null = null;

    if (this.is('let') || this.is('const')) {
      const declaration = this.parseVariableDeclaration(false, true);
      if (this.match('of')) {
        const right = this.parseExpression();
        this.expect(')');
        const body = this.parseStatement();
        return this.createNode<ForOfStatement>('ForOfStatement', startToken, {
          left: declaration,
          right,
          body,
          await: isAwait,
        });
      }
      init = declaration;
    } else if (!this.is(';')) {
      const expr = this.parseExpression();
      if (this.match('of')) {
        const right = this.parseExpression();
        this.expect(')');
        const body = this.parseStatement();
        return this.createNode<ForOfStatement>('ForOfStatement', startToken, {
          left: expr as Pattern,
          right,
          body,
          await: isAwait,
        });
      }
      init = expr;
    }

    this.expect(';');

    if (!this.is(';')) {
      test = this.parseExpression();
    }
    this.expect(';');

    if (!this.is(')')) {
      update = this.parseExpression();
    }
    this.expect(')');

    const body = this.parseStatement();
    return this.createNode<ForStatement>('ForStatement', startToken, { init, test, update, body });
  }

  private parseReturnStatement(): ReturnStatement {
    const startToken = this.expect('return');
    let argument: Expression | null = null;

    if (!this.is(';') && !this.is('}') && !this.isType(TokenType.EOF)) {
      argument = this.parseExpression();
    }

    this.match(';');
    return this.createNode<ReturnStatement>('ReturnStatement', startToken, { argument });
  }

  private parseThrowStatement(): ThrowStatement {
    const startToken = this.expect('throw');
    const argument = this.parseExpression();
    this.match(';');
    return this.createNode<ThrowStatement>('ThrowStatement', startToken, { argument });
  }

  private parseTryStatement(): TryStatement {
    const startToken = this.expect('try');
    const block = this.parseBlockStatement();
    let handler: CatchClause | null = null;
    let finalizer: BlockStatement | null = null;

    if (this.match('catch')) {
      const catchToken = this.tokens[this.pos - 1];
      let param: Pattern | null = null;
      if (this.match('(')) {
        param = this.parsePattern();
        this.expect(')');
      }
      // const body = this.parseBlockStatement();
      const startToken = this.expect('{');
      const body: Statement[] = [];

      while (!this.is('}') && !this.isType(TokenType.EOF)) {
        body.push(this.parseStatement());
      }

      this.expect('}');
      handler = this.createNode<CatchClause>('CatchClause', catchToken, { param, body });
    }

    if (this.match('finally')) {
      finalizer = this.parseBlockStatement();
    }

    return this.createNode<TryStatement>('TryStatement', startToken, { block, handler, finalizer });
  }

  private parseBreakStatement(): BreakStatement {
    const startToken = this.expect('break');
    let label: Identifier | null = null;
    // A label must start on the same line as `break` (ASI: a newline ends the statement).
    if (
      this.current().type === TokenType.Identifier &&
      !this.is(';') &&
      this.current().line === startToken.line
    ) {
      label = this.parseIdentifier();
    }
    this.match(';');
    return this.createNode<BreakStatement>('BreakStatement', startToken, { label });
  }

  private parseContinueStatement(): ContinueStatement {
    const startToken = this.expect('continue');
    let label: Identifier | null = null;
    // A label must start on the same line as `continue` (ASI: a newline ends the statement).
    if (
      this.current().type === TokenType.Identifier &&
      !this.is(';') &&
      this.current().line === startToken.line
    ) {
      label = this.parseIdentifier();
    }
    this.match(';');
    return this.createNode<ContinueStatement>('ContinueStatement', startToken, { label });
  }

  private parseWithStatement(): WithStatement {
    const startToken = this.expect('with');
    this.expect('(');
    const object = this.parseExpression();
    this.expect(')');
    const body = this.parseStatement();
    return this.createNode<WithStatement>('WithStatement', startToken, { object, body });
  }

  private parseSwitchStatement(): SwitchStatement {
    const startToken = this.expect('switch');
    this.expect('(');
    const discriminant = this.parseExpression();
    this.expect(')');
    this.expect('{');
    const cases: SwitchCase[] = [];

    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      const caseStartToken = this.current();
      let test: Expression | null = null;
      if (this.match('case')) {
        test = this.parseExpression();
      } else {
        this.expect('default');
      }
      this.expect(':');
      const consequent: Statement[] = [];

      while (
        !this.is('case') &&
        !this.is('default') &&
        !this.is('}') &&
        !this.isType(TokenType.EOF)
      ) {
        consequent.push(this.parseStatement());
      }

      cases.push(this.createNode<SwitchCase>('SwitchCase', caseStartToken, { test, consequent }));
    }

    this.expect('}');
    return this.createNode<SwitchStatement>('SwitchStatement', startToken, { discriminant, cases });
  }

  private parseVariableDeclaration(consumeSemicolon = true, skipInit = false): VariableDeclaration {
    const startToken = this.current();
    let kind: 'let' | 'const' | 'using' | 'await using';

    if (this.match('let')) {
      kind = 'let';
    } else if (this.match('const')) {
      kind = 'const';
    } else if (this.match('using')) {
      kind = 'using';
    } else if (this.match('await')) {
      this.expect('using');
      kind = 'await using';
    } else {
      throw new SyntaxError('Expected variable declaration keyword');
    }

    const declarations: VariableDeclarator[] = [];

    do {
      const declStartToken = this.current();

      const id = this.parsePatternForDeclaration();

      let init: Expression | null = null;

      if (this.match('=')) {
        if (kind === 'using' && this.is('await')) {
          throw new SyntaxError(
            `Cannot use await in using declaration. Use "await using" instead at ${declStartToken.line}:${declStartToken.column}`
          );
        }

        init = this.parseExpression(1);
      } else {
        if (!skipInit && (kind === 'const' || kind === 'using' || kind === 'await using')) {
          throw new SyntaxError(
            `Expected "=" for ${kind} declaration at ${declStartToken.line}:${declStartToken.column}`
          );
        }
      }

      declarations.push(
        this.createNode<VariableDeclarator>('VariableDeclarator', declStartToken, { id, init })
      );
    } while (this.match(','));

    if (consumeSemicolon) {
      this.match(';');
    }

    return this.createNode<VariableDeclaration>('VariableDeclaration', startToken, {
      declarations,
      kind,
    });
  }

  private parsePatternForDeclaration(): Pattern {
    if (this.is('...')) {
      const startToken = this.advance();
      const argument = this.parsePatternForDeclaration();
      return this.createNode<RestElement>('RestElement', startToken, { argument });
    }

    if (this.is('[')) {
      return this.parseArrayPattern();
    }

    if (this.is('{')) {
      return this.parseObjectPattern();
    }

    if (this.current().type === TokenType.Identifier || this.current().type === TokenType.Keyword) {
      return this.parseIdentifier();
    }

    throw new SyntaxError(
      `Unexpected pattern token "${this.current().value}" at ${this.current().line}:${this.current().column}`
    );
  }

  private parseClassDeclaration(): ClassDeclaration {
    const startToken = this.expect('class');
    const id = this.parseIdentifier();
    const baseClass = this.parseClassBody(startToken);
    return this.createNode<ClassDeclaration>('ClassDeclaration', startToken, {
      ...baseClass,
      id,
    });
  }

  private parseClassExpression(): ClassExpression {
    const startToken = this.expect('class');
    let id: Identifier | null = null;
    if (this.current().type === TokenType.Identifier) {
      id = this.parseIdentifier();
    }
    const baseClass = this.parseClassBody(startToken);
    return this.createNode<ClassExpression>('ClassExpression', startToken, {
      ...baseClass,
      id,
    });
  }

  private parseClassBody(startToken: Token): Partial<BaseClass> {
    let superClass: Expression | null = null;
    if (this.match('extends')) {
      superClass = this.parseExpression(0);
    }

    this.expect('{');

    const body: Array<MethodDefinition | PropertyDefinition> = [];

    let hasConstructor = false;
    let seenKeys = new Set<string>();
    let ctor: ConstructorDefinition | undefined = undefined;
    let init: StaticBlock | undefined = undefined;

    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      // Static block:
      if (this.is('static') && this.peek().value === '{') {
        const staticStartToken = this.advance(); // consume 'static'
        this.expect('{');
        const blockBody: Statement[] = [];
        while (!this.is('}') && !this.isType(TokenType.EOF)) {
          blockBody.push(this.parseStatement());
        }
        this.expect('}');
        init = this.createNode<StaticBlock>('StaticBlock', staticStartToken, { body: blockBody });
        continue;
      }

      const memberToken = this.current();
      let isStatic = false;
      if (this.match('static')) {
        isStatic = true;
      }

      let kind: MethodKind = 'method';

      // get/set:
      const beforeGetSet = this.pos;
      if (this.match('get')) {
        if (!this.is('(') && !this.is('=') && !this.is(';') && !this.is(':')) {
          kind = 'get';
        } else {
          this.pos = beforeGetSet;
        }
      } else if (this.match('set')) {
        if (!this.is('(') && !this.is('=') && !this.is(';') && !this.is(':')) {
          kind = 'set';
        } else {
          this.pos = beforeGetSet;
        }
      }

      // Key:
      let computed = false;
      let key: Expression;
      let keyName = '';

      if (this.match('[')) {
        computed = true;
        key = this.parseExpression();
        this.expect(']');
        if (key.type === 'Literal') {
          keyName = String(key.value);
        }
      } else if (this.current().type === TokenType.String) {
        key = this.parseLiteral();
        keyName = String(key.value);
      } else if (this.current().type === TokenType.Number) {
        key = this.parseLiteral();
        keyName = String(key.value);
      } else {
        key = this.parseIdentifier();
        keyName = key.name;
      }

      const isConstructor =
        !computed && keyName === 'constructor' && !isStatic && kind === 'method';

      if (isConstructor) {
        kind = 'constructor';
      }

      if (!computed && keyName) {
        const keyWithKind = `${isStatic ? 'static_' : ''}${kind}_${keyName}`;
        if (seenKeys.has(keyWithKind)) {
          throw new SyntaxError(
            `Duplicate ${kind} "${keyName}" at (${memberToken.line}:${memberToken.column})`
          );
        }
        seenKeys.add(keyWithKind);
      }

      if (this.match('=')) {
        if (kind !== 'method') {
          throw new SyntaxError(
            `Getter/setter cannot have initializer at (${memberToken.line}:${memberToken.column})`
          );
        }
        if (isConstructor) {
          throw new SyntaxError(
            `Constructor cannot have initializer at (${memberToken.line}:${memberToken.column})`
          );
        }

        const value = this.parseExpression(2);
        this.match(';');
        body.push(
          this.createNode<PropertyDefinition>('PropertyDefinition', memberToken, {
            key,
            value,
            computed,
            static: isStatic,
          })
        );
      } else if (this.match('(')) {
        const params = this.parseParams();
        this.expect(')');

        if (kind === 'get' && params.length !== 0) {
          throw new SyntaxError(
            `Getter must have zero parameters at (${memberToken.line}:${memberToken.column})`
          );
        }
        if (kind === 'set' && params.length !== 1) {
          throw new SyntaxError(
            `Setter must have exactly one parameter at (${memberToken.line}:${memberToken.column})`
          );
        }
        if (kind === 'constructor') {
          if (hasConstructor) {
            throw new SyntaxError(
              `Duplicate constructor at (${memberToken.line}:${memberToken.column})`
            );
          }
          hasConstructor = true;
        }

        const blockBody = this.parseBlockStatement();
        const funcExpr = this.createNode<FunctionExpression>('FunctionExpression', memberToken, {
          params,
          body: blockBody,
          async: false,
        });

        if (isConstructor) {
          ctor = this.createNode<ConstructorDefinition>('ConstructorDefinition', memberToken, {
            value: funcExpr,
            kind,
          });
        } else {
          body.push(
            this.createNode<MethodDefinition>('MethodDefinition', memberToken, {
              key,
              value: funcExpr,
              kind,
              computed,
              static: isStatic,
            })
          );
        }
      } else {
        if (kind !== 'method') {
          throw new SyntaxError(
            `Getter/setter must be a method at (${memberToken.line}:${memberToken.column})`
          );
        }
        if (isConstructor) {
          throw new SyntaxError(
            `Constructor must be a method at (${memberToken.line}:${memberToken.column})`
          );
        }

        this.expect(';');
        body.push(
          this.createNode<PropertyDefinition>('PropertyDefinition', memberToken, {
            key,
            value: null,
            computed,
            static: isStatic,
          })
        );
      }
    }

    this.expect('}');

    if (ctor === undefined) {
      const body: Statement[] = [];

      if (superClass !== null) {
        body.push(
          this.createNode<ExpressionStatement>('ExpressionStatement', startToken, {
            expression: this.createNode<SimpleCallExpression>('CallExpression', startToken, {
              callee: { type: 'Super' },
              arguments: [
                { type: 'SpreadElement', argument: { type: 'Identifier', name: 'args' } },
              ],
            }),
          })
        );
      }

      ctor = this.createNode<ConstructorDefinition>('ConstructorDefinition', startToken, {
        value: this.createNode<FunctionExpression>('FunctionExpression', startToken, {
          params: [{ type: 'RestElement', argument: { type: 'Identifier', name: 'args' } }],
          body: this.createNode<BlockStatement>('BlockStatement', startToken, { body }),
          async: false,
        }),
        kind: 'constructor',
      });
    }

    return {
      superClass,
      body: this.createNode<ClassBody>('ClassBody', startToken, { init, ctor, body }),
    };
  }

  private parseExpressionStatement(): ExpressionStatement {
    const startToken = this.current();
    const expression = this.parseExpression(0);
    this.match(';');
    return this.createNode<ExpressionStatement>('ExpressionStatement', startToken, { expression });
  }

  private parseLabeledStatement(): LabeledStatement {
    const startToken = this.current();
    const label = this.parseIdentifier();
    this.expect(':');
    const body = this.parseStatement();
    return this.createNode<LabeledStatement>('LabeledStatement', startToken, { label, body });
  }

  // ======================= Modules =======================
  private parseImportDeclaration(): ImportDeclaration | ImportExpression {
    const startToken = this.expect('import');
    const specifiers: Array<ImportSpecifier | ImportDefaultSpecifier | ImportNamespaceSpecifier> =
      [];

    if (this.is('(')) {
      this.advance(); // consume '('

      const source = this.parseExpression(0);
      this.expect(')');

      return this.createNode<ImportExpression>('ImportExpression', startToken, {
        source,
      });
    }

    if (this.current().type === TokenType.String) {
      // import "module"
      const source = this.parseLiteral();
      this.match(';');
      return this.createNode<ImportDeclaration>('ImportDeclaration', startToken, {
        specifiers,
        attributes: [],
        source,
      });
    }

    if (
      this.current().type === TokenType.Identifier &&
      !this.is('from') &&
      this.peek().value !== ','
    ) {
      // import defaultExport from "module"
      const local = this.parseIdentifier();
      specifiers.push(
        this.createNode<ImportDefaultSpecifier>('ImportDefaultSpecifier', startToken, { local })
      );
      if (this.match(',')) {
        this.parseImportSpecifiers(specifiers);
      }
    } else if (this.match('*')) {
      this.expect('as');
      const local = this.parseIdentifier();
      specifiers.push(
        this.createNode<ImportNamespaceSpecifier>('ImportNamespaceSpecifier', startToken, { local })
      );
    } else if (this.is('{')) {
      this.parseImportSpecifiers(specifiers);
    }

    let attributes: ImportAttribute[] = [];
    if (this.match('with')) {
      attributes = this.parseImportAttributes();
    }

    this.expect('from');
    const source = this.parseLiteral();
    this.match(';');
    return this.createNode<ImportDeclaration>('ImportDeclaration', startToken, {
      specifiers,
      attributes,
      source,
    });
  }

  private parseImportSpecifiers(
    specifiers: Array<ImportSpecifier | ImportDefaultSpecifier | ImportNamespaceSpecifier>
  ): void {
    if (this.match('{')) {
      while (!this.is('}') && !this.isType(TokenType.EOF)) {
        const specStartToken = this.current();
        let imported: Identifier | Literal;
        let local: Identifier;

        if (this.current().type === TokenType.String) {
          imported = this.parseLiteral();
        } else {
          imported = this.parseIdentifier();
        }

        if (this.match('as')) {
          local = this.parseIdentifier();
        } else {
          local = imported as Identifier;
        }

        specifiers.push(
          this.createNode<ImportSpecifier>('ImportSpecifier', specStartToken, { imported, local })
        );
        if (!this.match(',')) break;
      }
      this.expect('}');
    }
  }

  private parseImportAttributes(): ImportAttribute[] {
    this.expect('with');
    this.expect('{');
    const attributes: ImportAttribute[] = [];

    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      const attrStartToken = this.current();
      let key: Identifier | Literal;
      if (this.current().type === TokenType.String) {
        key = this.parseLiteral();
      } else {
        key = this.parseIdentifier();
      }
      this.expect(':');
      const value = this.parseLiteral();
      attributes.push(
        this.createNode<ImportAttribute>('ImportAttribute', attrStartToken, { key, value })
      );
      if (!this.match(',')) break;
    }

    this.expect('}');
    return attributes;
  }

  private parseExportDeclaration():
    ExportAllDeclaration | ExportDefaultDeclaration | ExportNamedDeclaration {
    const startToken = this.expect('export');

    if (this.match('default')) {
      let declaration: MaybeNamedClassDeclaration | Expression;
      if (this.is('class')) {
        declaration = this.parseClassDeclaration();
        this.match(';');
      } else {
        declaration = this.parseExpression();
        this.match(';');
      }
      return this.createNode<ExportDefaultDeclaration>('ExportDefaultDeclaration', startToken, {
        declaration,
      });
    }

    if (this.match('*')) {
      let exported: Identifier | Literal | null = null;
      if (this.match('as')) {
        if (this.current().type === TokenType.String) {
          exported = this.parseLiteral();
        } else {
          exported = this.parseIdentifier();
        }
      }
      let attributes: ImportAttribute[] = [];
      if (this.match('with')) {
        attributes = this.parseImportAttributes();
      }
      this.expect('from');
      const source = this.parseLiteral();
      this.match(';');
      return this.createNode<ExportAllDeclaration>('ExportAllDeclaration', startToken, {
        exported,
        attributes,
        source,
      });
    }

    if (this.is('{')) {
      const specifiers: ExportSpecifier[] = [];
      this.advance(); // consume '{'

      while (!this.is('}') && !this.isType(TokenType.EOF)) {
        const specStartToken = this.current();
        let local: Identifier | Literal;
        let exported: Identifier | Literal;

        if (this.current().type === TokenType.String) {
          local = this.parseLiteral();
        } else {
          local = this.parseIdentifier();
        }

        if (this.match('as')) {
          if (this.current().type === TokenType.String) {
            exported = this.parseLiteral();
          } else {
            exported = this.parseIdentifier();
          }
        } else {
          exported = local;
        }

        specifiers.push(
          this.createNode<ExportSpecifier>('ExportSpecifier', specStartToken, { local, exported })
        );
        if (!this.match(',')) break;
      }

      this.expect('}');

      let source: Literal | null = null;
      let attributes: ImportAttribute[] = [];

      if (this.match('from')) {
        source = this.parseLiteral();
        if (this.match('with')) {
          attributes = this.parseImportAttributes();
        }
      }

      this.match(';');
      return this.createNode<ExportNamedDeclaration>('ExportNamedDeclaration', startToken, {
        declaration: null,
        specifiers,
        attributes,
        source,
      });
    }

    if (
      this.is('let') ||
      this.is('const') ||
      this.is('class') ||
      this.is('async') ||
      this.is('fun')
    ) {
      const declaration = this.parseStatement() as Declaration;
      return this.createNode<ExportNamedDeclaration>('ExportNamedDeclaration', startToken, {
        declaration,
        specifiers: [],
        attributes: [],
        source: null,
      });
    }

    throw new SyntaxError(
      `Unexpected token in export declaration at ${this.current().line}:${this.current().column}`
    );
  }

  // ======================= Expressions =======================
  private parseIdentifier(): Identifier {
    const token = this.advance();
    if (token.type !== TokenType.Identifier && token.type !== TokenType.Keyword) {
      throw new SyntaxError(
        `Expected identifier but got "${token.value}" at ${token.line}:${token.column}`
      );
    }
    return this.createNode<Identifier>('Identifier', token, { name: token.value });
  }

  private parseLiteral(): Literal {
    const token = this.advance();
    let value: string | boolean | number | null = null;

    switch (token.type) {
      case TokenType.Number:
        value = token.number || 0;
        break;
      case TokenType.String:
        value = token.stringValue || '';
        break;
      case TokenType.Keyword:
        switch (token.value) {
          case 'true':
            value = true;
            break;
          case 'false':
            value = false;
            break;
          case 'null':
          case 'undefined':
            value = null;
            break;
          default:
            throw new SyntaxError(
              `Unexpected literal "${token.value}" at ${token.line}:${token.column}`
            );
        }
        break;
      default:
        throw new SyntaxError(`Unexpected token "${token.value}" at ${token.line}:${token.column}`);
    }

    return this.createNode<Literal>('Literal', token, { value, raw: token.raw });
  }

  private parsePattern(): Pattern {
    if (this.is('...')) {
      const startToken = this.advance();
      const argument = this.parsePattern();
      return this.createNode<RestElement>('RestElement', startToken, { argument });
    }

    if (this.is('[')) {
      return this.parseArrayPattern();
    }

    if (this.is('{')) {
      return this.parseObjectPattern();
    }

    if (this.current().type === TokenType.Identifier || this.current().type === TokenType.Keyword) {
      const id = this.parseIdentifier();
      if (this.match('=')) {
        const right = this.parseExpression(1);
        return this.createNode<AssignmentPattern>(
          'AssignmentPattern',
          id.loc?.start
            ? {
                type: TokenType.Identifier,
                value: '',
                start: 0,
                end: 0,
                line: 0,
                column: 0,
              }
            : this.current(),
          { left: id, right }
        );
      }
      return id;
    }

    throw new SyntaxError(
      `Unexpected pattern token "${this.current().value}" at ${this.current().line}:${this.current().column}`
    );
  }

  private parseArrayPattern(): ArrayPattern {
    const startToken = this.expect('[');
    const elements: Array<Pattern | null> = [];

    while (!this.is(']') && !this.isType(TokenType.EOF)) {
      if (this.match(',')) {
        elements.push(null);
      } else {
        elements.push(this.parsePattern());
        if (!this.match(',')) break;
      }
    }

    this.expect(']');
    return this.createNode<ArrayPattern>('ArrayPattern', startToken, { elements });
  }

  private parseObjectPattern(): ObjectPattern {
    const startToken = this.expect('{');
    const properties: Array<AssignmentProperty | RestElement> = [];

    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      const propStartToken = this.current();

      if (this.match('...')) {
        const argument = this.parsePattern();
        properties.push(this.createNode<RestElement>('RestElement', propStartToken, { argument }));
      } else {
        let key: Expression;
        let value: Pattern;
        let shorthand = false;
        let computed = false;

        if (this.match('[')) {
          computed = true;
          key = this.parseExpression();
          this.expect(']');
        } else if (this.current().type === TokenType.String) {
          key = this.parseLiteral();
        } else {
          key = this.parseIdentifier();
        }

        if (this.match(':')) {
          value = this.parsePattern();
        } else {
          value = key as Pattern;
          shorthand = true;
        }

        if (this.match('=')) {
          const right = this.parseExpression(1);
          value = this.createNode<AssignmentPattern>('AssignmentPattern', propStartToken, {
            left: value,
            right,
          });
        }

        const prop = this.createNode<Property>('Property', propStartToken, {
          key,
          value,
          kind: 'init',
          method: false,
          shorthand,
          computed,
        }) as AssignmentProperty;

        properties.push(prop);
      }
      if (!this.match(',')) break;
    }

    this.expect('}');
    return this.createNode<ObjectPattern>('ObjectPattern', startToken, { properties });
  }

  private parseParams(): Pattern[] {
    const params: Pattern[] = [];
    while (!this.is(')') && !this.isType(TokenType.EOF)) {
      params.push(this.parsePattern());
      if (!this.match(',')) break;
    }
    return params;
  }

  private parseExpression(minPrecedence = 0): Expression {
    let left = this.parsePrefix();

    while (true) {
      const token = this.current();
      const precedence = this.getPrecedence(token);

      if (token.value === ',') {
        if (minPrecedence > 0) {
          break;
        }

        this.advance(); // consume ','
        const right = this.parseExpression(1);

        if (left.type === 'SequenceExpression') {
          (left as SequenceExpression).expressions.push(right);
        } else {
          left = this.createNode<SequenceExpression>('SequenceExpression', token, {
            expressions: [left, right],
          });
        }
        continue;
      }

      if (precedence < minPrecedence) {
        break;
      }

      if (token.value === '?') {
        this.advance();
        const consequent = this.parseExpression(0);
        this.expect(':');
        const alternate = this.parseExpression(precedence);
        left = this.createNode<ConditionalExpression>('ConditionalExpression', token, {
          test: left,
          consequent,
          alternate,
        });
        continue;
      }

      if (this.isAssignmentOperator(token.value)) {
        this.advance();
        const right = this.parseExpression(precedence - 1);
        left = this.createNode<AssignmentExpression>('AssignmentExpression', token, {
          operator: token.value as AssignmentOperator,
          left: left as Pattern | MemberExpression,
          right,
        });
        continue;
      }

      if (this.isBinaryOperator(token.value)) {
        this.advance();
        const right = this.parseExpression(precedence + 1);
        left = this.createNode<BinaryExpression>('BinaryExpression', token, {
          operator: token.value as BinaryOperator,
          left,
          right,
        });
        continue;
      }

      if (this.isLogicalOperator(token.value)) {
        this.advance();
        const right = this.parseExpression(precedence + 1);
        left = this.createNode<LogicalExpression>('LogicalExpression', token, {
          operator: token.value as LogicalOperator,
          left,
          right,
        });
        continue;
      }

      if (token.value === ',' && minPrecedence === 0) {
        this.advance();
        const right = this.parseExpression(1);
        if (left.type === 'SequenceExpression') {
          (left as SequenceExpression).expressions.push(right);
        } else {
          left = this.createNode<SequenceExpression>('SequenceExpression', token, {
            expressions: [left, right],
          });
        }
        continue;
      }

      break;
    }

    return left;
  }

  private parsePrefix(): Expression {
    const token = this.current();

    if (this.isUnaryOperator(token.value)) {
      this.advance();
      const argument = this.parseExpression(15);
      return this.createNode<UnaryExpression>('UnaryExpression', token, {
        operator: token.value as UnaryOperator,
        prefix: true,
        argument,
      });
    }

    if (token.value === '++' || token.value === '--') {
      this.advance();
      const argument = this.parseExpression(15);
      return this.createNode<UpdateExpression>('UpdateExpression', token, {
        operator: token.value as UpdateOperator,
        argument,
        prefix: true,
      });
    }

    if (
      this.is('async') &&
      this.peek().type === TokenType.Identifier &&
      this.peek(2).value === '=>'
    ) {
      this.advance(); // consume 'async'
      const asyncToken = this.tokens[this.pos - 1];
      const id = this.parseIdentifier();
      this.expect('=>');
      const arrowFn = this.parseArrowFunctionBody([id], asyncToken);
      arrowFn.async = true;
      return arrowFn;
    }

    if (this.is('async') && this.peek().value === '(') {
      const savedPos = this.pos;
      this.advance(); // consume 'async'
      this.advance(); // consume '('

      const params: Pattern[] = [];
      let isArrowFunction = false;

      if (this.is(')')) {
        this.advance(); // consume ')'
        if (this.match('=>')) {
          isArrowFunction = true;
        }
      } else {
        params.push(this.parsePattern());
        while (this.match(',')) {
          if (this.is(')')) break;
          params.push(this.parsePattern());
        }
        if (this.match(')')) {
          if (this.match('=>')) {
            isArrowFunction = true;
          }
        }
      }

      if (isArrowFunction) {
        const asyncToken = this.tokens[savedPos];
        const arrowFn = this.parseArrowFunctionBody(params, asyncToken);
        arrowFn.async = true;
        return arrowFn;
      }

      this.pos = savedPos;
    }

    if (this.is('(')) {
      const savedPos = this.pos;
      this.advance(); // consume '('

      const params: Pattern[] = [];
      let isArrowFunction = false;

      if (this.is(')')) {
        this.advance(); // consume ')'
        if (this.match('=>')) {
          isArrowFunction = true;
        }
      } else {
        try {
          params.push(this.parsePattern());

          if (this.match(',')) {
            // Multiple params - could be arrow function
            while (!this.is(')') && !this.isType(TokenType.EOF)) {
              params.push(this.parsePattern());
              if (!this.match(',')) break;
            }
            this.expect(')');
            this.expect('=>');
            isArrowFunction = true;
          } else if (this.match(')')) {
            if (this.match('=>')) {
              isArrowFunction = true;
            }
          }
        } catch (e) {
          this.pos = savedPos;
        }
      }

      if (isArrowFunction) {
        return this.parseArrowFunctionBody(params, this.tokens[Math.max(0, this.pos - 1)]);
      }

      this.pos = savedPos;
      this.advance(); // consume '('
      const expr = this.parseExpression(0);
      this.expect(')');
      return this.parsePostfix(expr);
    }

    if (this.is('[')) {
      const arrExpr = this.parseArrayExpression();
      return this.parsePostfix(arrExpr);
    }

    if (this.is('{')) {
      const objExpr = this.parseObjectExpression();
      return this.parsePostfix(objExpr);
    }

    if (this.isType(TokenType.Template)) {
      const templateExpr = this.parseTemplateLiteral();
      return this.parsePostfix(templateExpr);
    }

    if (this.is('class')) {
      const classExpr = this.parseClassExpression();
      return this.parsePostfix(classExpr);
    }

    if (token.value === 'new' && token.type === TokenType.Keyword) {
      const newToken = this.advance();

      const expression = this.parseExpression(17);

      let callee: Expression;
      let args: Array<Expression | SpreadElement> = [];

      if (expression.type === 'CallExpression' || expression.type === 'MemberExpression') {
        // Flatten the postfix chain (outermost first) down to its base.
        const chain: Expression[] = [];
        let cursor: Expression = expression;
        while (cursor.type === 'CallExpression' || cursor.type === 'MemberExpression') {
          chain.push(cursor);
          cursor =
            cursor.type === 'CallExpression'
              ? (cursor as SimpleCallExpression).callee
              : (cursor as MemberExpression).object;
        }

        // `new` binds to the first call applied in the postfix chain, i.e.
        // the innermost one (closest to the base).
        let callIndex = -1;
        for (let i = chain.length - 1; i >= 0; i--) {
          if (chain[i].type === 'CallExpression') {
            callIndex = i;
            break;
          }
        }

        if (callIndex === -1) {
          throw new SyntaxError(
            `Expected call expression for operator new at ${newToken.line}:${newToken.column}`
          );
        }

        const newCall = chain[callIndex] as SimpleCallExpression;
        callee = newCall.callee;
        args = newCall.arguments;

        const newExpression = this.createNode<NewExpression>('NewExpression', newToken, {
          callee,
          arguments: args,
        });

        // Anything left in the chain applies to the new instance, so
        // `new A().m()` parses as `(new A()).m()`.
        let replacement: Expression = newExpression;
        for (let i = callIndex - 1; i >= 0; i--) {
          const node = chain[i];
          if (node.type === 'CallExpression') {
            (node as SimpleCallExpression).callee = replacement;
          } else {
            (node as MemberExpression).object = replacement;
          }
          replacement = node;
        }

        return replacement;
      }

      throw new SyntaxError(
        `Expected call expression for operator new at ${newToken.line}:${newToken.column}`
      );
    }

    if (this.is('import') && this.peek().value === '(') {
      this.advance(); // consume 'import'
      const importToken = this.tokens[this.pos - 1];
      this.expect('(');
      const source = this.parseExpression();
      let options: Expression | null = null;
      if (this.match(',')) {
        options = this.parseExpression();
      }
      this.expect(')');
      const importExpr = this.createNode<ImportExpression>('ImportExpression', importToken, {
        source,
        options,
      });
      return this.parsePostfix(importExpr);
    }

    if (this.is('await')) {
      const awaitToken = this.advance(); // consume 'await'
      const argument = this.parseExpression(15);
      const awaitExpr = this.createNode<AwaitExpression>('AwaitExpression', awaitToken, {
        argument,
      });
      return this.parsePostfix(awaitExpr);
    }

    if (this.is('this')) {
      const thisToken = this.advance(); // consume 'this'
      const thisExpr = this.createNode<ThisExpression>('ThisExpression', thisToken);
      return this.parsePostfix(thisExpr);
    }

    if (this.is('super')) {
      const superToken = this.advance(); // consume 'super'
      const superExpr = this.createNode<Super>('Super', superToken);
      return this.parsePostfix(superExpr);
    }

    if (this.is('static')) {
      const staticToken = this.advance(); // consume 'static'
      const staticExpr = this.createNode<Static>('Static', staticToken);
      return this.parsePostfix(staticExpr);
    }

    if (
      this.current().type === TokenType.Number ||
      this.current().type === TokenType.String ||
      this.is('true') ||
      this.is('false') ||
      this.is('null') ||
      this.is('undefined')
    ) {
      const literalExpr = this.parseLiteral();
      return this.parsePostfix(literalExpr);
    }

    if (this.current().type === TokenType.Identifier) {
      const id = this.parseIdentifier();

      if (this.match('=>')) {
        return this.parseArrowFunctionBody([id], this.tokens[this.pos - 1]);
      }

      return this.parsePostfix(id);
    }

    throw new SyntaxError(
      `Unexpected token "${token.value}" in expression at ${token.line}:${token.column}`
    );
  }

  private parseArrowFunctionBody(
    params: Pattern[],
    startToken: Token,
    id?: Identifier
  ): ArrowFunctionExpression {
    let body: BlockStatement | Expression;
    let expression = false;

    if (this.match('{')) {
      const statements: Statement[] = [];
      while (!this.is('}') && !this.isType(TokenType.EOF)) {
        statements.push(this.parseStatement());
      }
      this.expect('}');
      body = this.createNode<BlockStatement>('BlockStatement', startToken, { body: statements });
    } else {
      // Arrow expression body is an `AssignmentExpression`, not a full comma /
      // `SequenceExpression`. Using `parseExpression(1)` stops at a top-level
      // comma, so in `f((a, b) => a + b, 0)` the `, 0` is the next *argument*
      // rather than being swallowed into the arrow body.
      body = this.parseExpression(1);
      expression = true;
    }

    return this.createNode<ArrowFunctionExpression>('ArrowFunctionExpression', startToken, {
      id,
      params,
      body,
      expression,
      async: false,
    });
  }

  private parseArrayExpression(): ArrayExpression {
    const startToken = this.expect('[');
    const elements: Array<Expression | SpreadElement | null> = [];

    while (!this.is(']') && !this.isType(TokenType.EOF)) {
      if (this.match(',')) {
        elements.push(null);
      } else if (this.match('...')) {
        const spreadToken = this.tokens[this.pos - 1];
        const argument = this.parseExpression(1);
        elements.push(this.createNode<SpreadElement>('SpreadElement', spreadToken, { argument }));
        if (!this.match(',')) break;
      } else {
        elements.push(this.parseExpression(1));
        if (!this.match(',')) break;
      }
    }

    this.expect(']');
    return this.createNode<ArrayExpression>('ArrayExpression', startToken, { elements });
  }

  private parseObjectExpression(): ObjectExpression {
    const startToken = this.expect('{');
    const properties: Array<Property | SpreadElement> = [];

    while (!this.is('}') && !this.isType(TokenType.EOF)) {
      const propStartToken = this.current();

      if (this.match('...')) {
        const argument = this.parseExpression(1);
        properties.push(
          this.createNode<SpreadElement>('SpreadElement', propStartToken, { argument })
        );
      } else {
        let kind: 'init' | 'get' | 'set' = 'init';
        let method = false;
        let shorthand = false;
        let computed = false;
        let key: Expression;
        let value: Expression | Pattern;

        if (this.match('get')) {
          kind = 'get';
        } else if (this.match('set')) {
          kind = 'set';
        }

        if (this.match('[')) {
          computed = true;
          key = this.parseExpression(1);
          this.expect(']');
        } else if (this.current().type === TokenType.String) {
          key = this.parseLiteral();
        } else if (this.current().type === TokenType.Number) {
          key = this.parseLiteral();
        } else {
          key = this.parseIdentifier();
        }

        if (this.match('(')) {
          method = true;
          const params = this.parseParams();
          this.expect(')');
          const body = this.parseBlockStatement();
          value = this.createNode<FunctionExpression>('FunctionExpression', propStartToken, {
            params,
            body,
            async: false,
          });
        } else if (this.match(':')) {
          value = this.parseExpression(1);
        } else if (this.match('=')) {
          throw new SyntaxError(
            `Unexpected token '=' at (${this.current().line}:${this.current().column})`
          );
        } else {
          shorthand = true;
          value = key as Expression;
        }

        properties.push(
          this.createNode<Property>('Property', propStartToken, {
            key,
            value,
            kind,
            method,
            shorthand,
            computed,
          })
        );
      }

      if (!this.match(',')) break;
    }

    this.expect('}');
    return this.createNode<ObjectExpression>('ObjectExpression', startToken, { properties });
  }

  private parseTemplateLiteral(): TemplateLiteral {
    const token = this.advance();
    const raw = token.raw || token.value;

    const quasis: TemplateElement[] = [];
    const expressions: Expression[] = [];

    let text = '';
    let index = 1;

    while (index < raw.length - 1) {
      const ch = raw[index];

      if (ch === '$' && raw[index + 1] === '{') {
        quasis.push({
          type: 'TemplateElement',
          value: text,
          raw: text,
          tail: false,
          loc: {
            start: { line: token.line, column: token.column + index - text.length },
            end: { line: token.line, column: token.column + index },
          },
        });

        index += 2;

        const exprStart = index;
        let braceDepth = 1;
        let exprText = '';

        while (index < raw.length && braceDepth > 0) {
          const exprCh = raw[index];

          if (exprCh === '{') braceDepth++;
          if (exprCh === '}') braceDepth--;

          if (braceDepth > 0) {
            exprText += exprCh;
          }

          index++;
        }

        if (braceDepth !== 0) {
          throw new SyntaxError(
            `Unterminated template expression at ${token.line}:${token.column}`
          );
        }

        const exprParser = new Parser(exprText);
        const exprProgram = exprParser.parseProgram();

        if (exprProgram.body.length === 0) {
          throw new SyntaxError(`Empty template expression at ${token.line}:${token.column}`);
        }

        const exprStatement = exprProgram.body[0];

        if (exprStatement.type !== 'ExpressionStatement') {
          throw new SyntaxError(`Invalid template expression at ${token.line}:${token.column}`);
        }

        expressions.push(exprStatement.expression);

        text = '';
        continue;
      }

      if (ch === '\\') {
        const next = raw[index + 1];

        switch (next) {
          case 'n':
            text += '\n';
            break;
          case 't':
            text += '\t';
            break;
          case 'r':
            text += '\r';
            break;
          case '0':
            text += '\0';
            break;
          case 'b':
            text += '\b';
            break;
          case 'f':
            text += '\f';
            break;
          case 'v':
            text += '\v';
            break;
          case '\\':
            text += '\\';
            break;
          case '`':
            text += '`';
            break;
          case '$':
            text += '$';
            break;
          case '{':
            text += '{';
            break;
          default:
            text += next;
        }

        index += 2;
        continue;
      }

      text += ch;
      index++;
    }

    quasis.push({
      type: 'TemplateElement',
      value: text,
      raw: text,
      tail: true,
      loc: {
        start: { line: token.line, column: token.column + index - text.length },
        end: { line: token.line, column: token.column + raw.length - 1 },
      },
    });

    return {
      type: 'TemplateLiteral',
      quasis,
      expressions,
      loc: {
        start: { line: token.line, column: token.column },
        end: { line: token.line, column: token.column + raw.length },
      },
    };
  }

  private parsePostfix(left: Expression): Expression {
    while (true) {
      if (this.match('.')) {
        const dotToken = this.tokens[this.pos - 1];
        if (FORBIDDEN_MEMBERS.has(this.current().value)) {
          throw new SyntaxError(
            `Forbidden member access to "${this.current().value}" at ${this.current().line}:${this.current().column}`
          );
        }
        const property = this.parseIdentifier();
        left = this.createNode<MemberExpression>('MemberExpression', dotToken, {
          object: left,
          property,
          computed: false,
          optional: false,
        });
        continue;
      }

      if (this.match('?.(')) {
        const parenToken = this.tokens[this.pos - 1];
        const args = this.parseArguments();
        this.expect(')');
        left = this.createNode<SimpleCallExpression>('CallExpression', parenToken, {
          callee: left,
          arguments: args,
          optional: true,
        });
        continue;
      }

      if (this.match('?.[')) {
        const bracketToken = this.tokens[this.pos - 1];
        const property = this.parseExpression();
        this.expect(']');

        if (
          property.type === 'Literal' &&
          typeof property.value === 'string' &&
          FORBIDDEN_MEMBERS.has(property.value)
        ) {
          throw new SyntaxError(
            `Forbidden member access to "${property.value}" at ${bracketToken.line}:${bracketToken.column}`
          );
        }

        left = this.createNode<MemberExpression>('MemberExpression', bracketToken, {
          object: left,
          property,
          computed: true,
          optional: true,
        });
        continue;
      }

      if (this.match('?.')) {
        const dotToken = this.tokens[this.pos - 1];
        if (FORBIDDEN_MEMBERS.has(this.current().value)) {
          throw new SyntaxError(
            `Forbidden member access to "${this.current().value}" at ${this.current().line}:${this.current().column}`
          );
        }

        const property = this.parseIdentifier();
        left = this.createNode<MemberExpression>('MemberExpression', dotToken, {
          object: left,
          property,
          computed: false,
          optional: true,
        });
        continue;
      }

      if (this.match('[')) {
        const bracketToken = this.tokens[this.pos - 1];
        const property = this.parseExpression();
        this.expect(']');
        if (
          property.type === 'Literal' &&
          typeof property.value === 'string' &&
          FORBIDDEN_MEMBERS.has(property.value)
        ) {
          throw new SyntaxError(
            `Forbidden member access to "${property.value}" at ${bracketToken.line}:${bracketToken.column}`
          );
        }
        left = this.createNode<MemberExpression>('MemberExpression', bracketToken, {
          object: left,
          property,
          computed: true,
          optional: false,
        });
        continue;
      }

      if (this.match('(')) {
        const parenToken = this.tokens[this.pos - 1];
        const args = this.parseArguments();
        this.expect(')');
        left = this.createNode<SimpleCallExpression>('CallExpression', parenToken, {
          callee: left,
          arguments: args,
          optional: false,
        });
        continue;
      }

      if (this.match('++') || this.match('--')) {
        const opToken = this.tokens[this.pos - 1];
        left = this.createNode<UpdateExpression>('UpdateExpression', opToken, {
          operator: opToken.value as UpdateOperator,
          argument: left,
          prefix: false,
        });
        continue;
      }

      break;
    }

    return left;
  }

  private parseArguments(): Array<Expression | SpreadElement> {
    const args: Array<Expression | SpreadElement> = [];
    while (!this.is(')') && !this.isType(TokenType.EOF)) {
      if (this.match('...')) {
        const spreadToken = this.tokens[this.pos - 1];
        const argument = this.parseExpression(1);
        args.push(this.createNode<SpreadElement>('SpreadElement', spreadToken, { argument }));
      } else {
        args.push(this.parseExpression(1));
      }
      if (!this.match(',')) break;
    }
    return args;
  }

  private getPrecedence(token: Token): number {
    switch (token.value) {
      case '=':
      case '+=':
      case '-=':
      case '*=':
      case '/=':
      case '%=':
      case '**=':
      case '<<=':
      case '>>=':
      case '>>>=':
      case '|=':
      case '^=':
      case '&=':
      case '||=':
      case '&&=':
      case '??=':
        return 1;
      case '?':
        return 2;
      case '??':
        return 3;
      case '||':
        return 4;
      case '&&':
        return 5;
      case '|':
        return 6;
      case '^':
        return 7;
      case '&':
        return 8;
      case '==':
      case '!=':
      case '===':
      case '!==':
        return 9;
      case '<':
      case '<=':
      case '>':
      case '>=':
      case 'in':
      case 'instanceof':
        return 10;
      case '<<':
      case '>>':
      case '>>>':
        return 11;
      case '+':
      case '-':
        return 12;
      case '*':
      case '/':
      case '%':
        return 13;
      case '**':
        return 14;
      default:
        return -1;
    }
  }

  private isAssignmentOperator(op: string): boolean {
    return [
      '=',
      '+=',
      '-=',
      '*=',
      '/=',
      '%=',
      '**=',
      '<<=',
      '>>=',
      '>>>=',
      '|=',
      '^=',
      '&=',
      '||=',
      '&&=',
      '??=',
    ].includes(op);
  }

  private isBinaryOperator(op: string): boolean {
    return [
      '==',
      '!=',
      '===',
      '!==',
      '<',
      '<=',
      '>',
      '>=',
      '<<',
      '>>',
      '>>>',
      '+',
      '-',
      '*',
      '/',
      '%',
      '**',
      '|',
      '^',
      '&',
      'in',
      'instanceof',
    ].includes(op);
  }

  private isLogicalOperator(op: string): boolean {
    return ['||', '&&', '??'].includes(op);
  }

  private isUnaryOperator(op: string): boolean {
    return ['-', '+', '!', '~', 'typeof', 'delete'].includes(op);
  }

  private isValidIdentifierKeyword(keyword: string): boolean {
    return keyword === 'var';
  }
}

export function parse(source: string): Program {
  const parser = new Parser(source);
  return parser.parseProgram();
}
