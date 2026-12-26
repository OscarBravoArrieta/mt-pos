import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  QueryList,
  ViewChildren,
  computed,
  inject,
} from '@angular/core';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { combineLatest, Subscription } from 'rxjs';
import { SafeHtmlPipe } from '../../../shared/pipe/safe-html.pipe';
import { SidebarService } from '../../../core/services/sidebar.service';
import { TA_SIDEBAR_MENU, TaNavItem } from './sidebar-menu';
import { BrandLogo, ThemeService } from '@mt-pos/shared-ui';
import { ButtonComponent } from '../../../shared/components/ui/button/button.component';

@Component({
  selector: 'ta-sidebar',
  imports: [
    ButtonComponent,
    CommonModule,
    RouterModule,
    SafeHtmlPipe,
    BrandLogo,
  ],
  templateUrl: './ta-sidebar.component.html',
})
export class TaSidebarComponent implements OnInit, OnDestroy {
  // Menú provisto por la app con provideSidebarMenu().
  private readonly menu = inject(TA_SIDEBAR_MENU);
  // Solo las opciones visibles (p. ej. según los permisos de la persona). Si
  // `visible` lee signals, el menú se actualiza cuando cambian.
  get navItems(): TaNavItem[] {
    return this.menu.main.filter(isVisible);
  }
  get othersItems(): TaNavItem[] {
    return (this.menu.others ?? []).filter(isVisible);
  }

  // Logotipo: blanco sobre el fondo oscuro del sidebar, a color en modo claro.
  private readonly theme = inject(ThemeService);
  readonly logoTone = computed(() =>
    this.theme.isDark() ? 'blanco' : 'color',
  );

  openSubmenu: string | null | number = null;
  subMenuHeights: { [key: string]: number } = {};
  @ViewChildren('subMenu') subMenuRefs!: QueryList<ElementRef>;

  readonly isExpanded$;
  readonly isMobileOpen$;
  readonly isHovered$;

  private subscription: Subscription = new Subscription();

  readonly sidebarService = inject(SidebarService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  constructor() {
    this.isExpanded$ = this.sidebarService.isExpanded$;
    this.isMobileOpen$ = this.sidebarService.isMobileOpen$;
    this.isHovered$ = this.sidebarService.isHovered$;
  }

  ngOnInit() {
    // Subscribe to router events
    this.subscription.add(
      this.router.events.subscribe((event) => {
        if (event instanceof NavigationEnd) {
          this.setActiveMenuFromRoute(this.router.url);
        }
      }),
    );

    // Subscribe to combined observables to close submenus when all are false
    this.subscription.add(
      combineLatest([
        this.isExpanded$,
        this.isMobileOpen$,
        this.isHovered$,
      ]).subscribe(([isExpanded, isMobileOpen, isHovered]) => {
        if (!isExpanded && !isMobileOpen && !isHovered) {
          // this.openSubmenu = null;
          // this.savedSubMenuHeights = { ...this.subMenuHeights };
          // this.subMenuHeights = {};
          this.cdr.detectChanges();
        } else {
          // Restore saved heights when reopening
          // this.subMenuHeights = { ...this.savedSubMenuHeights };
          // this.cdr.detectChanges();
        }
      }),
    );

    // Initial load
    this.setActiveMenuFromRoute(this.router.url);
  }

  ngOnDestroy() {
    // Clean up subscriptions
    this.subscription.unsubscribe();
  }

  isActive(path: string): boolean {
    return (
      this.router.url === path ||
      (path === '/ai-settings' && this.router.url.startsWith('/ai-settings'))
    );
  }

  isItemActive(nav: TaNavItem, section: string, index: number): boolean {
    if (nav.subItems?.length) {
      return (
        this.openSubmenu === `${section}-${index}` ||
        nav.subItems.some((sub) => this.isActive(sub.path))
      );
    }
    return nav.path ? this.isActive(nav.path) : false;
  }

  toggleSubmenu(section: string, index: number) {
    const key = `${section}-${index}`;

    if (this.openSubmenu === key) {
      this.openSubmenu = null;
      this.subMenuHeights[key] = 0;
    } else {
      this.openSubmenu = key;

      setTimeout(() => {
        const el = document.getElementById(key);
        if (el) {
          this.subMenuHeights[key] = el.scrollHeight;
          this.cdr.detectChanges(); // Ensure UI updates
        }
      });
    }
  }

  onSidebarMouseEnter() {
    this.isExpanded$
      .subscribe((expanded) => {
        if (!expanded) {
          this.sidebarService.setHovered(true);
        }
      })
      .unsubscribe();
  }

  private setActiveMenuFromRoute(currentUrl: string) {
    const menuGroups = [
      { items: this.navItems, prefix: 'main' },
      { items: this.othersItems, prefix: 'others' },
    ];

    menuGroups.forEach((group) => {
      group.items.forEach((nav, i) => {
        if (nav.subItems) {
          nav.subItems.forEach((subItem) => {
            if (
              currentUrl === subItem.path ||
              (subItem.path === '/ai-settings' &&
                currentUrl.startsWith('/ai-settings'))
            ) {
              const key = `${group.prefix}-${i}`;
              this.openSubmenu = key;

              setTimeout(() => {
                const el = document.getElementById(key);
                if (el) {
                  this.subMenuHeights[key] = el.scrollHeight;
                  this.cdr.detectChanges(); // Ensure UI updates
                }
              });
            }
          });
        }
      });
    });
  }

  onSubmenuClick() {
    this.isMobileOpen$
      .subscribe((isMobile) => {
        if (isMobile) {
          this.sidebarService.setMobileOpen(false);
        }
      })
      .unsubscribe();
  }

  onSingleMenuClick() {
    // Close any open submenu
    this.openSubmenu = null;
    this.subMenuHeights = {};

    // Also close sidebar if mobile
    this.isMobileOpen$
      .subscribe((isMobile) => {
        if (isMobile) {
          this.sidebarService.setMobileOpen(false);
        }
      })
      .unsubscribe();
  }
}

function isVisible(item: TaNavItem): boolean {
  return item.visible?.() ?? true;
}
