import { Component, EventEmitter, Input, Output } from '@angular/core';
import { SELECT_IMPORTS } from './select';

export interface SelectFieldOption {
  value: string;
  label: string;
}

@Component({
  selector: 'ta-select-field',
  imports: [...SELECT_IMPORTS],
  host: { class: 'block w-full' },
  template: `
    <ta-select
      [value]="value"
      [disabled]="disabled"
      [itemToString]="itemToString"
      (valueChange)="onValueChange($event)"
    >
      <ta-select-trigger [ariaLabel]="ariaLabel" [className]="triggerClass">
        <ta-select-value [placeholder]="placeholder" />
      </ta-select-trigger>
      <ta-select-content *taSelectPortal>
        @for (option of normalizedOptions; track option.value) {
          <ta-select-item [value]="option.value">{{
            option.label
          }}</ta-select-item>
        }
      </ta-select-content>
    </ta-select>
  `,
})
export class SelectFieldComponent {
  @Input() options: (SelectFieldOption | string)[] = [];
  @Input() value: string | undefined;
  @Input() placeholder =
    $localize`:Texto por defecto de una lista desplegable@@ta.select.placeholder:Seleccione una opción`;
  @Input() ariaLabel = '';
  @Input() disabled = false;
  /** Extra classes appended to the trigger button. */
  @Input() triggerClass = '';
  @Output() valueChange = new EventEmitter<string>();

  get normalizedOptions(): SelectFieldOption[] {
    return this.options.map((o) =>
      typeof o === 'string' ? { value: o, label: o } : o,
    );
  }

  /** Shows the option label (not the raw value) in the trigger, even before the list is opened. */
  itemToString = (value: unknown): string =>
    this.normalizedOptions.find((o) => o.value === value)?.label ??
    String(value ?? '');

  onValueChange(value: unknown) {
    this.valueChange.emit(value as string);
  }
}
