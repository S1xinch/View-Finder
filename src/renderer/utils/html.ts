// For text from outside the app (OSM names) that goes into an HTML string.
export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
