import { Fragment, Node as ProseMirrorNode, Slice } from '@tiptap/pm/model';

const MARKDOWN_NATIVE_MARK_NAMES = new Set([
  'bold',
  'italic',
  'strike',
  'code',
  'link',
]);

const INLINE_HTML_TAG_REGEX = /<\/?(?:mark|u|sub|sup|span)\b[^>]*>/gi;

interface FragmentStripResult {
  readonly fragment: Fragment;
  readonly changed: boolean;
}

function stripMarksFromNode(node: ProseMirrorNode): { node: ProseMirrorNode; changed: boolean } {
  const filteredMarks = node.marks.filter((mark) =>
    MARKDOWN_NATIVE_MARK_NAMES.has(mark.type.name)
  );
  const marksChanged = filteredMarks.length !== node.marks.length;

  let nextNode = node;
  let contentChanged = false;

  if (node.content.size > 0) {
    const contentResult = stripMarksFromFragment(node.content);
    if (contentResult.changed) {
      nextNode = nextNode.copy(contentResult.fragment);
      contentChanged = true;
    }
  }

  if (marksChanged) {
    nextNode = nextNode.mark(filteredMarks);
  }

  return {
    node: nextNode,
    changed: marksChanged || contentChanged,
  };
}

function stripMarksFromFragment(fragment: Fragment): FragmentStripResult {
  const children: ProseMirrorNode[] = [];
  let changed = false;

  fragment.forEach((node) => {
    const stripped = stripMarksFromNode(node);
    if (stripped.changed) {
      changed = true;
    }
    children.push(stripped.node);
  });

  if (!changed) {
    return { fragment, changed: false };
  }

  return {
    fragment: Fragment.fromArray(children),
    changed: true,
  };
}

/**
 * Remove de um `Slice` do ProseMirror os marks não pertencentes à sintaxe
 * nativa de Markdown (ex.: `<mark>`, `<u>`, `<sub>`, `<sup>`, `textStyle`),
 * preservando negrito, itálico, tachado, código inline e links.
 */
export function stripNonMarkdownMarksFromSlice(slice: Slice): Slice {
  const result = stripMarksFromFragment(slice.content);
  if (!result.changed) {
    return slice;
  }

  return new Slice(result.fragment, slice.openStart, slice.openEnd);
}

function findMatchingBacktickClose(line: string, startAfterOpen: number, tickCount: number): number {
  let pos = startAfterOpen;
  while (pos < line.length) {
    if (line[pos] !== '`') {
      pos += 1;
      continue;
    }
    let runLen = 0;
    while (pos + runLen < line.length && line[pos + runLen] === '`') {
      runLen += 1;
    }
    if (runLen === tickCount) {
      return pos;
    }
    pos += runLen;
  }
  return -1;
}

function stripHtmlTagsOutsideInlineCode(line: string): string {
  if (!line.includes('<')) return line;

  let result = '';
  let cursor = 0;

  while (cursor < line.length) {
    const tickIdx = line.indexOf('`', cursor);
    if (tickIdx === -1) {
      result += line.slice(cursor).replace(INLINE_HTML_TAG_REGEX, '');
      break;
    }

    if (tickIdx > cursor) {
      result += line.slice(cursor, tickIdx).replace(INLINE_HTML_TAG_REGEX, '');
    }

    let tickCount = 0;
    while (tickIdx + tickCount < line.length && line[tickIdx + tickCount] === '`') {
      tickCount += 1;
    }

    const closeIdx = findMatchingBacktickClose(line, tickIdx + tickCount, tickCount);
    if (closeIdx === -1) {
      result += line.slice(tickIdx, tickIdx + tickCount);
      cursor = tickIdx + tickCount;
      continue;
    }

    const codeSpanEnd = closeIdx + tickCount;
    result += line.slice(tickIdx, codeSpanEnd);
    cursor = codeSpanEnd;
  }

  return result;
}

function isClosingFence(trimmedLine: string, fenceChar: string, fenceLength: number): boolean {
  if (!trimmedLine.startsWith(fenceChar.repeat(fenceLength))) {
    return false;
  }
  const rest = trimmedLine.slice(fenceLength);
  return new RegExp(`^${fenceChar}*\\s*$`).test(rest);
}

/**
 * Remove tags HTML inline de formatação (`<mark>`, `<u>`, `<sub>`, `<sup>`, `<span>`)
 * de um texto Markdown, preservando intacto o conteúdo dentro de blocos de código
 * cercados e trechos de código inline.
 */
export function stripHtmlTagsFromMarkdown(markdown: string): string {
  if (!markdown) return markdown;

  const lines = markdown.split(/\r?\n/);
  let inCodeFence = false;
  let fenceChar = '';
  let fenceLength = 0;

  const processed = lines.map((line) => {
    const trimmed = line.trimStart();

    if (inCodeFence) {
      if (isClosingFence(trimmed, fenceChar, fenceLength)) {
        inCodeFence = false;
        fenceChar = '';
        fenceLength = 0;
      }
      return line;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (openMatch) {
      inCodeFence = true;
      fenceChar = openMatch[1][0];
      fenceLength = openMatch[1].length;
      return line;
    }

    return stripHtmlTagsOutsideInlineCode(line);
  });

  return processed.join('\n');
}
