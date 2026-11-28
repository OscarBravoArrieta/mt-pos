import {
  Component,
  ElementRef,
  HostListener,
  computed,
  inject,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NgClass } from '@angular/common';
import { RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { DropdownService } from '../../../core/services/dropdown.service';
import { ButtonComponent } from '../../../shared/components/ui/button/button.component';
import { TA_USER_SESSION } from './user-session';

/**
 * Menú del usuario en el header (adaptado de TailAdmin).
 * Sin el selector de idioma/RTL del template: la app es es-CO y LTR.
 */
@Component({
  selector: 'ta-user-dropdown',
  templateUrl: './user-dropdown.component.html',
  imports: [ButtonComponent, NgClass, RouterLink],
})
export class UserDropdownComponent {
  readonly dropdownId = 'user-dropdown';

  private readonly elementRef = inject(ElementRef<HTMLElement>);
  private readonly dropdownService = inject(DropdownService);
  protected readonly session = inject(TA_USER_SESSION);

  protected readonly isOpen = toSignal(
    this.dropdownService.activeDropdown$.pipe(
      map((id) => id === this.dropdownId),
    ),
    { initialValue: false },
  );

  protected readonly initials = computed(() => {
    const name = this.session.user()?.name.trim() ?? '';
    const parts = name.split(/\s+/).filter(Boolean);
    return parts
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('');
  });

  toggleDropdown(event?: Event): void {
    event?.stopPropagation();
    this.dropdownService.toggle(this.dropdownId);
  }

  closeDropdown(): void {
    this.dropdownService.close(this.dropdownId);
  }

  signOut(): void {
    this.closeDropdown();
    this.session.signOut();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (
      this.isOpen() &&
      !this.elementRef.nativeElement.contains(event.target as Node)
    ) {
      this.closeDropdown();
    }
  }
}
