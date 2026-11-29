export enum TokenType {
  EOF = 'EOF',
  Identifier = 'Identifier',
  Keyword = 'Keyword',
  Number = 'Number',
  String = 'String',
  Punctuator = 'Punctuator',
  Template = 'Template',
}

export interface Token {
  type: TokenType;
  value: string;
  start: number;
  end: number;
  line: number;
  column: number;
  number?: number;
  isInt?: boolean;
  stringValue?: string;
  raw?: string;
}
