/**
 * Makes model output safe to post. A pull request could trick the model into writing an image
 * or link that sends data to another server, or into mentioning people.
 */
export function defuse(text: string): string {
  return text
    .replace(/!\[/g, '! [')
    .replace(/\](?=[([:])/g, '] ')
    .replace(/<(?=[a-z/!?])/gi, '< ')
    .replace(/@(?=<)/g, '@ ')
    .replace(/(https?|ftp):\/\//gi, '$1:// ')
    .replace(/(mailto:|www\.)(?=\S)/gi, '$1 ');
}
