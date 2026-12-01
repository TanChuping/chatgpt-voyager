import { expect, it } from 'vitest';
import { extractPlainTitle } from '../compactTitle';

it.each([
  ['', ''],
  ['   \n\t', ''],
  ['# 译文\n英文入门。', '译文'],
  ['###### Deep heading', 'Deep heading'],
  ['- first bullet\nrest', 'first bullet'],
  ['* starred bullet', 'starred bullet'],
  ['1. first step', 'first step'],
  ['>>> triple quoted', 'triple quoted'],
  ['**bold title**', 'bold title'],
  ['__underline title__', 'underline title'],
  ['\n\n实际标题\n更多内容', '实际标题'],
  ['# Translate: English → Chinese', 'Translate: English → Chinese'],
  ['issue #586 repro', 'issue #586 repro'],
  ['***', '***'],
])('extracts a compact title from %j', (body, title) => {
  expect(extractPlainTitle(body)).toBe(title);
});
