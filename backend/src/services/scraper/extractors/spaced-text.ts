import type { CheerioAPI } from 'cheerio';

type AnyNode = ReturnType<CheerioAPI>[number];

/**
 * Text of a DOM subtree with a space between text nodes and whitespace collapsed.
 *
 * Cheerio's `.text()` joins adjacent elements with nothing, so on minified HTML
 * `<p>Not available in store</p><p>Sold by X</p>` reads "in storeSold by X" and
 * any pattern anchored on a word boundary misses.
 */
export function getSpacedText(roots: ArrayLike<AnyNode>): string {
  const parts: string[] = [];
  const stack: AnyNode[] = Array.from(roots).reverse();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === 'text') {
      parts.push(node.data);
    } else if ('children' in node) {
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
