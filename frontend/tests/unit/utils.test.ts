// Unit tests for lib/utils.ts: cn() joins class names (clsx) and resolves Tailwind conflicts (tailwind-merge).
import test from 'node:test';
import assert from 'node:assert/strict';
import {cn} from '../../lib/utils';

test('cn: joins strings and skips false, null, undefined and empty values', () => {
  assert.equal(cn('a', false && 'b', null, undefined, '', 'c'), 'a c');
  assert.equal(cn(), '');
});

test('cn: accepts arrays and objects like clsx', () => {
  assert.equal(cn(['a', ['b']], {c: true, d: false}), 'a b c');
});

test('cn: the later Tailwind class wins a conflict, unrelated classes stay', () => {
  assert.equal(cn('p-2', 'p-4'), 'p-4');
  assert.equal(cn('px-2 py-1', 'px-6'), 'py-1 px-6');
  assert.equal(cn('text-sm font-bold', 'text-lg'), 'font-bold text-lg');
});
