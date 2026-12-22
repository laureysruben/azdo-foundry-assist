const BLOCK_ELEMENTS = 'address,blockquote,div,h1,h2,h3,h4,h5,h6,li,ol,p,pre,table,tr,ul';

/** Azure DevOps stores descriptions as HTML; the model only needs the text. */
export function htmlToText(html: string): string {
  // DOMParser does not run scripts or load images.
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  body.querySelectorAll('script,style').forEach((element) => element.remove());
  body.querySelectorAll('br').forEach((element) => element.replaceWith('\n'));
  body.querySelectorAll(BLOCK_ELEMENTS).forEach((element) => {
    element.before('\n');
    element.after('\n');
  });
  return (body.textContent ?? '')
    .replaceAll('\u00a0', ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');
}
