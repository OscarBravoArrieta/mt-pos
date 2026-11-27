
import { Component, Input } from '@angular/core';

@Component({
  selector: 'ta-component-card',
  imports: [],
  templateUrl: './component-card.component.html',
  styles: `
    :host {
      display: block;
    }
  `
})
export class ComponentCardComponent {

  @Input() title!: string;
  @Input() desc = '';
  @Input() className = '';
}
