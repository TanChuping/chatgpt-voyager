import { describe, expect, it } from "vitest";
import { APP_LANGUAGES, isAppLanguage, normalizeLanguage } from "@/utils/language";
import { extractMessageDictionary } from "@/utils/localeMessages";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isTranslationKey } from "@/utils/translations";

describe('normalizeLanguage', () => {
  it('normalizes empty values to en', () => {
    expect(normalizeLanguage(undefined)).toBe('en');
    expect(normalizeLanguage(null)).toBe('en');
  });

  it('normalizes common language codes', () => {
    expect(normalizeLanguage('en')).toBe('en');
    expect(normalizeLanguage('en-US')).toBe('en');
    expect(normalizeLanguage('zh')).toBe('zh');
    expect(normalizeLanguage('zh-CN')).toBe('zh');
    expect(normalizeLanguage('zh-TW')).toBe('zh');
    expect(normalizeLanguage('zh-HK')).toBe('zh');
  });

  it('falls back to en for unknown languages', () => {
    expect(normalizeLanguage('it-IT')).toBe('en');
    expect(normalizeLanguage('ko-KR')).toBe('en');
    expect(normalizeLanguage('not-a-language')).toBe('en');
  });

  it.each([
    ['ja-JP', 'ja'],
    ['fr-CA', 'fr'],
    ['de-DE', 'de'],
    ['es-MX', 'es'],
    ['ru-RU', 'ru'],
    [' FR_ca ', 'fr'],
  ])('normalizes supported regional preference %s to %s', (input, expected) => {
    expect(normalizeLanguage(input)).toBe(expected);
  });
});

describe('isAppLanguage', () => {
  it('accepts exactly supported language tags', () => {
    for (const lang of APP_LANGUAGES) {
      expect(isAppLanguage(lang)).toBe(true);
    }
  });

  it('rejects non-canonical tags', () => {
    expect(isAppLanguage('en-US')).toBe(false);
    expect(isAppLanguage('zh-CN')).toBe(false);
    expect(isAppLanguage('ja-JP')).toBe(false);
    expect(isAppLanguage('zh_TW')).toBe(false);
    expect(isAppLanguage('')).toBe(false);
  });
});

describe('extractMessageDictionary', () => {
  it('extracts {key: {message}} into a flat dictionary', () => {
    const dict = extractMessageDictionary({
      hello: { message: 'Hello' },
      broken: { message: 123 },
      empty: {},
    });
    expect(dict).toEqual({ hello: 'Hello' });
  });

  it('handles Vite JSON dynamic import module shape', () => {
    const dict = extractMessageDictionary({
      default: {
        hello: { message: 'Hello' },
      },
    });
    expect(dict).toEqual({ hello: 'Hello' });
  });
});

const read = (lang: string) => JSON.parse(readFileSync(resolve('src/locales', lang, 'messages.json'), 'utf8')) as Record<string, { message: string }>;
const variables = (text: string) => [...text.matchAll(/\$\d+|\$[A-Z][A-Z0-9_]*\$|\{\{?\w+\}?\}/g)].map((m) => m[0]).sort();

describe('packaged seven-language dictionaries', () => {
  it('has complete nonempty keys and the same interpolation tokens in every language', () => {
    const en = read('en');
    for (const lang of APP_LANGUAGES) {
      const messages = read(lang);
      expect(Object.keys(messages).sort(), lang).toEqual(Object.keys(en).sort());
      for (const [key, value] of Object.entries(en)) {
        expect(messages[key].message.trim(), `${lang}/${key}`).not.toBe('');
        expect(variables(messages[key].message), `${lang}/${key}`).toEqual(variables(value.message));
      }
    }
  });
  it('recognizes the small startup fallback without importing complete dictionaries', () => {
    expect(isTranslationKey('extName')).toBe(true);
    expect(isTranslationKey('__not_a_real_key__')).toBe(false);
  });
});
