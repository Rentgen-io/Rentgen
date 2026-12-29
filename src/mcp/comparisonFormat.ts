import i18n from 'src/i18n';
import { tableCell } from './markdown';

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
