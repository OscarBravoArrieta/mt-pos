import { Component, HostListener, inject } from '@angular/core';
import { SidebarService } from '../../../core/services/sidebar.service';
import { CommonModule } from '@angular/common';
import { TaSidebarComponent } from '../ta-sidebar/ta-sidebar.component';
import { BackdropComponent } from '../backdrop/backdrop.component';
import { RouterModule } from '@angular/router';
import { TaHeaderComponent } from '../ta-header/ta-header.component';

@Component({
  selector: 'ta-layout',
  imports: [
    CommonModule,
    RouterModule,
    TaHeaderComponent,
    TaSidebarComponent,
    BackdropComponent
  ],
  templateUrl: './ta-layout.component.html',
})

export class TaLayoutComponent {
  readonly isExpanded$;
  readonly isHovered$;
  readonly isMobileOpen$;

  readonly sidebarService = inject(SidebarService);

  constructor() {
    this.isExpanded$ = this.sidebarService.isExpanded$;
    this.isHovered$ = this.sidebarService.isHovered$;
    this.isMobileOpen$ = this.sidebarService.isMobileOpen$;
  }

  @HostListener('window:resize')
  onResize() {
    if (window.innerWidth >= 1280) {
      this.sidebarService.setMobileOpen(false);
    }
  }

  get containerClasses() {
    return [
      'flex-1',
      'transition-all',
      'duration-300',
      'ease-in-out',
      (this.isExpanded$ || this.isHovered$) ? 'xl:ml-[290px]' : 'xl:ml-[90px]',
      this.isMobileOpen$ ? 'ml-0' : ''
    ];
  }

}
