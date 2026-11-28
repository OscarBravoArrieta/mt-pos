// TailAdmin (MIT) adaptado a la marca: ver libs/shared/tailadmin/README.md.

// Servicios del layout
export * from './lib/core/services/sidebar.service';
export * from './lib/core/services/dropdown.service';

// Layout de administración y de autenticación
export * from './lib/layout/shell/ta-layout/ta-layout.component';
export * from './lib/layout/shell/ta-header/ta-header.component';
export * from './lib/layout/shell/ta-sidebar/ta-sidebar.component';
export * from './lib/layout/shell/ta-sidebar/sidebar-menu';
export * from './lib/layout/shell/backdrop/backdrop.component';
export * from './lib/layout/shell/auth-page-layout/auth-page-layout.component';
export * from './lib/layout/header/user-dropdown/user-dropdown.component';
export * from './lib/layout/header/user-dropdown/user-session';

// Páginas de pantalla completa
export * from './lib/shared/components/full-width-pages/auth/sign-in';
export * from './lib/shared/components/full-width-pages/pages/error-404';

// Componentes comunes
export * from './lib/shared/components/common/component-card/component-card.component';
export * from './lib/shared/components/common/page-breadcrumb/page-breadcrumb.component';
export * from './lib/shared/components/common/grid-shape/grid-shape.component';

// Componentes UI
export * from './lib/shared/components/ui/alert/alert.component';
export * from './lib/shared/components/ui/avatar/avatar.component';
export * from './lib/shared/components/ui/avatar/avatar-badge.component';
export * from './lib/shared/components/ui/avatar/avatar-fallback.component';
export * from './lib/shared/components/ui/avatar/avatar-group.component';
export * from './lib/shared/components/ui/avatar/avatar-group-count.component';
export * from './lib/shared/components/ui/avatar/avatar-image.component';
export * from './lib/shared/components/ui/badge/badge.component';
export * from './lib/shared/components/ui/badge/badge.directive';
export * from './lib/shared/components/ui/button/button.component';
export * from './lib/shared/components/ui/button-group/button-group.component';
export * from './lib/shared/components/ui/dropdown/dropdown.component';
export * from './lib/shared/components/ui/dropdown/dropdown-item/dropdown-item.component';
export * from './lib/shared/components/ui/input/input.directive';
export * from './lib/shared/components/ui/radio/radio.component';
export * from './lib/shared/components/ui/select/select';
export * from './lib/shared/components/ui/select/select-field.component';
export * from './lib/shared/components/ui/separator/separator.component';
export * from './lib/shared/components/ui/switch/switch.component';
export * from './lib/shared/components/ui/table';
export * from './lib/shared/components/ui/textarea/textarea.directive';

// Utilidades
export * from './lib/shared/pipe/safe-html.pipe';
