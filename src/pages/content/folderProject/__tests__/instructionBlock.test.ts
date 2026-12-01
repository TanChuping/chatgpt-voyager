import { describe, expect, it } from 'vitest';

import {
  buildInstructionBlock,
  hasInstructionBlock,
  normalizeInstructionBlockText,
  stripInstructionBlock,
} from '../instructionBlock';

describe('instructionBlock', () => {
  it('builds a system instruction block with project context', () => {
    const block = buildInstructionBlock('Research', 'Always cite sources.');

    expect(block).toContain('[System Instructions]');
    expect(block).toContain('Project: Research');
    expect(block).toContain('Always cite sources.');
    expect(block).toContain('[/System Instructions]');
  });

  it('strips a prepended instruction block while preserving user text', () => {
    const text = `${buildInstructionBlock('Research', 'Always cite sources.')}User prompt`;

    expect(stripInstructionBlock(text)).toBe('User prompt');
  });

  it('detects instruction blocks after Quill-style newline normalization', () => {
    const quillText = `${buildInstructionBlock('Research', 'Always cite sources.')}`.replace(
      /\n/g,
      '\n\n',
    );

    expect(normalizeInstructionBlockText(quillText)).toContain('[System Instructions]');
    expect(hasInstructionBlock(quillText)).toBe(true);
  });
  it('strips only a generated leading block and leaves the original body bytes intact', () => {
    const draft = 'alpha\n\n[System Instructions]my sample[/System Instructions]\n\nend';
    const prefix = buildInstructionBlock('Study', 'Only this project.');
    expect(stripInstructionBlock(draft)).toBe(draft);
    expect(stripInstructionBlock(prefix + draft)).toBe(draft);
    expect(stripInstructionBlock(prefix.replace(/\n/g, '\n\n') + draft)).toBe(draft);
  });
});
