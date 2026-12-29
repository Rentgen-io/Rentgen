export function tableCell(text: string) {
  // Keep API-controlled text literal inside a Markdown table cell.
  return text.replace(/[&<>|\\`*_~[\]]/g, (char) => `&#${char.charCodeAt(0)};`).replace(/\r\n?|\n/g, '<br>');
}
