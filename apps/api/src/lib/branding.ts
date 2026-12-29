import type { EnvBindings } from '../types/env';
import { recordAdminAuditLog } from './admin-audit';
import { AppError } from './errors';

export const MAX_BRANDING_LOGO_BYTES = 1 * 1024 * 1024; // 1 Mo max
export const MAX_HERO_IMAGE_BYTES = 2 * 1024 * 1024; // 2 Mo max
export const MAX_HERO_SLIDES = 6;
export const MAX_FEATURED_DOCS_PER_SLIDE = 3;
export const REQUIRED_QUICK_PILLS = 3;
export const DEFAULT_LOGO_SIZE = 32;
export const MIN_LOGO_SIZE = 24;
export const MAX_LOGO_SIZE = 56;
export const DEFAULT_HEADER_ICON_SIZE = 24;
export const MIN_HEADER_ICON_SIZE = 20;
export const MAX_HEADER_ICON_SIZE = 36;
export const DEFAULT_FOOTER_ICON_SIZE = 30;
export const MIN_FOOTER_ICON_SIZE = 22;
export const MAX_FOOTER_ICON_SIZE = 38;

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,40}$/;

export type HeroVisualMode = 'image' | 'documents';
export type HeroActionType = 'none' | 'document' | 'category' | 'subscriptions';
export type QuickPillFilterType = 'all' | 'category' | 'doc_type' | 'sort' | 'favorites';
export type CatalogLayoutMode = 'grid' | 'list';

interface StoredHomeHeroSlide {
  id: string;
  enabled: boolean;
  badgeLeft: string | null;
  badgeRight: string | null;
  title: string | null;
  subtitle: string | null;
  visualMode: HeroVisualMode;
  imageR2Key: string | null;
  imageMimeType: string | null;
  imageVersion: number;
  featuredDocumentIds: string[];
  actionType: HeroActionType;
  actionValue: string | null;
}

export interface HomeHeroFeaturedDoc {
  id: string;
  title: string;
  hasCover: boolean;
  coverUrl: string | null;
  docType: 'physical' | 'digital';
}

export interface PublicHomeHeroSlide {
  id: string;
  enabled: boolean;
  badgeLeft: string | null;
  badgeRight: string | null;
  title: string | null;
  subtitle: string | null;
  visualMode: HeroVisualMode;
  hasImage: boolean;
  imageUrl: string | null;
  imageVersion: number;
  featuredDocumentIds: string[];
  featuredDocuments: HomeHeroFeaturedDoc[];
  actionType: HeroActionType;
  actionValue: string | null;
}

export interface HomeQuickPill {
  id: string;
  label: string;
  filterType: QuickPillFilterType;
  filterValue: string | null;
}

interface StoredHomeLayoutConfig {
  showAppTitle: boolean;
  logoSize: number;
  headerIconSize: number;
  footerIconSize: number;
  showGreeting: boolean;
  greetingTemplate: string;
  guestGreetingText: string;
  showHero: boolean;
  heroAutoPlay: boolean;
  heroSlides: StoredHomeHeroSlide[];
  showQuickPills: boolean;
  quickPills: HomeQuickPill[];
  showCategoryBar: boolean;
  catalogLayout: CatalogLayoutMode;
  showCardAuthor: boolean;
  showCardRating: boolean;
  showCardDocType: boolean;
}

export interface PublicHomeLayoutConfig {
  showGreeting: boolean;
  greetingTemplate: string;
  guestGreetingText: string;
  showHero: boolean;
  heroAutoPlay: boolean;
  heroSlides: PublicHomeHeroSlide[];
  showQuickPills: boolean;
  quickPills: HomeQuickPill[];
  showCategoryBar: boolean;
  catalogLayout: CatalogLayoutMode;
  showCardAuthor: boolean;
  showCardRating: boolean;
  showCardDocType: boolean;
}

export interface AdminBrandingHomeOptions {
  categories: Array<{ id: string; slug: string; name: string }>;
  documents: Array<{
    id: string;
    title: string;
    docType: 'physical' | 'digital';
    hasCover: boolean;
    coverUrl: string | null;
    priceAmount: number;
    currency: string;
  }>;
}

interface BrandingDbRow {
  id: string;
  app_title: string;
  show_logo: number;
  logo_r2_key: string | null;
  logo_mime_type: string | null;
  logo_version: number;
  show_header: number;
  header_bg_color: string | null;
  header_text_color: string | null;
  footer_bg_color: string | null;
  footer_active_icon_color: string | null;
  footer_inactive_icon_color: string | null;
  home_layout_json: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface PublicBrandingConfig {
  appTitle: string;
  showAppTitle: boolean;
  showLogo: boolean;
  logoSize: number;
  hasLogo: boolean;
  logoUrl: string | null;
  logoVersion: number;
  showHeader: boolean;
  headerIconSize: number;
  headerBgColor: string | null;
  headerTextColor: string | null;
  footerBgColor: string | null;
  footerActiveIconColor: string | null;
  footerInactiveIconColor: string | null;
  footerIconSize: number;
  homeLayout: PublicHomeLayoutConfig;
  updatedAt: string | null;
}

export interface AdminBrandingConfigView extends PublicBrandingConfig {
  configured: boolean;
  logoMimeType: string | null;
  updatedBy: string | null;
}

export interface UpdateBrandingInput {
  appTitle?: unknown;
  showAppTitle?: unknown;
  showLogo?: unknown;
  logoSize?: unknown;
  showHeader?: unknown;
  headerIconSize?: unknown;
  headerBgColor?: unknown;
  headerTextColor?: unknown;
  footerBgColor?: unknown;
  footerActiveIconColor?: unknown;
  footerInactiveIconColor?: unknown;
  footerIconSize?: unknown;
  homeLayout?: unknown;
}

const DEFAULT_STORED_HERO_SLIDES: StoredHomeHeroSlide[] = [
  {
    id: 'slide_nouveautes',
    enabled: true,
    badgeLeft: 'Nouveaux',
    badgeRight: 'SÉLECTION',
    title: 'Découvrez le catalogue NRISA',
    subtitle: 'Documents physiques et numériques vérifiés',
    visualMode: 'documents',
    imageR2Key: null,
    imageMimeType: null,
    imageVersion: 0,
    featuredDocumentIds: [],
    actionType: 'none',
    actionValue: null,
  },
  {
    id: 'slide_abonnements',
    enabled: true,
    badgeLeft: 'Abonnement',
    badgeRight: 'LECTURE',
    title: 'Accédez aux ouvrages numériques',
    subtitle: 'Lisez en illimité depuis votre mobile',
    visualMode: 'documents',
    imageR2Key: null,
    imageMimeType: null,
    imageVersion: 0,
    featuredDocumentIds: [],
    actionType: 'subscriptions',
    actionValue: null,
  },
];

const DEFAULT_QUICK_PILLS: HomeQuickPill[] = [
  { id: 'pill_1', label: 'Tous', filterType: 'all', filterValue: null },
  { id: 'pill_2', label: 'Physique', filterType: 'doc_type', filterValue: 'physical' },
  { id: 'pill_3', label: 'Numérique', filterType: 'doc_type', filterValue: 'digital' },
];

const DEFAULT_STORED_HOME_LAYOUT: StoredHomeLayoutConfig = {
  showAppTitle: true,
  logoSize: DEFAULT_LOGO_SIZE,
  headerIconSize: DEFAULT_HEADER_ICON_SIZE,
  footerIconSize: DEFAULT_FOOTER_ICON_SIZE,
  showGreeting: true,
  greetingTemplate: 'Bienvenue {nom}.',
  guestGreetingText: '',
  showHero: true,
  heroAutoPlay: true,
  heroSlides: DEFAULT_STORED_HERO_SLIDES,
  showQuickPills: true,
  quickPills: DEFAULT_QUICK_PILLS,
  showCategoryBar: true,
  catalogLayout: 'grid',
  showCardAuthor: true,
  showCardRating: true,
  showCardDocType: true,
};

export const DEFAULT_PUBLIC_HOME_LAYOUT: PublicHomeLayoutConfig = {
  showGreeting: DEFAULT_STORED_HOME_LAYOUT.showGreeting,
  greetingTemplate: DEFAULT_STORED_HOME_LAYOUT.greetingTemplate,
  guestGreetingText: DEFAULT_STORED_HOME_LAYOUT.guestGreetingText,
  showHero: DEFAULT_STORED_HOME_LAYOUT.showHero,
  heroAutoPlay: DEFAULT_STORED_HOME_LAYOUT.heroAutoPlay,
  heroSlides: DEFAULT_STORED_HERO_SLIDES.map((s) => ({
    id: s.id,
    enabled: s.enabled,
    badgeLeft: s.badgeLeft,
    badgeRight: s.badgeRight,
    title: s.title,
    subtitle: s.subtitle,
    visualMode: s.visualMode,
    hasImage: false,
    imageUrl: null,
    imageVersion: 0,
    featuredDocumentIds: [],
    featuredDocuments: [],
    actionType: s.actionType,
    actionValue: s.actionValue,
  })),
  showQuickPills: DEFAULT_STORED_HOME_LAYOUT.showQuickPills,
  quickPills: DEFAULT_QUICK_PILLS.map((p) => ({ ...p })),
  showCategoryBar: DEFAULT_STORED_HOME_LAYOUT.showCategoryBar,
  catalogLayout: DEFAULT_STORED_HOME_LAYOUT.catalogLayout,
  showCardAuthor: DEFAULT_STORED_HOME_LAYOUT.showCardAuthor,
  showCardRating: DEFAULT_STORED_HOME_LAYOUT.showCardRating,
  showCardDocType: DEFAULT_STORED_HOME_LAYOUT.showCardDocType,
};

export const DEFAULT_PUBLIC_BRANDING: PublicBrandingConfig = {
  appTitle: 'NRISA',
  showAppTitle: true,
  showLogo: true,
  logoSize: DEFAULT_LOGO_SIZE,
  hasLogo: false,
  logoUrl: null,
  logoVersion: 0,
  showHeader: true,
  headerIconSize: DEFAULT_HEADER_ICON_SIZE,
  headerBgColor: null,
  headerTextColor: null,
  footerBgColor: null,
  footerActiveIconColor: null,
  footerInactiveIconColor: null,
  footerIconSize: DEFAULT_FOOTER_ICON_SIZE,
  homeLayout: DEFAULT_PUBLIC_HOME_LAYOUT,
  updatedAt: null,
};

const VALID_VISUAL_MODES = new Set<HeroVisualMode>(['image', 'documents']);
const VALID_ACTION_TYPES = new Set<HeroActionType>([
  'none',
  'document',
  'category',
  'subscriptions',
]);
const VALID_PILL_FILTER_TYPES = new Set<QuickPillFilterType>([
  'all',
  'category',
  'doc_type',
  'sort',
  'favorites',
]);
const VALID_DOC_TYPE_VALUES = new Set(['physical', 'digital']);
const VALID_SORT_VALUES = new Set(['recent', 'price_asc', 'price_desc', 'rating_desc', 'title_asc']);
const VALID_CATALOG_LAYOUTS = new Set<CatalogLayoutMode>(['grid', 'list']);

function parseBoundedInt(
  raw: unknown,
  min: number,
  max: number,
  label: string,
): number {
  const num = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} doit être un nombre entre ${min} et ${max}.`);
  }
  const rounded = Math.round(num);
  if (rounded < min || rounded > max) {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} doit être compris entre ${min} et ${max} px.`);
  }
  return rounded;
}

function clampStoredInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

function parseOptionalHexColor(raw: unknown, label: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} doit être un code couleur hexadécimal (#RRGGBB).`);
  }
  const clean = raw.trim();
  if (clean === '') return null;
  if (!HEX_COLOR_REGEX.test(clean)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${label} invalide. Format attendu : #RRGGBB (ex. #0066CC).`,
    );
  }
  return clean.toUpperCase();
}

function parseOptionalText(raw: unknown, maxLen: number, label: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${label} doit être une chaîne de caractères.`);
  }
  const clean = raw.trim();
  if (clean.length === 0) return null;
  return clean.slice(0, maxLen);
}

function parseSafeSlideId(raw: unknown): string {
  if (typeof raw !== 'string' || !SAFE_ID_REGEX.test(raw.trim())) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Identifiant de slide invalide (lettres, chiffres, tirets ou underscores, 1 à 40 caractères).',
    );
  }
  return raw.trim();
}

function cloneDefaultStoredHomeLayout(): StoredHomeLayoutConfig {
  return {
    ...DEFAULT_STORED_HOME_LAYOUT,
    heroSlides: DEFAULT_STORED_HERO_SLIDES.map((s) => ({
      ...s,
      featuredDocumentIds: [...s.featuredDocumentIds],
    })),
    quickPills: DEFAULT_QUICK_PILLS.map((p) => ({ ...p })),
  };
}

function parseStoredHomeLayout(rawJson: string | null | undefined): StoredHomeLayoutConfig {
  if (!rawJson || !rawJson.trim()) {
    return cloneDefaultStoredHomeLayout();
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<StoredHomeLayoutConfig> | null;
    if (!parsed || typeof parsed !== 'object') {
      return cloneDefaultStoredHomeLayout();
    }
    const base = cloneDefaultStoredHomeLayout();
    const heroSlides: StoredHomeHeroSlide[] = Array.isArray(parsed.heroSlides)
      ? parsed.heroSlides
          .filter((item): item is StoredHomeHeroSlide => Boolean(item && typeof item === 'object'))
          .slice(0, MAX_HERO_SLIDES)
          .map((item, idx) => ({
            id: typeof item.id === 'string' && SAFE_ID_REGEX.test(item.id) ? item.id : `slide_${idx + 1}`,
            enabled: item.enabled !== false,
            badgeLeft: typeof item.badgeLeft === 'string' && item.badgeLeft.trim() ? item.badgeLeft.trim().slice(0, 28) : null,
            badgeRight: typeof item.badgeRight === 'string' && item.badgeRight.trim() ? item.badgeRight.trim().slice(0, 28) : null,
            title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 60) : null,
            subtitle: typeof item.subtitle === 'string' && item.subtitle.trim() ? item.subtitle.trim().slice(0, 100) : null,
            visualMode: VALID_VISUAL_MODES.has(item.visualMode) ? item.visualMode : 'documents',
            imageR2Key: typeof item.imageR2Key === 'string' && item.imageR2Key.trim() ? item.imageR2Key.trim() : null,
            imageMimeType: typeof item.imageMimeType === 'string' && item.imageMimeType.trim() ? item.imageMimeType.trim() : null,
            imageVersion: typeof item.imageVersion === 'number' && Number.isFinite(item.imageVersion) ? Math.max(0, Math.floor(item.imageVersion)) : 0,
            featuredDocumentIds: Array.isArray(item.featuredDocumentIds)
              ? item.featuredDocumentIds
                  .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
                  .slice(0, MAX_FEATURED_DOCS_PER_SLIDE)
              : [],
            actionType: VALID_ACTION_TYPES.has(item.actionType) ? item.actionType : 'none',
            actionValue: typeof item.actionValue === 'string' && item.actionValue.trim() ? item.actionValue.trim().slice(0, 80) : null,
          }))
      : base.heroSlides;

    const quickPills: HomeQuickPill[] =
      Array.isArray(parsed.quickPills) && parsed.quickPills.length === REQUIRED_QUICK_PILLS
        ? parsed.quickPills.map((item, idx) => {
            const fallback = base.quickPills[idx]!;
            if (!item || typeof item !== 'object') return fallback;
            const filterType = VALID_PILL_FILTER_TYPES.has(item.filterType)
              ? item.filterType
              : fallback.filterType;
            return {
              id: typeof item.id === 'string' && SAFE_ID_REGEX.test(item.id) ? item.id : `pill_${idx + 1}`,
              label:
                typeof item.label === 'string' && item.label.trim()
                  ? item.label.trim().slice(0, 24)
                  : fallback.label,
              filterType,
              filterValue:
                typeof item.filterValue === 'string' && item.filterValue.trim()
                  ? item.filterValue.trim().slice(0, 60)
                  : null,
            };
          })
        : base.quickPills;

    return {
      showAppTitle: parsed.showAppTitle !== false,
      logoSize: clampStoredInt(parsed.logoSize, MIN_LOGO_SIZE, MAX_LOGO_SIZE, DEFAULT_LOGO_SIZE),
      headerIconSize: clampStoredInt(
        parsed.headerIconSize,
        MIN_HEADER_ICON_SIZE,
        MAX_HEADER_ICON_SIZE,
        DEFAULT_HEADER_ICON_SIZE,
      ),
      footerIconSize: clampStoredInt(
        parsed.footerIconSize,
        MIN_FOOTER_ICON_SIZE,
        MAX_FOOTER_ICON_SIZE,
        DEFAULT_FOOTER_ICON_SIZE,
      ),
      showGreeting: parsed.showGreeting !== false,
      greetingTemplate:
        typeof parsed.greetingTemplate === 'string' && parsed.greetingTemplate.trim()
          ? parsed.greetingTemplate.trim().slice(0, 80)
          : base.greetingTemplate,
      guestGreetingText:
        typeof parsed.guestGreetingText === 'string'
          ? parsed.guestGreetingText.trim().slice(0, 80)
          : base.guestGreetingText,
      showHero: parsed.showHero !== false,
      heroAutoPlay: parsed.heroAutoPlay !== false,
      heroSlides,
      showQuickPills: parsed.showQuickPills !== false,
      quickPills,
      showCategoryBar: parsed.showCategoryBar !== false,
      catalogLayout: VALID_CATALOG_LAYOUTS.has(parsed.catalogLayout as CatalogLayoutMode)
        ? (parsed.catalogLayout as CatalogLayoutMode)
        : base.catalogLayout,
      showCardAuthor: parsed.showCardAuthor !== false,
      showCardRating: parsed.showCardRating !== false,
      showCardDocType: parsed.showCardDocType !== false,
    };
  } catch {
    return cloneDefaultStoredHomeLayout();
  }
}

function validateAndMergeHomeLayoutInput(
  raw: unknown,
  existing: StoredHomeLayoutConfig,
): { next: StoredHomeLayoutConfig; removedR2Keys: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Configuration homeLayout invalide.');
  }
  const input = raw as Record<string, unknown>;
  const existingSlidesById = new Map(existing.heroSlides.map((s) => [s.id, s]));

  const showGreeting =
    input.showGreeting === undefined ? existing.showGreeting : Boolean(input.showGreeting);
  const greetingTemplate =
    input.greetingTemplate === undefined
      ? existing.greetingTemplate
      : (parseOptionalText(input.greetingTemplate, 80, 'Le texte de bienvenue') ?? 'Bienvenue {nom}.');
  const guestGreetingText =
    input.guestGreetingText === undefined
      ? existing.guestGreetingText
      : (parseOptionalText(input.guestGreetingText, 80, 'Le texte visiteur') ?? '');
  const showHero = input.showHero === undefined ? existing.showHero : Boolean(input.showHero);
  const heroAutoPlay =
    input.heroAutoPlay === undefined ? existing.heroAutoPlay : Boolean(input.heroAutoPlay);
  const showQuickPills =
    input.showQuickPills === undefined ? existing.showQuickPills : Boolean(input.showQuickPills);
  const showCategoryBar =
    input.showCategoryBar === undefined ? existing.showCategoryBar : Boolean(input.showCategoryBar);

  let catalogLayout: CatalogLayoutMode = existing.catalogLayout;
  if (input.catalogLayout !== undefined) {
    if (
      typeof input.catalogLayout !== 'string' ||
      !VALID_CATALOG_LAYOUTS.has(input.catalogLayout as CatalogLayoutMode)
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Mise en page catalogue invalide ("grid" ou "list" attendu).',
      );
    }
    catalogLayout = input.catalogLayout as CatalogLayoutMode;
  }

  const showCardAuthor =
    input.showCardAuthor === undefined ? existing.showCardAuthor : Boolean(input.showCardAuthor);
  const showCardRating =
    input.showCardRating === undefined ? existing.showCardRating : Boolean(input.showCardRating);
  const showCardDocType =
    input.showCardDocType === undefined ? existing.showCardDocType : Boolean(input.showCardDocType);

  let heroSlides = existing.heroSlides;
  const removedR2Keys: string[] = [];

  if (input.heroSlides !== undefined) {
    if (!Array.isArray(input.heroSlides)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'heroSlides doit être un tableau.');
    }
    if (input.heroSlides.length > MAX_HERO_SLIDES) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Maximum ${MAX_HERO_SLIDES} slides autorisés dans le carrousel.`,
      );
    }
    const seenIds = new Set<string>();
    const validatedSlides: StoredHomeHeroSlide[] = [];

    for (const rawSlide of input.heroSlides) {
      if (!rawSlide || typeof rawSlide !== 'object' || Array.isArray(rawSlide)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Chaque slide du carrousel doit être un objet.');
      }
      const s = rawSlide as Record<string, unknown>;
      const id = parseSafeSlideId(s.id);
      if (seenIds.has(id)) {
        throw new AppError(400, 'VALIDATION_ERROR', `Identifiant de slide dupliqué : ${id}.`);
      }
      seenIds.add(id);

      const prev = existingSlidesById.get(id);
      const visualModeRaw = s.visualMode === undefined ? (prev?.visualMode ?? 'documents') : s.visualMode;
      if (typeof visualModeRaw !== 'string' || !VALID_VISUAL_MODES.has(visualModeRaw as HeroVisualMode)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'visualMode invalide ("image" ou "documents" attendu).',
        );
      }

      const actionTypeRaw = s.actionType === undefined ? (prev?.actionType ?? 'none') : s.actionType;
      if (typeof actionTypeRaw !== 'string' || !VALID_ACTION_TYPES.has(actionTypeRaw as HeroActionType)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'actionType invalide ("none", "document", "category" ou "subscriptions" attendu).',
        );
      }

      let featuredDocumentIds: string[] = prev?.featuredDocumentIds ?? [];
      if (s.featuredDocumentIds !== undefined) {
        if (!Array.isArray(s.featuredDocumentIds)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'featuredDocumentIds doit être un tableau.');
        }
        if (s.featuredDocumentIds.length > MAX_FEATURED_DOCS_PER_SLIDE) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            `Maximum ${MAX_FEATURED_DOCS_PER_SLIDE} documents par slide.`,
          );
        }
        const uniqueDocs: string[] = [];
        for (const docId of s.featuredDocumentIds) {
          if (typeof docId !== 'string' || !docId.trim() || docId.trim().length > 80) {
            throw new AppError(400, 'VALIDATION_ERROR', 'Identifiant de document mis en avant invalide.');
          }
          const cleanId = docId.trim();
          if (!uniqueDocs.includes(cleanId)) uniqueDocs.push(cleanId);
        }
        featuredDocumentIds = uniqueDocs;
      }

      const actionValue =
        actionTypeRaw === 'none' || actionTypeRaw === 'subscriptions'
          ? null
          : parseOptionalText(s.actionValue, 80, 'La cible de l’action');

      validatedSlides.push({
        id,
        enabled: s.enabled === undefined ? (prev?.enabled ?? true) : Boolean(s.enabled),
        badgeLeft:
          s.badgeLeft === undefined
            ? (prev?.badgeLeft ?? null)
            : parseOptionalText(s.badgeLeft, 28, 'Le badge haut-gauche'),
        badgeRight:
          s.badgeRight === undefined
            ? (prev?.badgeRight ?? null)
            : parseOptionalText(s.badgeRight, 28, 'Le badge haut-droite'),
        title:
          s.title === undefined
            ? (prev?.title ?? null)
            : parseOptionalText(s.title, 60, 'Le titre du slide'),
        subtitle:
          s.subtitle === undefined
            ? (prev?.subtitle ?? null)
            : parseOptionalText(s.subtitle, 100, 'Le sous-titre du slide'),
        visualMode: visualModeRaw as HeroVisualMode,
        imageR2Key: prev?.imageR2Key ?? null,
        imageMimeType: prev?.imageMimeType ?? null,
        imageVersion: prev?.imageVersion ?? 0,
        featuredDocumentIds,
        actionType: actionTypeRaw as HeroActionType,
        actionValue,
      });
    }

    for (const prevSlide of existing.heroSlides) {
      if (!seenIds.has(prevSlide.id) && prevSlide.imageR2Key) {
        removedR2Keys.push(prevSlide.imageR2Key);
      }
    }
    heroSlides = validatedSlides;
  }

  let quickPills = existing.quickPills;
  if (input.quickPills !== undefined) {
    if (!Array.isArray(input.quickPills) || input.quickPills.length !== REQUIRED_QUICK_PILLS) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `La rangée de pilules doit contenir exactement ${REQUIRED_QUICK_PILLS} éléments.`,
      );
    }
    quickPills = input.quickPills.map((rawPill, idx) => {
      if (!rawPill || typeof rawPill !== 'object' || Array.isArray(rawPill)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Chaque pilule doit être un objet valide.');
      }
      const p = rawPill as Record<string, unknown>;
      const id =
        typeof p.id === 'string' && SAFE_ID_REGEX.test(p.id.trim())
          ? p.id.trim()
          : `pill_${idx + 1}`;
      const label = parseOptionalText(p.label, 24, `Le libellé de la pilule ${idx + 1}`);
      if (!label) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Le libellé de la pilule ${idx + 1} est obligatoire.`,
        );
      }
      const filterType = p.filterType;
      if (typeof filterType !== 'string' || !VALID_PILL_FILTER_TYPES.has(filterType as QuickPillFilterType)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Type de filtre invalide pour la pilule ${idx + 1}.`,
        );
      }
      let filterValue = parseOptionalText(p.filterValue, 60, `La valeur de la pilule ${idx + 1}`);
      if (filterType === 'all' || filterType === 'favorites') {
        filterValue = null;
      } else if (filterType === 'doc_type') {
        if (!filterValue || !VALID_DOC_TYPE_VALUES.has(filterValue)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            `Valeur de format invalide pour la pilule ${idx + 1} ("physical" ou "digital" attendu).`,
          );
        }
      } else if (filterType === 'sort') {
        if (!filterValue || !VALID_SORT_VALUES.has(filterValue)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            `Valeur de tri invalide pour la pilule ${idx + 1}.`,
          );
        }
      } else if (filterType === 'category' && !filterValue) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `Une catégorie doit être sélectionnée pour la pilule ${idx + 1}.`,
        );
      }

      return {
        id,
        label,
        filterType: filterType as QuickPillFilterType,
        filterValue,
      };
    });
  }

  return {
    next: {
      showAppTitle: existing.showAppTitle,
      logoSize: existing.logoSize,
      headerIconSize: existing.headerIconSize,
      footerIconSize: existing.footerIconSize,
      showGreeting,
      greetingTemplate,
      guestGreetingText,
      showHero,
      heroAutoPlay,
      heroSlides,
      showQuickPills,
      quickPills,
      showCategoryBar,
      catalogLayout,
      showCardAuthor,
      showCardRating,
      showCardDocType,
    },
    removedR2Keys,
  };
}

/**
 * Détecte le vrai type d'image via ses magic bytes (PNG, JPEG, WebP).
 * Refuse explicitement SVG / HTML / fichiers inconnus pour prévenir tout XSS.
 */
export function detectSafeLogoImageFormat(
  bytes: Uint8Array,
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (bytes.length < 12) return null;

  // PNG : 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // JPEG : FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // WebP : RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  return null;
}

async function loadBrandingRow(db: D1Database): Promise<BrandingDbRow | null> {
  try {
    return await db
      .prepare('SELECT * FROM app_branding_configs WHERE id = ? LIMIT 1')
      .bind('default')
      .first<BrandingDbRow>();
  } catch {
    return null;
  }
}

async function hydrateHomeLayout(
  db: D1Database,
  stored: StoredHomeLayoutConfig,
): Promise<PublicHomeLayoutConfig> {
  const allDocIds = Array.from(
    new Set(stored.heroSlides.flatMap((slide) => slide.featuredDocumentIds)),
  );

  const docsById = new Map<string, HomeHeroFeaturedDoc>();
  if (allDocIds.length > 0) {
    try {
      const placeholders = allDocIds.map(() => '?').join(', ');
      const result = await db
        .prepare(
          `SELECT id, title, doc_type, cover_r2_key
           FROM documents
           WHERE validation_status = 'approved' AND id IN (${placeholders})`,
        )
        .bind(...allDocIds)
        .all<{
          id: string;
          title: string;
          doc_type: string;
          cover_r2_key: string | null;
        }>();
      for (const row of result.results ?? []) {
        const hasCover = Boolean(row.cover_r2_key);
        docsById.set(row.id, {
          id: row.id,
          title: row.title,
          hasCover,
          coverUrl: hasCover ? `/v1/catalog/documents/${encodeURIComponent(row.id)}/cover` : null,
          docType: row.doc_type === 'physical' ? 'physical' : 'digital',
        });
      }
    } catch {
      // Ne jamais bloquer /v1/meta si la table documents n'est pas encore accessible
    }
  }

  return {
    showGreeting: stored.showGreeting,
    greetingTemplate: stored.greetingTemplate,
    guestGreetingText: stored.guestGreetingText,
    showHero: stored.showHero,
    heroAutoPlay: stored.heroAutoPlay,
    heroSlides: stored.heroSlides.map((s) => {
      const hasImage = Boolean(s.imageR2Key);
      const featuredDocuments = s.featuredDocumentIds
        .map((id) => docsById.get(id))
        .filter((doc): doc is HomeHeroFeaturedDoc => Boolean(doc));
      return {
        id: s.id,
        enabled: s.enabled,
        badgeLeft: s.badgeLeft,
        badgeRight: s.badgeRight,
        title: s.title,
        subtitle: s.subtitle,
        visualMode: s.visualMode,
        hasImage,
        imageUrl: hasImage
          ? `/v1/branding/hero-image/${encodeURIComponent(s.id)}?v=${s.imageVersion}`
          : null,
        imageVersion: s.imageVersion,
        featuredDocumentIds: [...s.featuredDocumentIds],
        featuredDocuments,
        actionType: s.actionType,
        actionValue: s.actionValue,
      };
    }),
    showQuickPills: stored.showQuickPills,
    quickPills: stored.quickPills.map((p) => ({ ...p })),
    showCategoryBar: stored.showCategoryBar,
    catalogLayout: stored.catalogLayout,
    showCardAuthor: stored.showCardAuthor,
    showCardRating: stored.showCardRating,
    showCardDocType: stored.showCardDocType,
  };
}

async function formatPublicBranding(
  db: D1Database,
  row: BrandingDbRow | null,
): Promise<PublicBrandingConfig> {
  if (!row) {
    return {
      ...DEFAULT_PUBLIC_BRANDING,
      homeLayout: await hydrateHomeLayout(db, cloneDefaultStoredHomeLayout()),
    };
  }
  const hasLogo = Boolean(row.logo_r2_key);
  const storedHome = parseStoredHomeLayout(row.home_layout_json);
  const homeLayout = await hydrateHomeLayout(db, storedHome);

  return {
    appTitle: row.app_title,
    showAppTitle: storedHome.showAppTitle,
    showLogo: row.show_logo === 1,
    logoSize: storedHome.logoSize,
    hasLogo,
    logoUrl: hasLogo ? `/v1/branding/logo?v=${row.logo_version}` : null,
    logoVersion: row.logo_version,
    showHeader: row.show_header === 1,
    headerIconSize: storedHome.headerIconSize,
    headerBgColor: row.header_bg_color,
    headerTextColor: row.header_text_color,
    footerBgColor: row.footer_bg_color,
    footerActiveIconColor: row.footer_active_icon_color,
    footerInactiveIconColor: row.footer_inactive_icon_color,
    footerIconSize: storedHome.footerIconSize,
    homeLayout,
    updatedAt: row.updated_at,
  };
}

async function formatAdminBranding(
  db: D1Database,
  row: BrandingDbRow | null,
): Promise<AdminBrandingConfigView> {
  const base = await formatPublicBranding(db, row);
  return {
    ...base,
    configured: Boolean(row),
    logoMimeType: row?.logo_mime_type ?? null,
    updatedBy: row?.updated_by ?? null,
  };
}

export async function getPublicBrandingConfig(env: EnvBindings): Promise<PublicBrandingConfig> {
  const row = await loadBrandingRow(env.DB);
  return formatPublicBranding(env.DB, row);
}

export async function getAdminBrandingConfig(env: EnvBindings): Promise<AdminBrandingConfigView> {
  const row = await loadBrandingRow(env.DB);
  return formatAdminBranding(env.DB, row);
}

export async function listAdminBrandingHomeOptions(
  env: EnvBindings,
): Promise<AdminBrandingHomeOptions> {
  const [catRes, docRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, slug, name
       FROM categories
       WHERE is_active = 1
       ORDER BY display_order ASC, name ASC`,
    ).all<{ id: string; slug: string; name: string }>(),
    env.DB.prepare(
      `SELECT id, title, doc_type, cover_r2_key, price_amount, currency
       FROM documents
       WHERE validation_status = 'approved'
       ORDER BY created_at DESC
       LIMIT 100`,
    ).all<{
      id: string;
      title: string;
      doc_type: string;
      cover_r2_key: string | null;
      price_amount: number;
      currency: string;
    }>(),
  ]);

  return {
    categories: (catRes.results ?? []).map((c) => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
    })),
    documents: (docRes.results ?? []).map((d) => {
      const hasCover = Boolean(d.cover_r2_key);
      return {
        id: d.id,
        title: d.title,
        docType: d.doc_type === 'physical' ? 'physical' : 'digital',
        hasCover,
        coverUrl: hasCover ? `/v1/catalog/documents/${encodeURIComponent(d.id)}/cover` : null,
        priceAmount: Number(d.price_amount ?? 0),
        currency: d.currency || 'XOF',
      };
    }),
  };
}

export async function updateAdminBrandingConfig(
  env: EnvBindings,
  adminId: string,
  input: UpdateBrandingInput,
): Promise<AdminBrandingConfigView> {
  const existing = await loadBrandingRow(env.DB);
  const existingHome = parseStoredHomeLayout(existing?.home_layout_json);

  let appTitle = existing?.app_title ?? 'NRISA';
  if (input.appTitle !== undefined) {
    if (typeof input.appTitle !== 'string' || input.appTitle.trim().length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', "Le nom affiché dans l'entête est obligatoire.");
    }
    appTitle = input.appTitle.trim().slice(0, 40);
  }

  const showLogo =
    input.showLogo === undefined ? (existing ? existing.show_logo === 1 : true) : Boolean(input.showLogo);
  const showHeader =
    input.showHeader === undefined
      ? (existing ? existing.show_header === 1 : true)
      : Boolean(input.showHeader);

  const headerBgColor =
    input.headerBgColor === undefined
      ? (existing?.header_bg_color ?? null)
      : parseOptionalHexColor(input.headerBgColor, "La couleur de fond de l'entête");

  const headerTextColor =
    input.headerTextColor === undefined
      ? (existing?.header_text_color ?? null)
      : parseOptionalHexColor(input.headerTextColor, "La couleur du texte de l'entête");

  const footerBgColor =
    input.footerBgColor === undefined
      ? (existing?.footer_bg_color ?? null)
      : parseOptionalHexColor(input.footerBgColor, 'La couleur de fond du pied de page');

  const footerActiveIconColor =
    input.footerActiveIconColor === undefined
      ? (existing?.footer_active_icon_color ?? null)
      : parseOptionalHexColor(input.footerActiveIconColor, "La couleur de l'icône active du pied de page");

  const footerInactiveIconColor =
    input.footerInactiveIconColor === undefined
      ? (existing?.footer_inactive_icon_color ?? null)
      : parseOptionalHexColor(
          input.footerInactiveIconColor,
          'La couleur des icônes inactives du pied de page',
        );

  const showAppTitle =
    input.showAppTitle === undefined ? existingHome.showAppTitle : Boolean(input.showAppTitle);
  const logoSize =
    input.logoSize === undefined
      ? existingHome.logoSize
      : parseBoundedInt(input.logoSize, MIN_LOGO_SIZE, MAX_LOGO_SIZE, 'La taille du logo');
  const headerIconSize =
    input.headerIconSize === undefined
      ? existingHome.headerIconSize
      : parseBoundedInt(
          input.headerIconSize,
          MIN_HEADER_ICON_SIZE,
          MAX_HEADER_ICON_SIZE,
          "La taille des icônes de l'entête",
        );
  const footerIconSize =
    input.footerIconSize === undefined
      ? existingHome.footerIconSize
      : parseBoundedInt(
          input.footerIconSize,
          MIN_FOOTER_ICON_SIZE,
          MAX_FOOTER_ICON_SIZE,
          'La taille des icônes du pied de page',
        );

  let nextHomeLayoutJson = existing?.home_layout_json ?? null;
  let removedR2Keys: string[] = [];
  const hasHeaderSizeOverrides =
    input.showAppTitle !== undefined ||
    input.logoSize !== undefined ||
    input.headerIconSize !== undefined ||
    input.footerIconSize !== undefined;
  if (input.homeLayout !== undefined) {
    const merged = validateAndMergeHomeLayoutInput(input.homeLayout, existingHome);
    nextHomeLayoutJson = JSON.stringify({
      ...merged.next,
      showAppTitle,
      logoSize,
      headerIconSize,
      footerIconSize,
    });
    removedR2Keys = merged.removedR2Keys;
  } else if (hasHeaderSizeOverrides) {
    nextHomeLayoutJson = JSON.stringify({
      ...existingHome,
      showAppTitle,
      logoSize,
      headerIconSize,
      footerIconSize,
    });
  }

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       home_layout_json, updated_by, updated_at
     ) VALUES (
       'default', ?, ?, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?,
       ?, ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       app_title = excluded.app_title,
       show_logo = excluded.show_logo,
       show_header = excluded.show_header,
       header_bg_color = excluded.header_bg_color,
       header_text_color = excluded.header_text_color,
       footer_bg_color = excluded.footer_bg_color,
       footer_active_icon_color = excluded.footer_active_icon_color,
       footer_inactive_icon_color = excluded.footer_inactive_icon_color,
       home_layout_json = excluded.home_layout_json,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      appTitle,
      showLogo ? 1 : 0,
      existing?.logo_r2_key ?? null,
      existing?.logo_mime_type ?? null,
      existing?.logo_version ?? 0,
      showHeader ? 1 : 0,
      headerBgColor,
      headerTextColor,
      footerBgColor,
      footerActiveIconColor,
      footerInactiveIconColor,
      nextHomeLayoutJson,
      adminId,
    )
    .run();

  if (removedR2Keys.length > 0 && env.DOCS_BUCKET && typeof env.DOCS_BUCKET.delete === 'function') {
    for (const key of removedR2Keys) {
      try {
        await env.DOCS_BUCKET.delete(key);
      } catch {
        // Nettoyage best-effort
      }
    }
  }

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.updated',
    targetType: 'app_branding_config',
    targetId: 'default',
    details: {
      appTitle,
      showAppTitle,
      showLogo,
      logoSize,
      showHeader,
      headerIconSize,
      headerBgColor,
      headerTextColor,
      footerBgColor,
      footerActiveIconColor,
      footerInactiveIconColor,
      footerIconSize,
      homeLayoutUpdated: input.homeLayout !== undefined,
    },
  });

  return formatAdminBranding(env.DB, await loadBrandingRow(env.DB));
}

export async function uploadAdminHeroSlideImage(
  env: EnvBindings,
  adminId: string,
  rawSlideId: string,
  bytes: Uint8Array,
): Promise<AdminBrandingConfigView> {
  const slideId = parseSafeSlideId(rawSlideId);

  if (bytes.byteLength === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', "Le fichier image de bannière est vide.");
  }
  if (bytes.byteLength > MAX_HERO_IMAGE_BYTES) {
    throw new AppError(
      413,
      'PAYLOAD_TOO_LARGE',
      "L'image de bannière dépasse la taille maximale autorisée (2 Mo).",
    );
  }

  const detected = detectSafeLogoImageFormat(bytes);
  if (!detected) {
    throw new AppError(
      400,
      'INVALID_IMAGE_FORMAT',
      'Format d’image non pris en charge. Utilisez uniquement PNG, JPEG ou WebP.',
    );
  }

  if (!env.DOCS_BUCKET || typeof env.DOCS_BUCKET.put !== 'function') {
    throw new AppError(
      500,
      'STORAGE_UNAVAILABLE',
      "Le stockage R2 est indisponible pour enregistrer l'image de bannière.",
    );
  }

  const existing = await loadBrandingRow(env.DB);
  const homeLayout = parseStoredHomeLayout(existing?.home_layout_json);
  const slideIndex = homeLayout.heroSlides.findIndex((s) => s.id === slideId);

  if (slideIndex === -1 && homeLayout.heroSlides.length >= MAX_HERO_SLIDES) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Impossible d'ajouter plus de ${MAX_HERO_SLIDES} slides.`,
    );
  }

  const prevSlide = slideIndex >= 0 ? homeLayout.heroSlides[slideIndex]! : null;
  const nextVersion = (prevSlide?.imageVersion ?? 0) + 1;
  const r2Key = `branding/hero-${slideId}-v${nextVersion}.${detected.ext}`;

  await env.DOCS_BUCKET.put(r2Key, bytes, {
    httpMetadata: {
      contentType: detected.mimeType,
      cacheControl: 'public, max-age=86400',
    },
  });

  if (
    prevSlide?.imageR2Key &&
    prevSlide.imageR2Key !== r2Key &&
    typeof env.DOCS_BUCKET.delete === 'function'
  ) {
    try {
      await env.DOCS_BUCKET.delete(prevSlide.imageR2Key);
    } catch {
      // Nettoyage best-effort
    }
  }

  if (slideIndex >= 0) {
    homeLayout.heroSlides[slideIndex] = {
      ...prevSlide!,
      visualMode: 'image',
      imageR2Key: r2Key,
      imageMimeType: detected.mimeType,
      imageVersion: nextVersion,
    };
  } else {
    homeLayout.heroSlides.push({
      id: slideId,
      enabled: true,
      badgeLeft: 'Nouveaux',
      badgeRight: null,
      title: null,
      subtitle: null,
      visualMode: 'image',
      imageR2Key: r2Key,
      imageMimeType: detected.mimeType,
      imageVersion: nextVersion,
      featuredDocumentIds: [],
      actionType: 'none',
      actionValue: null,
    });
  }

  const homeLayoutJson = JSON.stringify(homeLayout);

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       home_layout_json, updated_by, updated_at
     ) VALUES (
       'default', ?, ?, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?,
       ?, ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       home_layout_json = excluded.home_layout_json,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      existing?.app_title ?? 'NRISA',
      existing ? existing.show_logo : 1,
      existing?.logo_r2_key ?? null,
      existing?.logo_mime_type ?? null,
      existing?.logo_version ?? 0,
      existing ? existing.show_header : 1,
      existing?.header_bg_color ?? null,
      existing?.header_text_color ?? null,
      existing?.footer_bg_color ?? null,
      existing?.footer_active_icon_color ?? null,
      existing?.footer_inactive_icon_color ?? null,
      homeLayoutJson,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.hero_image_uploaded',
    targetType: 'app_branding_config',
    targetId: slideId,
    details: {
      r2Key,
      mimeType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      imageVersion: nextVersion,
    },
  });

  return formatAdminBranding(env.DB, await loadBrandingRow(env.DB));
}

export async function deleteAdminHeroSlideImage(
  env: EnvBindings,
  adminId: string,
  rawSlideId: string,
): Promise<AdminBrandingConfigView> {
  const slideId = parseSafeSlideId(rawSlideId);
  const existing = await loadBrandingRow(env.DB);
  const homeLayout = parseStoredHomeLayout(existing?.home_layout_json);
  const slideIndex = homeLayout.heroSlides.findIndex((s) => s.id === slideId);

  if (slideIndex >= 0) {
    const prev = homeLayout.heroSlides[slideIndex]!;
    if (prev.imageR2Key && env.DOCS_BUCKET && typeof env.DOCS_BUCKET.delete === 'function') {
      try {
        await env.DOCS_BUCKET.delete(prev.imageR2Key);
      } catch {
        // Nettoyage best-effort
      }
    }
    homeLayout.heroSlides[slideIndex] = {
      ...prev,
      imageR2Key: null,
      imageMimeType: null,
      imageVersion: prev.imageVersion + 1,
    };

    await env.DB.prepare(
      `INSERT INTO app_branding_configs (
         id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
         show_header, header_bg_color, header_text_color,
         footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
         home_layout_json, updated_by, updated_at
       ) VALUES (
         'default', ?, ?, ?, ?, ?,
         ?, ?, ?,
         ?, ?, ?,
         ?, ?, datetime('now')
       )
       ON CONFLICT(id) DO UPDATE SET
         home_layout_json = excluded.home_layout_json,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`,
    )
      .bind(
        existing?.app_title ?? 'NRISA',
        existing ? existing.show_logo : 1,
        existing?.logo_r2_key ?? null,
        existing?.logo_mime_type ?? null,
        existing?.logo_version ?? 0,
        existing ? existing.show_header : 1,
        existing?.header_bg_color ?? null,
        existing?.header_text_color ?? null,
        existing?.footer_bg_color ?? null,
        existing?.footer_active_icon_color ?? null,
        existing?.footer_inactive_icon_color ?? null,
        JSON.stringify(homeLayout),
        adminId,
      )
      .run();
  }

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.hero_image_deleted',
    targetType: 'app_branding_config',
    targetId: slideId,
  });

  return formatAdminBranding(env.DB, await loadBrandingRow(env.DB));
}

export async function uploadAdminBrandingLogo(
  env: EnvBindings,
  adminId: string,
  bytes: Uint8Array,
): Promise<AdminBrandingConfigView> {
  if (bytes.byteLength === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Le fichier logo est vide.');
  }
  if (bytes.byteLength > MAX_BRANDING_LOGO_BYTES) {
    throw new AppError(
      413,
      'PAYLOAD_TOO_LARGE',
      'Le logo dépasse la taille maximale autorisée (1 Mo).',
    );
  }

  const detected = detectSafeLogoImageFormat(bytes);
  if (!detected) {
    throw new AppError(
      400,
      'INVALID_IMAGE_FORMAT',
      'Format de logo non pris en charge. Utilisez uniquement PNG, JPEG ou WebP.',
    );
  }

  if (!env.DOCS_BUCKET || typeof env.DOCS_BUCKET.put !== 'function') {
    throw new AppError(
      500,
      'STORAGE_UNAVAILABLE',
      'Le stockage R2 est indisponible pour enregistrer le logo.',
    );
  }

  const existing = await loadBrandingRow(env.DB);
  const nextVersion = (existing?.logo_version ?? 0) + 1;
  const r2Key = `branding/logo-v${nextVersion}.${detected.ext}`;

  await env.DOCS_BUCKET.put(r2Key, bytes, {
    httpMetadata: {
      contentType: detected.mimeType,
      cacheControl: 'public, max-age=86400',
    },
  });

  if (existing?.logo_r2_key && existing.logo_r2_key !== r2Key && typeof env.DOCS_BUCKET.delete === 'function') {
    try {
      await env.DOCS_BUCKET.delete(existing.logo_r2_key);
    } catch {
      // Nettoyage best-effort de l'ancienne version
    }
  }

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       home_layout_json, updated_by, updated_at
     ) VALUES (
       'default', ?, 1, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?,
       ?, ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       show_logo = 1,
       logo_r2_key = excluded.logo_r2_key,
       logo_mime_type = excluded.logo_mime_type,
       logo_version = excluded.logo_version,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      existing?.app_title ?? 'NRISA',
      r2Key,
      detected.mimeType,
      nextVersion,
      existing ? existing.show_header : 1,
      existing?.header_bg_color ?? null,
      existing?.header_text_color ?? null,
      existing?.footer_bg_color ?? null,
      existing?.footer_active_icon_color ?? null,
      existing?.footer_inactive_icon_color ?? null,
      existing?.home_layout_json ?? null,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.logo_uploaded',
    targetType: 'app_branding_config',
    targetId: 'default',
    details: {
      r2Key,
      mimeType: detected.mimeType,
      sizeBytes: bytes.byteLength,
      logoVersion: nextVersion,
    },
  });

  return formatAdminBranding(env.DB, await loadBrandingRow(env.DB));
}

export async function deleteAdminBrandingLogo(
  env: EnvBindings,
  adminId: string,
): Promise<AdminBrandingConfigView> {
  const existing = await loadBrandingRow(env.DB);
  if (existing?.logo_r2_key && env.DOCS_BUCKET && typeof env.DOCS_BUCKET.delete === 'function') {
    try {
      await env.DOCS_BUCKET.delete(existing.logo_r2_key);
    } catch {
      // Nettoyage best-effort
    }
  }

  if (existing) {
    await env.DB.prepare(
      `UPDATE app_branding_configs
       SET logo_r2_key = NULL, logo_mime_type = NULL, logo_version = logo_version + 1,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = 'default'`,
    )
      .bind(adminId)
      .run();
  }

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.logo_deleted',
    targetType: 'app_branding_config',
    targetId: 'default',
  });

  return formatAdminBranding(env.DB, await loadBrandingRow(env.DB));
}

export async function resetAdminBrandingConfig(
  env: EnvBindings,
  adminId: string,
): Promise<AdminBrandingConfigView> {
  const existing = await loadBrandingRow(env.DB);
  const existingHome = parseStoredHomeLayout(existing?.home_layout_json);

  if (env.DOCS_BUCKET && typeof env.DOCS_BUCKET.delete === 'function') {
    for (const slide of existingHome.heroSlides) {
      if (slide.imageR2Key) {
        try {
          await env.DOCS_BUCKET.delete(slide.imageR2Key);
        } catch {
          // Nettoyage best-effort
        }
      }
    }
  }

  await env.DB.prepare(
    `INSERT INTO app_branding_configs (
       id, app_title, show_logo, logo_r2_key, logo_mime_type, logo_version,
       show_header, header_bg_color, header_text_color,
       footer_bg_color, footer_active_icon_color, footer_inactive_icon_color,
       home_layout_json, updated_by, updated_at
     ) VALUES (
       'default', 'NRISA', 1, ?, ?, ?,
       1, NULL, NULL,
       NULL, NULL, NULL,
       NULL, ?, datetime('now')
     )
     ON CONFLICT(id) DO UPDATE SET
       app_title = 'NRISA',
       show_logo = 1,
       show_header = 1,
       header_bg_color = NULL,
       header_text_color = NULL,
       footer_bg_color = NULL,
       footer_active_icon_color = NULL,
       footer_inactive_icon_color = NULL,
       home_layout_json = NULL,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`,
  )
    .bind(
      existing?.logo_r2_key ?? null,
      existing?.logo_mime_type ?? null,
      existing?.logo_version ?? 0,
      adminId,
    )
    .run();

  await recordAdminAuditLog(env.DB, {
    adminId,
    action: 'app_branding.reset',
    targetType: 'app_branding_config',
    targetId: 'default',
  });

  return formatAdminBranding(env.DB, await loadBrandingRow(env.DB));
}

export async function servePublicBrandingLogo(env: EnvBindings): Promise<{
  body: ArrayBuffer | ReadableStream;
  contentType: string;
  etag: string;
} | null> {
  const row = await loadBrandingRow(env.DB);
  if (!row?.logo_r2_key || !env.DOCS_BUCKET || typeof env.DOCS_BUCKET.get !== 'function') {
    return null;
  }
  const obj = await env.DOCS_BUCKET.get(row.logo_r2_key);
  if (!obj) return null;
  return {
    body: obj.body,
    contentType: row.logo_mime_type || obj.httpMetadata?.contentType || 'image/png',
    etag: `"logo-v${row.logo_version}"`,
  };
}

export async function servePublicHeroSlideImage(
  env: EnvBindings,
  rawSlideId: string,
): Promise<{
  body: ArrayBuffer | ReadableStream;
  contentType: string;
  etag: string;
} | null> {
  if (!SAFE_ID_REGEX.test(rawSlideId)) return null;
  const row = await loadBrandingRow(env.DB);
  if (!row?.home_layout_json || !env.DOCS_BUCKET || typeof env.DOCS_BUCKET.get !== 'function') {
    return null;
  }
  const home = parseStoredHomeLayout(row.home_layout_json);
  const slide = home.heroSlides.find((s) => s.id === rawSlideId);
  if (!slide?.imageR2Key) return null;

  const obj = await env.DOCS_BUCKET.get(slide.imageR2Key);
  if (!obj) return null;
  return {
    body: obj.body,
    contentType: slide.imageMimeType || obj.httpMetadata?.contentType || 'image/png',
    etag: `"hero-${slide.id}-v${slide.imageVersion}"`,
  };
}
