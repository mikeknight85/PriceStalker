import { describe, it, expect } from 'vitest';
import { logTraceSteps } from './logTrace';

describe('logTraceSteps', () => {
  it.each([
    ['an array', { trace: ['one', 'two'] }, ['one', 'two']],
    ['a string', { trace: 'one<br>two<br />three\nfour' }, ['one', 'two', 'three', 'four']],
    ['the older steps field', { steps: ['one'] }, ['one']],
    ['steps that are not strings', { trace: ['one', { a: 1 }, null] }, ['one', '{"a":1}', 'null']],
    ['an object', { trace: { a: 1 } }, []],
    ['no trace', {}, []],
    ['no details', null, []],
  ])('reads %s', (_name, details, expected) => {
    expect(logTraceSteps(details)).toEqual(expected);
  });
});
