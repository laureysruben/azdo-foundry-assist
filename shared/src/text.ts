// Only tags that the Azure DevOps editor writes, because Markdown can hold text like List<String>.
const BREAKS = /<\/(p|div|li|tr|h[1-6]|pre|blockquote)>|<br\s*\/?>/gi;
const TAGS = /<\/?(div|p|span|ul|ol|li|b|strong|i|em|u|s|h[1-6]|table|thead|tbody|tr|td|th|img|a|pre|code|blockquote|font|hr)(\s[^<>]*)?\/?>/gi;
const ENTITIES: Readonly<Record<string, string>> = { '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };

/** Readable text for the model from a work item field. Not safe to show as HTML. */
export function fieldToText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(BREAKS, '\n')
    .replace(TAGS, '')
    .replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxLength);
}
