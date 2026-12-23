const PLACEHOLDER = 'your-publisher';

/** The manifest with the real publisher. The switches that hide the assistant are named after it, and tfx only changes the publisher itself. */
export function forPublisher(source, publisher) {
  if (!publisher) throw new Error('Name your publisher: npm run package -w extension -- --publisher <publisher>');
  return JSON.parse(source.replaceAll(PLACEHOLDER, publisher));
}
