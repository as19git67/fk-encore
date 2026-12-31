import type { RouteRecordRaw } from 'vue-router'

export interface ModuleMenuItem {
  label: string
  icon: string
  /** Omitted for group headers that only open a submenu (see `children`). */
  routeName?: string
  /** Several permissions: the user needs all of them. */
  permission?: string | string[]
  /** When set, this item renders as a submenu (e.g. a "settings" group). */
  children?: ModuleMenuItem[]
  /** The module's settings group: shown as the gear, not in the strip. */
  settings?: boolean
  /**
   * Opens something in place instead of a route (a dialog the module mounts
   * through App.vue), raised via `useModuleMenuActionsStore`.
   */
  action?: string
  /** Drawn filled in the primary colour: the module's main action. */
  primary?: boolean
  /**
   * Shown only when one of the accounts the user may read is a depot
   * (Kurse, Portfolio). The routes behind it carry `meta.requiresDepot`.
   */
  requiresDepot?: boolean
}

export interface ModuleConfig {
  id: string
  label: string
  icon: string
  basePath: string
  permission?: string
  routes: RouteRecordRaw[]
  menuItems: ModuleMenuItem[]
  /**
   * Actions that hold on every page of the module (upload, help). They stand
   * at the right end of the sub-menu row, outside its scroller, so they cost
   * no line of a page and stay in the sticky stack.
   */
  actionItems?: ModuleMenuItem[]
}

export const modules: ModuleConfig[] = [
  {
    id: 'fotos',
    label: 'Fotos',
    icon: 'pi pi-images',
    basePath: '/fotos',
    permission: 'photos.view',
    routes: [
      {
        // The bare module path lands on the content feed (the app "home").
        path: '',
        redirect: { name: 'fotos-stream' },
      },
      {
        path: 'galerie',
        name: 'fotos-gallery',
        component: () => import('../views/GalleryView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'alben',
        name: 'fotos-albums',
        component: () => import('../views/AlbumsView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'alben/:id',
        name: 'fotos-album-detail',
        component: () => import('../views/AlbumDetailView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'fotobuecher',
        name: 'fotos-photo-books',
        component: () => import('../views/PhotoBooksView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'fotobuecher/:id',
        name: 'fotos-photo-book',
        component: () => import('../views/PhotoBookDetailView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'personen',
        name: 'fotos-people',
        component: () => import('../views/PersonsView.vue'),
        meta: { permission: 'people.view' },
      },
      {
        path: 'rueckblicke',
        name: 'fotos-recaps',
        component: () => import('../views/RecapsView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'feed',
        name: 'fotos-feed',
        component: () => import('../views/FeedView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'stream',
        name: 'fotos-stream',
        component: () => import('../views/PhotoFeedView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'review-queue',
        name: 'fotos-review-queue',
        component: () => import('../views/ReviewQueueView.vue'),
        meta: { permission: 'photos.view' },
      },
      {
        path: 'einstellungen/scan-queue',
        name: 'fotos-settings-scan-queue',
        component: () => import('../views/PhotoScanQueueView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'einstellungen/wartung',
        name: 'fotos-settings-maintenance',
        component: () => import('../views/PhotoMaintenanceView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'einstellungen/aesthetik',
        name: 'fotos-settings-aesthetic',
        component: () => import('../views/PhotoAestheticView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'einstellungen/bibliotheken',
        name: 'fotos-settings-libraries',
        component: () => import('../views/LibrariesView.vue'),
        meta: { permission: 'photos.libraries.manage' },
      },
      {
        path: 'einstellungen/osm',
        name: 'fotos-settings-osm',
        component: () => import('../views/OsmRegionsView.vue'),
        meta: { permission: 'osm.admin' },
      },
      {
        path: 'einstellungen/gefahrenzone',
        name: 'fotos-settings-purge',
        component: () => import('../views/PhotoPurgeView.vue'),
        meta: { permission: 'photos.purge' },
      },
    ],
    menuItems: [
      { label: 'Feed', icon: 'pi pi-home', routeName: 'fotos-stream', permission: 'photos.view' },
      { label: 'Galerie', icon: 'pi pi-images', routeName: 'fotos-gallery', permission: 'photos.view' },
      { label: 'Alben', icon: 'pi pi-folder-open', routeName: 'fotos-albums', permission: 'photos.view' },
      { label: 'Aktivität', icon: 'pi pi-bell', routeName: 'fotos-feed', permission: 'photos.view' },
      { label: 'Rückblicke', icon: 'pi pi-history', routeName: 'fotos-recaps', permission: 'photos.view' },
      { label: 'Fotobücher', icon: 'pi pi-book', routeName: 'fotos-photo-books', permission: 'photos.view' },
      { label: 'Personen', icon: 'pi pi-users', routeName: 'fotos-people', permission: 'people.view' },
      { label: 'Gruppen-Review', icon: 'pi pi-bolt', routeName: 'fotos-review-queue', permission: 'photos.view' },
      {
        label: 'Einstellungen',
        icon: 'pi pi-cog',
        settings: true,
        children: [
          { label: 'Scan-Queue', icon: 'pi pi-spinner', routeName: 'fotos-settings-scan-queue', permission: 'data.manage' },
          { label: 'Wartung', icon: 'pi pi-wrench', routeName: 'fotos-settings-maintenance', permission: 'data.manage' },
          { label: 'Ästhetik', icon: 'pi pi-star', routeName: 'fotos-settings-aesthetic', permission: 'data.manage' },
          { label: 'Externe Bibliotheken', icon: 'pi pi-folder', routeName: 'fotos-settings-libraries', permission: 'photos.libraries.manage' },
          { label: 'OSM-Regionen', icon: 'pi pi-map', routeName: 'fotos-settings-osm', permission: 'osm.admin' },
          { label: 'Gefahrenzone', icon: 'pi pi-exclamation-triangle', routeName: 'fotos-settings-purge', permission: 'photos.purge' },
        ],
      },
    ],
  },
  {
    id: 'dokumente',
    label: 'Dokumente',
    icon: 'pi pi-file-pdf',
    basePath: '/dokumente',
    permission: 'documents.view',
    routes: [
      {
        path: '',
        name: 'dokumente-list',
        component: () => import('../views/DocumentsView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'korb',
        name: 'dokumente-korb',
        component: () => import('../views/DocumentsBasketView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'mappen',
        name: 'dokumente-mappen',
        component: () => import('../views/DocumentCollectionsView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'mappen/:id',
        name: 'dokumente-mappe',
        component: () => import('../views/DocumentCollectionDetailView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'spaeter',
        name: 'dokumente-spaeter',
        component: () => import('../views/DocumentsLaterView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'upload',
        name: 'dokumente-upload',
        component: () => import('../views/DocumentUploadView.vue'),
        meta: { permission: 'documents.upload' },
      },
      {
        path: 'neu',
        name: 'dokumente-text-neu',
        component: () => import('../views/TextDocumentEditView.vue'),
        meta: { permission: 'documents.upload' },
      },
      {
        path: ':id/bearbeiten',
        name: 'dokumente-text-bearbeiten',
        component: () => import('../views/TextDocumentEditView.vue'),
        meta: { permission: 'documents.edit' },
      },
      {
        // The tax page moved to Finanzen › Steuer; old links and remembered
        // entry paths still land there.
        path: 'steuer',
        redirect: (to) => ({ name: 'finance-tax', query: to.query }),
      },
      {
        path: 'steuer/hints',
        name: 'dokumente-steuer-hints',
        component: () => import('../views/TaxSectionHintsView.vue'),
        meta: { permission: 'documents.manage_taxonomy' },
      },
      {
        path: 'kategorien/vorschlaege',
        name: 'dokumente-kategorie-vorschlaege',
        component: () => import('../views/DocumentCategorySuggestionsView.vue'),
        meta: { permission: 'documents.manage_taxonomy' },
      },
      {
        path: 'hint-vorschlaege',
        name: 'dokumente-hint-vorschlaege',
        component: () => import('../views/DocumentHintSuggestionsView.vue'),
        meta: { permission: 'documents.manage_taxonomy' },
      },
      {
        path: 'bezugspersonen',
        name: 'dokumente-bezugspersonen',
        component: () => import('../views/SubjectPersonsView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'hilfe',
        name: 'dokumente-hilfe',
        component: () => import('../views/DocumentsHelpView.vue'),
        meta: { permission: 'documents.view' },
      },
      {
        path: 'gruppen',
        name: 'dokumente-gruppen',
        component: () => import('../views/GroupsView.vue'),
        meta: { permission: 'groups.view' },
      },
      {
        path: 'verarbeitung',
        name: 'dokumente-verarbeitung',
        component: () => import('../views/DocumentProcessingView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'duplikate',
        name: 'dokumente-duplikate',
        component: () => import('../views/DocumentDuplicatesView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'korrespondenten',
        name: 'dokumente-korrespondenten',
        component: () => import('../views/CorrespondentOverridesView.vue'),
        meta: { permission: 'documents.manage_taxonomy' },
      },
      {
        path: 'taxonomie-cockpit',
        name: 'dokumente-taxonomie-cockpit',
        component: () => import('../views/TaxonomyCockpitView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'taxonomie-tools',
        name: 'dokumente-taxonomie-tools',
        component: () => import('../views/TaxonomyToolsView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'ki-modell',
        name: 'dokumente-ki-modell',
        component: () => import('../views/LlmModelsView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'ki-benchmark',
        name: 'dokumente-ki-benchmark',
        component: () => import('../views/AssistantBenchmarkView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        // Must stay last — this route would otherwise swallow every
        // sibling path above it.
        path: ':id',
        name: 'dokumente-detail',
        component: () => import('../views/DocumentDetailView.vue'),
        meta: { permission: 'documents.view' },
      },
    ],
    menuItems: [
      { label: 'Alle Dokumente', icon: 'pi pi-copy', routeName: 'dokumente-list', permission: 'documents.view' },
      { label: 'Arbeitskorb', icon: 'pi pi-inbox', routeName: 'dokumente-korb', permission: 'documents.view' },
      { label: 'Später', icon: 'pi pi-clock', routeName: 'dokumente-spaeter', permission: 'documents.view' },
      { label: 'Sammelmappen', icon: 'pi pi-folder', routeName: 'dokumente-mappen', permission: 'documents.view' },
      {
        label: 'Einstellungen',
        icon: 'pi pi-cog',
        settings: true,
        children: [
          { label: 'Kategorie-Vorschläge', icon: 'pi pi-folder-open', routeName: 'dokumente-kategorie-vorschlaege', permission: 'documents.manage_taxonomy' },
          { label: 'Steuer-Hints', icon: 'pi pi-sparkles', routeName: 'dokumente-steuer-hints', permission: 'documents.manage_taxonomy' },
          { label: 'Hint-Vorschläge', icon: 'pi pi-lightbulb', routeName: 'dokumente-hint-vorschlaege', permission: 'documents.manage_taxonomy' },
          { label: 'Korrespondenten', icon: 'pi pi-at', routeName: 'dokumente-korrespondenten', permission: 'documents.manage_taxonomy' },
          { label: 'Bezugspersonen', icon: 'pi pi-id-card', routeName: 'dokumente-bezugspersonen', permission: 'documents.view' },
          { label: 'Gruppen', icon: 'pi pi-users', routeName: 'dokumente-gruppen', permission: 'groups.view' },
          { label: 'Verarbeitung', icon: 'pi pi-file', routeName: 'dokumente-verarbeitung', permission: 'data.manage' },
          { label: 'Duplikate', icon: 'pi pi-clone', routeName: 'dokumente-duplikate', permission: 'data.manage' },
          { label: 'Taxonomie-Cockpit', icon: 'pi pi-chart-line', routeName: 'dokumente-taxonomie-cockpit', permission: 'data.manage' },
          { label: 'Taxonomie-Tools', icon: 'pi pi-wrench', routeName: 'dokumente-taxonomie-tools', permission: 'data.manage' },
          { label: 'KI-Modell', icon: 'pi pi-microchip-ai', routeName: 'dokumente-ki-modell', permission: 'data.manage' },
          { label: 'KI-Benchmark', icon: 'pi pi-stopwatch', routeName: 'dokumente-ki-benchmark', permission: 'data.manage' },
          { label: 'Standard für neue Dokumente', icon: 'pi pi-sliders-h', action: 'documents.upload-defaults', permission: 'documents.upload' },
        ],
      },
    ],
    actionItems: [
      {
        label: 'Neu',
        icon: 'pi pi-plus',
        primary: true,
        children: [
          { label: 'Hochladen', icon: 'pi pi-upload', routeName: 'dokumente-upload', permission: 'documents.upload' },
          { label: 'Schreiben', icon: 'pi pi-pen-to-square', routeName: 'dokumente-text-neu', permission: 'documents.upload' },
        ],
      },
      { label: 'Hilfe', icon: 'pi pi-question-circle', routeName: 'dokumente-hilfe', permission: 'documents.view' },
    ],
  },
  {
    id: 'finanzen',
    label: 'Finanzen',
    icon: 'pi pi-euro',
    basePath: '/finanzen',
    permission: 'module.finance',
    routes: [
      {
        path: '',
        name: 'finance-overview',
        component: () => import('../views/finance/OverviewView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'konten',
        name: 'finance-accounts',
        component: () => import('../views/finance/AccountsView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'uebersicht/konto/:id',
        name: 'finance-account-transactions',
        component: () => import('../views/finance/AccountTransactionsView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        // A collection typed for transactions (#1548): the same list, across
        // every account the caller may read, limited to its members.
        path: 'sammelmappe/:collectionId',
        name: 'finance-collection-transactions',
        component: () => import('../views/finance/AccountTransactionsView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'uebersicht/sektion/:name',
        name: 'finance-section-transactions',
        component: () => import('../views/finance/AccountTransactionsView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'umsaetze',
        name: 'finance-transactions',
        redirect: { name: 'finance-overview' },
      },
      {
        path: 'umsaetze/neu',
        name: 'finance-transaction-new',
        component: () => import('../views/finance/TransactionNewView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'umsaetze/:id',
        name: 'finance-transaction-detail',
        component: () => import('../views/finance/TransactionDetailView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'bankkontakte',
        name: 'finance-bankcontacts',
        component: () => import('../views/finance/BankcontactsView.vue'),
        meta: { permission: 'finance.accounts.manage' },
      },
      {
        path: 'bankkontakte/neu',
        name: 'finance-bankcontact-new',
        component: () => import('../views/finance/BankcontactDetailView.vue'),
        meta: { permission: 'finance.accounts.manage' },
      },
      {
        path: 'bankkontakte/:id',
        name: 'finance-bankcontact-detail',
        component: () => import('../views/finance/BankcontactDetailView.vue'),
        meta: { permission: 'finance.accounts.manage' },
      },
      {
        path: 'bankkontakte/:id/zeiten',
        name: 'finance-bankcontact-schedule',
        component: () => import('../views/finance/SyncScheduleView.vue'),
        meta: { permission: 'finance.accounts.manage' },
      },
      {
        path: 'portfolio',
        name: 'finance-portfolio',
        component: () => import('../views/finance/PortfolioView.vue'),
        meta: { permission: 'finance.view', requiresDepot: true },
      },
      {
        path: 'kurse',
        name: 'finance-quotes',
        component: () => import('../views/finance/QuotesView.vue'),
        meta: { permission: 'finance.view', requiresDepot: true },
      },
      {
        path: 'portfolio/:key',
        name: 'finance-portfolio-position',
        component: () => import('../views/finance/PortfolioPositionView.vue'),
        meta: { permission: 'finance.view', requiresDepot: true },
      },
      {
        // The analysis page is gone; sums by tag or period come from rule
        // Sammelmappen the assistant creates.
        path: 'analyse',
        redirect: { name: 'finance-overview' },
      },
      {
        path: 'prognose',
        name: 'finance-forecast',
        component: () => import('../views/finance/ForecastView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'zahlungen',
        name: 'finance-direct-debits',
        component: () => import('../views/finance/DirectDebitsView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        // The page was called Lastschriften until it also listed transfers.
        path: 'lastschriften',
        redirect: { name: 'finance-direct-debits' },
      },
      {
        // The documents of a tax year by Anlage, with the Ausfüllhilfe that
        // also reads bookings, businesses and the depot: needs both modules.
        path: 'steuer',
        name: 'finance-tax',
        component: () => import('../views/finance/TaxView.vue'),
        meta: { permission: ['finance.view', 'documents.view'] },
      },
      {
        // Rented properties for the Anlage V (steuer-vermietung): details,
        // AfA and the rent bookings' tag; the Belege live in documents.
        path: 'steuer/objekte',
        name: 'finance-tax-properties',
        component: () => import('../views/finance/TaxPropertiesView.vue'),
        meta: { permission: ['finance.view', 'documents.view'] },
      },
      {
        path: 'freistellungsauftraege',
        name: 'finance-exemption-orders',
        component: () => import('../views/finance/ExemptionOrdersView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'betriebe',
        name: 'finance-businesses',
        component: () => import('../views/finance/BusinessesView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'betriebe/:id',
        name: 'finance-business-detail',
        component: () => import('../views/finance/BusinessDetailView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'anomalien',
        name: 'finance-anomalies',
        component: () => import('../views/finance/AnomaliesView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'belegabgleich',
        name: 'finance-receipt-enrichment',
        component: () => import('../views/finance/ReceiptEnrichmentView.vue'),
        meta: { permission: 'finance.view' },
      },
      {
        path: 'admin/zugriff',
        name: 'finance-admin-access',
        component: () => import('../views/finance/AccountAssignmentView.vue'),
        meta: { permission: 'finance.admin' },
      },
      {
        path: 'bankkontakte/hilfe',
        name: 'finance-bankcontacts-help',
        component: () => import('../views/finance/BankcontactsHelpView.vue'),
        meta: { permission: 'finance.accounts.manage' },
      },
      {
        path: 'ki-tagging',
        name: 'finance-tag-queue',
        component: () => import('../views/finance/TagQueueView.vue'),
        meta: { permission: 'data.manage' },
      },
    ],
    menuItems: [
      { label: 'Übersicht', icon: 'pi pi-th-large', routeName: 'finance-overview', permission: 'finance.view' },
      { label: 'Erwartete Zahlungen', icon: 'pi pi-calendar-clock', routeName: 'finance-direct-debits', permission: 'finance.view' },
      { label: 'Anomalien', icon: 'pi pi-exclamation-triangle', routeName: 'finance-anomalies', permission: 'finance.view' },
      // Portfolio has no entry of its own: the Kurse page links to it. Both
      // need a depot among the readable accounts.
      { label: 'Kurse', icon: 'pi pi-wave-pulse', routeName: 'finance-quotes', permission: 'finance.view', requiresDepot: true },
      { label: 'Bankkontakte', icon: 'pi pi-building', routeName: 'finance-bankcontacts', permission: 'finance.accounts.manage' },
      { label: 'Prognose', icon: 'pi pi-chart-line', routeName: 'finance-forecast', permission: 'finance.view' },
      {
        label: 'Steuer',
        icon: 'pi pi-percentage',
        children: [
          { label: 'Belege nach Anlage', icon: 'pi pi-receipt', routeName: 'finance-tax', permission: ['finance.view', 'documents.view'] },
          { label: 'Betriebe', icon: 'pi pi-warehouse', routeName: 'finance-businesses', permission: 'finance.view' },
          { label: 'Vermietete Objekte', icon: 'pi pi-home', routeName: 'finance-tax-properties', permission: ['finance.view', 'documents.view'] },
          { label: 'Freistellungsaufträge', icon: 'pi pi-shield', routeName: 'finance-exemption-orders', permission: 'finance.view' },
        ],
      },
      { label: 'Belegabgleich', icon: 'pi pi-receipt', routeName: 'finance-receipt-enrichment', permission: 'finance.view' },
      {
        label: 'Einstellungen',
        icon: 'pi pi-cog',
        settings: true,
        children: [
          { label: 'Konto-Zugriff', icon: 'pi pi-key', routeName: 'finance-admin-access', permission: 'finance.admin' },
          { label: 'KI-Tagging', icon: 'pi pi-tags', routeName: 'finance-tag-queue', permission: 'data.manage' },
        ],
      },
      { label: 'Konten', icon: 'pi pi-wallet', routeName: 'finance-accounts', permission: 'finance.view' },
    ],
  },
  {
    // The assistant (documentation/plans/ki-assistent.md, #1528): one chat
    // over every module the user has. One page, so no sub-menu row.
    id: 'assistent',
    label: 'Assistent',
    icon: 'pi pi-comments',
    basePath: '/assistent',
    permission: 'module.assistant',
    routes: [
      {
        path: '',
        name: 'assistent',
        component: () => import('../views/AssistantView.vue'),
        meta: { permission: 'module.assistant' },
      },
    ],
    menuItems: [],
  },
  {
    id: 'label',
    label: 'Label',
    icon: 'pi pi-tag',
    basePath: '/label',
    permission: 'module.label',
    routes: [
      {
        path: '',
        name: 'label-print',
        component: () => import('../views/LabelView.vue'),
        meta: { permission: 'label.view' },
      },
      {
        path: 'scanner',
        name: 'label-scanner',
        component: () => import('../views/ScannerLabelsView.vue'),
        meta: { permission: 'label.view' },
      },
      {
        path: 'ordner',
        name: 'label-binder',
        component: () => import('../views/BinderLabelsView.vue'),
        meta: { permission: 'label.view' },
      },
    ],
    menuItems: [
      { label: 'Drucken', icon: 'pi pi-print', routeName: 'label-print', permission: 'label.view' },
      { label: 'Scanner-Etiketten', icon: 'pi pi-hashtag', routeName: 'label-scanner', permission: 'label.view' },
      { label: 'Ordneretiketten', icon: 'pi pi-book', routeName: 'label-binder', permission: 'label.view' },
    ],
  },
  {
    id: 'zaehler',
    label: 'Zähler',
    icon: 'pi pi-gauge',
    basePath: '/zaehler',
    permission: 'module.meters',
    routes: [
      {
        path: '',
        name: 'zaehler-list',
        component: () => import('../views/MetersView.vue'),
        meta: { permission: 'meters.view' },
      },
      {
        path: 'auswertungen',
        name: 'zaehler-auswertungen',
        component: () => import('../views/MeterReportsView.vue'),
        meta: { permission: 'meters.view' },
      },
      {
        path: 'schnellerfassung',
        name: 'zaehler-schnellerfassung',
        component: () => import('../views/MeterQuickEntryView.vue'),
        meta: { permission: 'meters.read_entry' },
      },
      {
        path: 'schnellerfassung/konfiguration',
        name: 'zaehler-schnellerfassung-config',
        component: () => import('../views/MeterQuickEntryConfigView.vue'),
        meta: { permission: 'meters.read_entry' },
      },
      {
        path: 'auffaelligkeiten',
        name: 'zaehler-anomalien',
        component: () => import('../views/MeterAnomaliesView.vue'),
        meta: { permission: 'meters.view' },
      },
      {
        // Must stay above ':id' — that route would otherwise swallow it.
        path: 'hilfe/gradtage',
        name: 'zaehler-hilfe-gradtage',
        component: () => import('../views/MeterDegreeDaysHelpView.vue'),
        meta: { permission: 'meters.view' },
      },
      {
        path: ':id',
        name: 'zaehler-detail',
        component: () => import('../views/MeterDetailView.vue'),
        meta: { permission: 'meters.view' },
      },
    ],
    menuItems: [
      { label: 'Zähler', icon: 'pi pi-gauge', routeName: 'zaehler-list', permission: 'meters.view' },
      { label: 'Auswertungen', icon: 'pi pi-chart-line', routeName: 'zaehler-auswertungen', permission: 'meters.view' },
      { label: 'Schnellerfassung', icon: 'pi pi-list-check', routeName: 'zaehler-schnellerfassung', permission: 'meters.read_entry' },
      { label: 'Auffälligkeiten', icon: 'pi pi-exclamation-triangle', routeName: 'zaehler-anomalien', permission: 'meters.view' },
    ],
  },
  {
    id: 'haus',
    label: 'Haus',
    icon: 'pi pi-home',
    basePath: '/haus',
    permission: 'module.home',
    routes: [
      {
        path: '',
        redirect: { name: 'haus-anlagen' },
      },
      {
        path: 'anlagen',
        name: 'haus-anlagen',
        component: () => import('../views/HomeSystemsView.vue'),
        meta: { permission: 'home.view' },
      },
      {
        path: 'anlagen/:id',
        name: 'haus-anlage',
        component: () => import('../views/HomeSystemDetailView.vue'),
        meta: { permission: 'home.view' },
      },
      {
        path: 'ersatzteile',
        name: 'haus-ersatzteile',
        component: () => import('../views/HomePartsView.vue'),
        meta: { permission: 'home.view' },
      },
      {
        path: 'ersatzteile/:id',
        name: 'haus-ersatzteil',
        component: () => import('../views/HomePartDetailView.vue'),
        meta: { permission: 'home.view' },
      },
    ],
    menuItems: [
      { label: 'Anlagen', icon: 'pi pi-wrench', routeName: 'haus-anlagen', permission: 'home.view' },
      { label: 'Ersatzteile', icon: 'pi pi-box', routeName: 'haus-ersatzteile', permission: 'home.view' },
    ],
  },
  {
    id: 'reise',
    label: 'Reise',
    icon: 'pi pi-compass',
    basePath: '/reise',
    permission: 'module.travel',
    routes: [
      {
        path: '',
        redirect: { name: 'reise-hotelpreise' },
      },
      {
        path: 'hotelpreise',
        name: 'reise-hotelpreise',
        component: () => import('../views/TravelHotelWatchesView.vue'),
        meta: { permission: 'travel.view' },
      },
      {
        path: 'flugpreise',
        name: 'reise-flugpreise',
        component: () => import('../views/TravelFlightWatchesView.vue'),
        meta: { permission: 'travel.view' },
      },
    ],
    menuItems: [
      { label: 'Hotelpreise', icon: 'pi pi-building', routeName: 'reise-hotelpreise', permission: 'travel.view' },
      { label: 'Flugpreise', icon: 'pi pi-send', routeName: 'reise-flugpreise', permission: 'travel.view' },
    ],
  },
  {
    id: 'admin',
    label: 'Admin',
    icon: 'pi pi-cog',
    basePath: '/admin',
    permission: 'users.list',
    routes: [
      {
        path: '',
        name: 'admin-users',
        component: () => import('../views/UserListView.vue'),
        meta: { permission: 'users.list' },
      },
      {
        path: 'benutzer/:id',
        name: 'admin-user-detail',
        component: () => import('../views/UserDetailView.vue'),
        meta: { permission: 'users.read' },
      },
      {
        path: 'rollen',
        name: 'admin-roles',
        component: () => import('../views/RolesView.vue'),
        meta: { permission: 'roles.list' },
      },
      {
        path: 'jobs',
        name: 'admin-scheduled-jobs',
        component: () => import('../views/ScheduledJobsView.vue'),
        meta: { permission: 'data.manage' },
      },
      {
        path: 'status',
        name: 'admin-status',
        component: () => import('../views/SystemStatusView.vue'),
        meta: { permission: 'data.manage' },
      },

      // Everything module-specific moved into the module it belongs to.
      // These redirects keep old bookmarks and deep links working.
      { path: 'daten', redirect: { name: 'admin-status' } },
      { path: 'bibliotheken', redirect: { name: 'fotos-settings-libraries' } },
      { path: 'tools', redirect: { name: 'dokumente-taxonomie-tools' } },
      { path: 'taxonomie-cockpit', redirect: { name: 'dokumente-taxonomie-cockpit' } },
      { path: 'ki-modell', redirect: { name: 'dokumente-ki-modell' } },
    ],
    menuItems: [
      { label: 'Benutzer', icon: 'pi pi-users', routeName: 'admin-users', permission: 'users.list' },
      { label: 'Rollen', icon: 'pi pi-shield', routeName: 'admin-roles', permission: 'roles.list' },
      { label: 'Eingeplante Jobs', icon: 'pi pi-clock', routeName: 'admin-scheduled-jobs', permission: 'data.manage' },
      { label: 'Systemstatus', icon: 'pi pi-gauge', routeName: 'admin-status', permission: 'data.manage' },
    ],
  },
]

/**
 * Detect active module from the current path.
 * Returns the module ID if path starts with a known module basePath, otherwise null (= all modules).
 */
export function detectModule(path: string): ModuleConfig | null {
  return modules.find((m) => path === m.basePath || path.startsWith(m.basePath + '/')) ?? null
}

// Per-module last-route persistence. Switching modules via the main menu
// should return to whichever sub-menu item (or detail page) the user last
// had open in that module, not snap back to the module default. One entry
// per module is stored under this prefix, keyed by module id. The router's
// `afterEach` writes the entries; `moduleEntryPath` reads them.
export const MODULE_ROUTE_KEY_PREFIX = 'app_module_last_route:'

function isRestorableAppPath(raw: string | null): raw is string {
  if (!raw) return false
  // Must be an in-app path, not the root (would loop) or a public auth route.
  if (
    !raw.startsWith('/') ||
    raw === '/' ||
    raw.startsWith('/login') ||
    raw.startsWith('/register') ||
    raw.startsWith('/forgot-password')
  ) {
    return false
  }
  return true
}

/** The module that owns the route of this name, if any. */
function moduleOfRouteName(name: string): ModuleConfig | null {
  return modules.find((m) => m.routes.some((r) => r.name === name)) ?? null
}

/**
 * The module a path actually lands in — which is not always the module its
 * prefix names. Pages that moved out of Admin into the module they belong to
 * left redirects behind (`/admin/tools` → Dokumente), so a remembered
 * `/admin/…` entry can throw the user into another module entirely.
 */
export function landingModule(path: string): ModuleConfig | null {
  const mod = detectModule(path.split(/[?#]/)[0] ?? path)
  if (!mod) return null
  const clean = (path.split(/[?#]/)[0] ?? path).slice(mod.basePath.length).replace(/^\//, '')
  const redirect = mod.routes.find((r) => r.path === clean)?.redirect
  if (redirect && typeof redirect === 'object' && 'name' in redirect && typeof redirect.name === 'string') {
    return moduleOfRouteName(redirect.name) ?? mod
  }
  return mod
}

/**
 * The path to navigate to when the user picks a module from the main menu:
 * the last route they had open in that module, falling back to the module's
 * base path the first time around. Guards against stale entries that point
 * at a different module or a public route — including one that only reaches
 * another module through a redirect, which is what a remembered page from
 * before the admin split does. Such an entry is dropped, so the module opens
 * on its own ground from now on.
 */
export function moduleEntryPath(mod: ModuleConfig): string {
  const raw = localStorage.getItem(MODULE_ROUTE_KEY_PREFIX + mod.id)
  if (isRestorableAppPath(raw) && detectModule(raw)?.id === mod.id) {
    if (landingModule(raw)?.id === mod.id) return raw
    try {
      localStorage.removeItem(MODULE_ROUTE_KEY_PREFIX + mod.id)
    } catch { /* private mode — the fallback below is enough */ }
  }
  return mod.basePath
}

/**
 * Where a signed-in user lands when no remembered route applies: the first
 * module they may use, in menu order. Fotos used to be hard-wired here, so a
 * user with only Dokumente and Finanzen bounced off its permission check onto
 * the profile page. Only someone without any module ends up there.
 */
export function landingPath(hasPermission: (permission: string) => boolean): string {
  const permitted = modules.filter((m) => !m.permission || hasPermission(m.permission))
  // The assistant and Admin work on the other modules' data; next to a
  // module role they must not shadow the module itself.
  const mod = permitted.find((m) => !SECONDARY_LANDING.has(m.id)) ?? permitted[0]
  return mod ? moduleEntryPath(mod) : '/profile'
}

const SECONDARY_LANDING = new Set(['assistent', 'admin'])

/**
 * Where to send a user the router just refused `fullPath`. Inside a module
 * they may use, that is the module's start page: the refused page is usually
 * a remembered one from someone else on the same browser — an admin's
 * settings page — and the menu would otherwise throw every later user of the
 * module onto their profile. The remembered entry goes, so the next pick from
 * the menu opens the start page directly. Elsewhere it is `landingPath`.
 */
export function refusedRouteFallback(fullPath: string, hasPermission: (permission: string) => boolean): string {
  const path = fullPath.split(/[?#]/)[0] ?? fullPath
  const mod = detectModule(path)
  if (mod && (!mod.permission || hasPermission(mod.permission)) && path !== mod.basePath) {
    try {
      if (localStorage.getItem(MODULE_ROUTE_KEY_PREFIX + mod.id) === fullPath) {
        localStorage.removeItem(MODULE_ROUTE_KEY_PREFIX + mod.id)
      }
    } catch { /* private mode — nothing remembered to forget */ }
    return mod.basePath
  }
  const fallback = landingPath(hasPermission)
  return fallback === fullPath ? '/profile' : fallback
}

/** Forget every module's remembered page — the next user starts fresh. */
export function clearModuleRoutes(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(MODULE_ROUTE_KEY_PREFIX)) localStorage.removeItem(key)
    }
  } catch { /* private mode */ }
}

/**
 * Get the default route name for a module.
 */
export function getModuleDefaultRoute(mod: ModuleConfig): string {
  return mod.routes[0]?.name as string
}
