import { describe, it, expect } from 'vitest';
import { Fragment, Schema, Slice } from '@tiptap/pm/model';
import {
  stripHtmlTagsFromMarkdown,
  stripNonMarkdownMarksFromSlice,
} from './readingCopyService';

const testSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      group: 'block',
      content: 'inline*',
      toDOM: () => ['p', 0],
    },
    heading: {
      attrs: { level: { default: 1 } },
      group: 'block',
      content: 'inline*',
      toDOM: (node) => [`h${node.attrs.level}`, 0],
    },
    codeBlock: {
      group: 'block',
      content: 'text*',
      marks: '',
      code: true,
      attrs: { language: { default: '' } },
      toDOM: () => ['pre', ['code', 0]],
    },
    text: {
      group: 'inline',
    },
  },
  marks: {
    bold: { toDOM: () => ['strong', 0] },
    italic: { toDOM: () => ['em', 0] },
    strike: { toDOM: () => ['s', 0] },
    code: { toDOM: () => ['code', 0] },
    link: {
      attrs: { href: { default: '' } },
      toDOM: (mark) => ['a', { href: mark.attrs.href }, 0],
    },
    customHighlight: {
      attrs: { color: { default: 'yellow' }, id: { default: null } },
      toDOM: (mark) => ['mark', { class: mark.attrs.color }, 0],
    },
    underline: { toDOM: () => ['u', 0] },
    subscript: { toDOM: () => ['sub', 0] },
    superscript: { toDOM: () => ['sup', 0] },
    textStyle: {
      attrs: { color: { default: null } },
      toDOM: () => ['span', 0],
    },
  },
});

describe('readingCopyService', () => {
  describe('stripNonMarkdownMarksFromSlice', () => {
    it('remove customHighlight, underline, subscript, superscript e textStyle preservando marks Markdown', () => {
      const highlight = testSchema.marks.customHighlight.create({ color: 'yellow', id: 'hl-1' });
      const bold = testSchema.marks.bold.create();
      const italic = testSchema.marks.italic.create();
      const strike = testSchema.marks.strike.create();
      const code = testSchema.marks.code.create();
      const link = testSchema.marks.link.create({ href: 'https://example.com' });
      const underline = testSchema.marks.underline.create();
      const sub = testSchema.marks.subscript.create();
      const sup = testSchema.marks.superscript.create();
      const textStyle = testSchema.marks.textStyle.create({ color: 'red' });

      const p = testSchema.nodes.paragraph.create(null, [
        testSchema.text('grifado e negrito', [highlight, bold]),
        testSchema.text(' sublinhado', [underline, italic]),
        testSchema.text(' tachado', [strike, textStyle]),
        testSchema.text(' H2O', [sub]),
        testSchema.text(' x2', [sup]),
        testSchema.text(' inlineCode', [code, highlight]),
        testSchema.text(' link', [link, highlight]),
      ]);

      const originalSlice = new Slice(Fragment.from(p), 1, 1);
      const stripped = stripNonMarkdownMarksFromSlice(originalSlice);

      expect(stripped).not.toBe(originalSlice);
      expect(stripped.openStart).toBe(1);
      expect(stripped.openEnd).toBe(1);

      const resultParagraph = stripped.content.firstChild!;
      const collected: Array<{ text: string; marks: string[] }> = [];
      resultParagraph.forEach((child) => {
        collected.push({
          text: child.text || '',
          marks: child.marks.map((m) => m.type.name),
        });
      });

      expect(collected).toEqual([
        { text: 'grifado e negrito', marks: ['bold'] },
        { text: ' sublinhado', marks: ['italic'] },
        { text: ' tachado', marks: ['strike'] },
        { text: ' H2O x2', marks: [] },
        { text: ' inlineCode', marks: ['code'] },
        { text: ' link', marks: ['link'] },
      ]);

      // Garante imutabilidade do slice original
      const originalFirstChild = originalSlice.content.firstChild!.firstChild!;
      expect(originalFirstChild.marks.map((m) => m.type.name)).toEqual([
        'bold',
        'customHighlight',
      ]);
    });

    it('preserva texto literal <mark> dentro de codeBlock e inline code', () => {
      const code = testSchema.marks.code.create();
      const highlight = testSchema.marks.customHighlight.create({ color: 'blue', id: 'hl-2' });

      const p = testSchema.nodes.paragraph.create(null, [
        testSchema.text('<mark>literal</mark>', [code, highlight]),
      ]);
      const cb = testSchema.nodes.codeBlock.create(
        { language: 'html' },
        testSchema.text('<mark class="yellow">exemplo</mark>')
      );

      const slice = new Slice(Fragment.from([p, cb]), 0, 0);
      const stripped = stripNonMarkdownMarksFromSlice(slice);

      const strippedP = stripped.content.child(0);
      expect(strippedP.firstChild!.text).toBe('<mark>literal</mark>');
      expect(strippedP.firstChild!.marks.map((m) => m.type.name)).toEqual(['code']);

      const strippedCb = stripped.content.child(1);
      expect(strippedCb.textContent).toBe('<mark class="yellow">exemplo</mark>');
    });

    it('retorna o mesmo Slice quando não há marks não-Markdown', () => {
      const bold = testSchema.marks.bold.create();
      const p = testSchema.nodes.paragraph.create(null, [testSchema.text('texto limpo', [bold])]);
      const slice = new Slice(Fragment.from(p), 1, 1);

      expect(stripNonMarkdownMarksFromSlice(slice)).toBe(slice);
    });
  });

  describe('stripHtmlTagsFromMarkdown', () => {
    it('remove <mark>, <u>, <sub>, <sup> e <span> mantendo formatações Markdown', () => {
      const input = [
        '# Título com <mark class="yellow" data-id="hl-1">grifo</mark>',
        '',
        'Texto **negrito** e *itálico* com <u>sublinhado</u>, ~~tachado~~ e [link](https://a.com).',
        'Fórmula H<sub>2</sub>O e x<sup>2</sup> com <span style="color: red">cor</span>.',
      ].join('\n');

      expect(stripHtmlTagsFromMarkdown(input)).toBe(
        [
          '# Título com grifo',
          '',
          'Texto **negrito** e *itálico* com sublinhado, ~~tachado~~ e [link](https://a.com).',
          'Fórmula H2O e x2 com cor.',
        ].join('\n')
      );
    });

    it('preserva tags HTML dentro de blocos de código cercados e código inline', () => {
      const input = [
        'Use `<mark class="yellow">tag</mark>` ou ``<span>inline</span>`` no texto, mas <mark>não aqui</mark>.',
        '',
        '```html',
        '<mark data-id="hl-1" class="yellow">Bloco de código</mark>',
        '<u>Mantido</u>',
        '```',
        '',
        '~~~~markdown',
        '<span style="color: blue">Outro bloco</span>',
        '~~~~',
        '',
        'Texto final com `crase` e <mark>grifo removido</mark>.',
      ].join('\n');

      expect(stripHtmlTagsFromMarkdown(input)).toBe(
        [
          'Use `<mark class="yellow">tag</mark>` ou ``<span>inline</span>`` no texto, mas não aqui.',
          '',
          '```html',
          '<mark data-id="hl-1" class="yellow">Bloco de código</mark>',
          '<u>Mantido</u>',
          '```',
          '',
          '~~~~markdown',
          '<span style="color: blue">Outro bloco</span>',
          '~~~~',
          '',
          'Texto final com `crase` e grifo removido.',
        ].join('\n')
      );
    });

    it('trata string vazia e crase sem fechamento sem quebrar', () => {
      expect(stripHtmlTagsFromMarkdown('')).toBe('');
      expect(stripHtmlTagsFromMarkdown('Texto com `crase solta e <mark>grifo</mark>')).toBe(
        'Texto com `crase solta e grifo'
      );
    });
  });
});
