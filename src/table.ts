export interface ColumnDef<T> {
  header: string;
  align?: 'left' | 'right';
  value: (row: T) => string;
}

export function renderTable<T>(rows: T[], columns: ColumnDef<T>[]): string {
  const cells = rows.map((row) => columns.map((col) => col.value(row)));
  const widths = columns.map((col, idx) => {
    let width = col.header.length;
    for (const row of cells) {
      const cell = row[idx] ?? '';
      if (cell.length > width) {
        width = cell.length;
      }
    }
    return width;
  });

  const formatRow = (values: string[]): string =>
    values
      .map((val, idx) => {
        const width = widths[idx] ?? val.length;
        const align = columns[idx]?.align ?? 'left';
        return align === 'right' ? val.padStart(width) : val.padEnd(width);
      })
      .join('  ');

  const headerLine = formatRow(columns.map((col) => col.header));
  const dividerLine = widths.map((w) => '-'.repeat(w)).join('  ');
  const bodyLines = cells.map((row) => formatRow(row));
  return [headerLine, dividerLine, ...bodyLines].join('\n');
}
