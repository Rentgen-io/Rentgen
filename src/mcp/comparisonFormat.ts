import i18n from 'src/i18n';

function tableCell(text: string) {
  // Keep API-controlled text literal inside a Markdown table cell.
  return text.replace(/[&<>|\\`*_~[\]]/g, (char) => `&#${char.charCodeAt(0)};`).replace(/\r\n?|\n/g, '<br>');
}

export function formatComparisonPage(rows: { name: string; issue: string }[], total: number, offset = 0) {
  const lines: string[] = [];
  if (offset === 0) {
    lines.push(`## ${i18n.t('comparison.title')}`, '', `### ${i18n.t('comparison.potentialBugs')}`, '');
    if (total === 0) lines.push(i18n.t('comparison.noPotentialBugs'));
    else lines.push(`| ${i18n.t('tables.name')} | ${i18n.t('tables.description')} |`, '| --- | --- |');
  }
  for (const row of rows) lines.push(`| ${tableCell(row.name)} | ${tableCell(row.issue)} |`);
  return lines.join('\n');
}
