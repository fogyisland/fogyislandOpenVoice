import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectLanguage, normalizeStyle, resolveLanguage } from '../src/language.js';

describe('detectLanguage', () => {
  it('recognizes Chinese text', () => {
    assert.equal(detectLanguage('今天天气真好'), 'zh');
    assert.equal(detectLanguage('你好，world'), 'zh');
  });

  it('recognizes English and other Latin text as en', () => {
    assert.equal(detectLanguage('Good morning, everyone.'), 'en');
    assert.equal(detectLanguage('Bonjour tout le monde'), 'en');
  });
});

describe('resolveLanguage', () => {
  it('auto-detects when requested', () => {
    assert.equal(resolveLanguage('auto', '这是一段中文'), 'zh');
    assert.equal(resolveLanguage('auto', 'This is English'), 'en');
  });

  it('respects an explicit choice', () => {
    assert.equal(resolveLanguage('zh', 'This is English'), 'zh');
    assert.equal(resolveLanguage('en', '这是中文'), 'en');
  });
});

describe('normalizeStyle', () => {
  it('keeps an available style', () => {
    assert.equal(normalizeStyle('whispering', ['default', 'whispering']), 'whispering');
  });

  it('falls back to the first available style', () => {
    assert.equal(normalizeStyle('unknown', ['default', 'sad']), 'default');
    assert.equal(normalizeStyle('unknown', []), 'default');
  });
});
