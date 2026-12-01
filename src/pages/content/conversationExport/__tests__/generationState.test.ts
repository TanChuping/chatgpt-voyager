import { describe, expect, it } from 'vitest';

import { isChatGptResponseGenerating } from '../generationState';

describe('isChatGptResponseGenerating', () => {
  it('detects ChatGPT stop controls while a response is streaming', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button data-testid="stop-button">Stop</button>';
    expect(isChatGptResponseGenerating(root)).toBe(true);
  });

  it('returns false after the stop control is removed', () => {
    const root = document.createElement('div');
    root.innerHTML = '<button data-testid="send-button">Send</button>';
    expect(isChatGptResponseGenerating(root)).toBe(false);
  });
});

it('ignores a stop button left behind on an inactive ChatGPT page', () => {
  document.body.innerHTML = '<section data-app-shell-active-page="false"><button data-testid="stop-button"></button></section><section data-app-shell-active-page="true"></section>';
  expect(isChatGptResponseGenerating()).toBe(false);
  document.body.replaceChildren();
});
