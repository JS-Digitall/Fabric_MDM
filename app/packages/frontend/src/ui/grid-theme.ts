import { themeQuartz } from 'ag-grid-community';

/** The one AG Grid look: tokens only, 32 px rows, caps headers (see .ag-header-cell-text in global.css). */
export const gridTheme = themeQuartz.withParams({
  backgroundColor: 'var(--color-card)',
  foregroundColor: 'var(--color-foreground)',
  textColor: 'var(--color-foreground)',
  borderColor: 'var(--color-border)',
  headerBackgroundColor: 'var(--color-muted)',
  headerTextColor: 'var(--color-muted-foreground)',
  headerFontSize: 11,
  headerFontWeight: 600,
  accentColor: 'var(--color-primary)',
  rowHoverColor: 'var(--color-hover)',
  selectedRowBackgroundColor: 'var(--color-accent)',
  fontFamily: 'inherit',
  fontSize: 13,
  rowHeight: 32,
  headerHeight: 32,
  borderRadius: 4,
  wrapperBorderRadius: 0,
  wrapperBorder: false,
  columnBorder: false,
  headerColumnBorder: false,
  cellHorizontalPadding: 12,
});
