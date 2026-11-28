import { Directive } from '@angular/core';

/** Mirrors the Next.js `Table` (`<table class="min-w-full ...">`). */
@Directive({
  selector: 'table[ta-table]',
  host: { 'data-slot': 'table', class: 'min-w-full' },
})
export class TableDirective {}

/** Mirrors the Next.js `TableHeader` (`<thead>`). */
@Directive({
  selector: 'thead[ta-table-header]',
  host: { 'data-slot': 'table-header' },
})
export class TableHeaderDirective {}

/** Mirrors the Next.js `TableBody` (`<tbody>`). */
@Directive({
  selector: 'tbody[ta-table-body]',
  host: { 'data-slot': 'table-body' },
})
export class TableBodyDirective {}

/** Mirrors the Next.js `TableRow` (`<tr>`). */
@Directive({
  selector: 'tr[ta-table-row]',
  host: { 'data-slot': 'table-row' },
})
export class TableRowDirective {}

/** Mirrors the Next.js `TableCell` (`<th>` when `isHeader`, otherwise `<td>`). */
@Directive({
  selector: 'th[ta-table-cell], td[ta-table-cell]',
  host: { 'data-slot': 'table-cell' },
})
export class TableCellDirective {}

export const TABLE_IMPORTS = [
  TableDirective,
  TableHeaderDirective,
  TableBodyDirective,
  TableRowDirective,
  TableCellDirective,
] as const;
