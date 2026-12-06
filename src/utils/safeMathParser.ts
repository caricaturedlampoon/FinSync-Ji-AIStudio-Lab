/**
 * Safe recursive-descent arithmetic expression evaluator.
 * Supports +, -, *, /, unary +/-, parentheses, and decimal numbers
 * without using Function() or eval().
 */
export function evaluateMathExpression(expr: string): number {
  const input = (expr || '').replace(/\s+/g, '');
  if (!input || !/^[0-9+\-*/.()]+$/.test(input)) {
    throw new Error('Invalid math expression');
  }
  if (input.length > 200) {
    throw new Error('Expression too long');
  }

  let pos = 0;

  const peek = () => input[pos];
  const consume = () => input[pos++];

  function parseExpression(): number {
    let left = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = consume();
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseFactor();
    while (peek() === '*' || peek() === '/') {
      const op = consume();
      const right = parseFactor();
      if (op === '/') {
        if (right === 0) throw new Error('Division by zero');
        left = left / right;
      } else {
        left = left * right;
      }
    }
    return left;
  }

  function parseFactor(): number {
    const ch = peek();
    if (ch === '+') {
      consume();
      return parseFactor();
    }
    if (ch === '-') {
      consume();
      return -parseFactor();
    }
    if (ch === '(') {
      consume();
      const val = parseExpression();
      if (peek() !== ')') {
        throw new Error('Mismatched parentheses');
      }
      consume();
      return val;
    }
    return parseNumber();
  }

  function parseNumber(): number {
    const start = pos;
    let hasDigit = false;
    let hasDot = false;
    while (pos < input.length) {
      const ch = input[pos];
      if (ch >= '0' && ch <= '9') {
        hasDigit = true;
        pos++;
      } else if (ch === '.') {
        if (hasDot) throw new Error('Invalid number');
        hasDot = true;
        pos++;
      } else {
        break;
      }
    }
    if (!hasDigit) {
      throw new Error('Expected number');
    }
    const num = Number(input.slice(start, pos));
    if (!Number.isFinite(num)) {
      throw new Error('Non-finite result');
    }
    return num;
  }

  const result = parseExpression();
  if (pos !== input.length || !Number.isFinite(result)) {
    throw new Error('Invalid math expression');
  }
  return result;
}
