const LIST_ITEM = /^\s*[-*•]\s+/;
const ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character);

export const listToHtml = (items: readonly string[]): string => `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;

/** Turns plain text, with "- " lists, into the HTML that Azure DevOps stores. */
export function textToHtml(text: string): string {
  const blocks: string[] = [];
  let items: string[] = [];
  const closeList = () => {
    if (items.length > 0) blocks.push(listToHtml(items));
    items = [];
  };
  for (const line of text.split('\n').filter((entry) => entry.trim() !== '')) {
    if (LIST_ITEM.test(line)) {
      items.push(line.replace(LIST_ITEM, '').trim());
    } else {
      closeList();
      blocks.push(`<div>${escapeHtml(line.trim())}</div>`);
    }
  }
  closeList();
  return blocks.join('');
}
