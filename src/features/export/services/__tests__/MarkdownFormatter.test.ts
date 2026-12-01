import { beforeEach, expect, it } from 'vitest';

import { installEnglishLocale } from '@/tests/localeFixture';
import { MarkdownFormatter } from '../MarkdownFormatter';

beforeEach(installEnglishLocale);

it('exports ordered, labelled turns with their source, star, content and footer', () => {
  const url = 'https://chatgpt.com/c/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const markdown = MarkdownFormatter.format([
    { user: 'Question *one*', assistant: 'Answer with `code`', starred: false },
    { user: 'Unanswered', assistant: '', starred: true },
  ], { title: 'Test Conversation', url, exportedAt: '2025-01-15T10:30:00Z', count: 2 });

  expect(markdown).toContain('# Test Conversation');
  expect(markdown).toContain('**Date**:');
  expect(markdown).toContain('**Turns**: 2');
  expect(markdown).toContain(`[ChatGPT](${url})`);
  expect(markdown.match(/^## Turn .*$/gm)).toEqual(['## Turn 1', '## Turn 2 ⭐']);
  expect(markdown).toContain('### 👤 User\n\nQuestion *one*\n\n### 🤖 Assistant\n\nAnswer with `code`');
  expect(markdown).toContain('### 👤 User\n\nUnanswered\n\n### 🤖 Assistant\n\n_No content_');
  expect(markdown).toContain('Voyager');
  expect(markdown).toContain('Generated on');
});

it('names Markdown downloads with the GPT prefix, date and time', () => {
  expect(MarkdownFormatter.generateFilename()).toMatch(/^gpt-chat-\d{8}-\d{6}\.md$/);
});
