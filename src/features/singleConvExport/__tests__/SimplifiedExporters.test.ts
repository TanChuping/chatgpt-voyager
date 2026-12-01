import { beforeEach, expect, it, vi } from 'vitest';

import { installEnglishLocale } from '@/tests/localeFixture';
import type { LinearConversation, LinearMessage } from '../../conversationApi/types';
import { toHtml, toHtmlBlobParts } from '../HtmlExporter';
import { toJsonSimple } from '../JsonSimpleExporter';
import { toMarkdown } from '../MarkdownExporter';
import { toMarkdownSimple } from '../MarkdownSimpleExporter';

beforeEach(installEnglishLocale);

function message(role: LinearMessage['role'], text: string, extra: Partial<LinearMessage> = {}): LinearMessage {
  return { role, text, messageId: text, turnId: text, attachments: [], createTime: 1, contentType: 'text', ...extra };
}

function conversation(messages: LinearMessage[]): LinearConversation {
  return { id: 'conv-1', title: 'Large <chat>', createTime: 1, updateTime: null, messages };
}

const attachment = { name: 'paper.pdf', mimeType: 'application/pdf' };
const question = 'Solve $x^2$ <script>example()</script>';
const answer = 'Result: $$x = \\pm i$$';
const timestamp = '1970-01-01T00:00:01.000Z';

function transcript() {
  return conversation([
    message('user', question, { contentType: 'multimodal_text' }),
    message('assistant', 'noise: commentary', { channel: 'commentary' }),
    ...['code', 'thoughts', 'reasoning_recap', 'model_editable_context', 'unknown_type'].map(
      contentType => message('assistant', 'noise: ' + contentType, { contentType }),
    ),
    message('system', 'noise: system'), message('tool', 'noise: tool', { authorName: 'browser' }),
    message('assistant', answer, { channel: 'final' }),
    message('assistant', 'legacy', { channel: null, contentType: 'multimodal_text' }),
    message('assistant', 'implicit channel'), message('user', ' '), message('assistant', ''),
    message('user', '', { attachments: [attachment] }),
  ]);
}

it('keeps the complete Markdown transcript, including tool author, math and attachments', () => {
  const markdown = toMarkdown(transcript());
  for (const fragment of ['# Large <chat>', 'conv-1', '## You — ', '## ChatGPT — ', timestamp,
    question, answer, '> [browser]', '> noise: tool', '**Attachments**', attachment.name]) {
    expect(markdown).toContain(fragment);
  }
});

it('serializes visible turns only in v1 simple JSON, without mutating the capture', () => {
  const input = transcript();
  const original = JSON.stringify(input);
  const output = JSON.parse(toJsonSimple(input));
  expect(output).toEqual({ v: 1, title: input.title, createTime: timestamp, messages: [
    { role: 'user', text: question, createTime: timestamp },
    { role: 'assistant', text: answer, createTime: timestamp },
    { role: 'assistant', text: 'legacy', createTime: timestamp },
    { role: 'assistant', text: 'implicit channel', createTime: timestamp },
    { role: 'user', text: '', createTime: timestamp, attachments: [attachment] },
  ] });
  expect(JSON.stringify(input)).toBe(original);
});

it('retains the visible messages, timestamps and attachment in simple Markdown', () => {
  const markdown = toMarkdownSimple(transcript());
  expect(markdown).toContain('## You (' + timestamp + ')');
  expect(markdown).toContain('## ChatGPT (' + timestamp + ')');
  for (const text of [question, answer, 'legacy', 'implicit channel', '**Attachments**', attachment.name]) {
    expect(markdown).toContain(text);
  }
  expect(markdown).not.toContain('noise:');
});

it('renders parseable HTML with escaped user content and no hidden messages', () => {
  const html = toHtml(transcript());
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.doctype?.name).toBe('html');
  expect(doc.title).toBe('Large <chat>');
  expect(doc.querySelector('article.user pre')?.textContent).toBe(question);
  expect(doc.querySelector('article.assistant pre')?.textContent).toBe(answer);
  expect(doc.querySelector('time')?.dateTime).toBe(timestamp);
  expect(doc.querySelector('script')).toBeNull();
  expect(doc.body.textContent).not.toContain('noise:');
});

it('yields during large HTML downloads and round-trips Unicode across Blob part boundaries', async () => {
  const text = 'a'.repeat(1023) + '𠮷😀尾' + '<tag>&"'.repeat(2000);
  const yieldToMain = vi.fn(async () => {});
  const parts = await toHtmlBlobParts(conversation([message('assistant', text)]), {
    chunkSize: 1024, yieldEveryChunks: 2, yieldToMain,
  });
  expect(parts.length).toBeGreaterThan(8);
  expect(yieldToMain).toHaveBeenCalled();
  const html = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(new Blob(parts, { type: 'text/html' }));
  });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelector('meta[charset]')?.getAttribute('charset')).toBe('UTF-8');
  expect(doc.querySelector('pre.content')?.textContent).toBe(text);
  expect(doc.querySelector('tag')).toBeNull();
});
