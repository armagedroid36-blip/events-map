// Слой данных сайта.
// Единый интерфейс DataApi — публичная часть и админка работают с ним,
// не зная, откуда берутся данные (демо или Supabase).
// Это позволяет подключить реальную базу и будущие модули автоматизации
// (фиды, парсинг) без переделки остального кода.
import type {
  Category,
  EventItem,
  Application,
  ApplicationDraft,
  ImportRow,
  Profile,
  OrgProfile,
  CurrentUser,
  HistoryItem,
  UserRole,
  UserStatsRow,
  StatsDailyRow,
  VisitCountryRow,
  VisitCountryDay,
  VisitSourceRow,
  VisitQualityRow,
  VisitQualitySummaryRow,
  EventClickRow,
  EventClickCount,
  GalleryPhoto,
} from './types';
import photoMapJson from '../data/photo-map.json';
import { config } from '../config';
import type { CityPath } from './address';
import { DemoApi } from './demo';
import { RESTORED_ARCHIVE_LIMIT } from './categoryPages';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

/** Код ошибки подтверждения кода (OTP) — AuthModal показывает по нему сообщение */
export type OtpErrorCode = 'otp_expired' | 'otp_invalid' | 'otp_network' | 'otp_server';

export class OtpError extends Error {
  readonly code: OtpErrorCode;

  constructor(code: OtpErrorCode) {
    super(code);
    this.name = 'OtpError';
    this.code = code;
  }
}

/** Ошибка входа: аккаунт заблокирован администратором.
 *  Отличается от «неверный пароль» — AuthModal показывает auth.blocked. */
export class AccountBlockedError extends Error {
  constructor() {
    super('Account blocked');
    this.name = 'AccountBlockedError';
  }
}

/**
 * GoTrue для verifyOtp возвращает один код `otp_expired`
 * («Token has expired or is invalid») и для неверного, и для истёкшего кода —
 * разделить их по ответу Supabase нельзя, оба → otp_expired.
 * Сетевые сбои supabase-js возвращает как error (не бросает) — по тексту.
 */
function otpErrorCode(error: { code?: string; message?: string } | null): OtpErrorCode {
  const raw = `${error?.code ?? ''} ${error?.message ?? ''}`.toLowerCase();
  if (raw.includes('expired') || raw.includes('invalid')) return 'otp_expired';
  if (raw.includes('fetch') || raw.includes('network') || raw.includes('connection')) return 'otp_network';
  return 'otp_invalid';
}

/** Признак «функции нет в базе»: PostgREST отвечает PGRST202 / Could not find
 *  the function. Облегчённый RPC мог ещё не примениться на проекте (миграции
 *  применяются вручную) — тогда SPA читает старый полный набор, чтобы сайт не
 *  остался без событий. */
function isMissingFunction(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  const raw = `${e?.code ?? ''} ${e?.message ?? ''}`.toLowerCase();
  return raw.includes('pgrst202') || raw.includes('could not find the function');
}

/** Единый интерфейс доступа к данным */
export interface DataApi {
  // --- Публичная часть ---
  listEvents(city?: CityPath | null): Promise<EventItem[]>;
  /** Полный список (включая прошедшие/скрытые) — только для админки */
  listAllEvents(): Promise<EventItem[]>;
  /** Серверная страница админской таблицы (RPC admin_events_page): 20 строк
   *  вместо 9427 (замер 1194: 2.3 КБ вместо 7.8 МБ трафика на открытие).
   *  Если миграции ещё нет — фолбэк на listAllEvents с нарезкой в браузере. */
  listEventsPage(opts: {
    limit: number;
    offset: number;
    status?: string | null;
    search?: string | null;
  }): Promise<{ items: EventItem[]; total: number }>;
  /** Одна карточка целиком (RPC admin_event_by_id) — форма правки открывается
   *  по полной строке, а не по строке страницы (в странице нет description/photos). */
  getAdminEventById(id: string): Promise<EventItem | null>;
  /** Счётчики вкладки «Статистика» (RPC admin_events_counts): одна строка вместо
   *  всех 9427 полных строк. Фолбэк — подсчёт по listAllEvents, если миграции нет.
   *  `today` — локальная дата браузера (todayIso()), чтобы «сегодня» не было UTC. */
  getEventsCounts(today: string): Promise<{ total: number; active: number; past: number }>;
  /** Событий на каждую категорию (RPC admin_category_event_counts) — вкладка
   *  «Категории» вместо полного списка событий ради одного счётчика. */
  getCategoryEventCounts(): Promise<Record<string, number>>;
  /** Публичное событие по id (активное ИЛИ прошедшее) — для прямых ссылок на
   *  страницы прошедших событий, которых нет в listEvents (только active) */
  getPublicEvent(id: string): Promise<EventItem | null>;
  /** Прошедшие события ОДНОЙ ячейки «город × категория» (RPC
   *  list_past_cell_events): блок «Прошедшие события этой категории в <городе>»
   *  на восстановленной посадочной странице (см. lib/categoryPages:
   *  isRestoredCell). Весь архив (~1600 строк с описаниями) не грузим —
   *  фильтр и лимит делает БД. */
  listPastCellEvents(cityPath: string, categoryId: string, limit?: number): Promise<EventItem[]>;
  /** Только события на модерации (для админа) */
  listModerationEvents(): Promise<EventItem[]>;
  /** Статистика по пользователям и организаторам (для админа) */
  listUsersStats(): Promise<UserStatsRow[]>;
  /** Заблокировать пользователя/организатора (только админ) */
  blockUser(id: string): Promise<void>;
  /** Разблокировать пользователя/организатора (только админ) */
  unblockUser(id: string): Promise<void>;
  getCategories(): Promise<Category[]>;
  submitApplication(draft: ApplicationDraft): Promise<void>;
  /** Публичный профиль организатора (анонимам тоже доступен) */
  getOrgProfile(orgId: string): Promise<OrgProfile | null>;
  /** Активные события организатора (публичная часть) */
  listOrgEvents(orgId: string): Promise<EventItem[]>;
  /** Подписаться на email-рассылку о новых событиях организатора */
  subscribeOrg(orgId: string, email: string): Promise<string>;
  /** Отписаться по токену из письма */
  unsubscribeOrg(token: string): Promise<void>;
  /** Браузерная push-подписка на организатора: 'subscribed' | 'already' */
  subscribePush(
    orgId: string,
    sub: { endpoint: string; p256dh: string; auth: string },
    lang: string,
    siteOrigin: string,
  ): Promise<string>;
  /** Убрать push-подписку этого браузера на организатора */
  unsubscribePush(orgId: string, endpoint: string): Promise<void>;
  /** Подписан ли endpoint этого браузера на организатора */
  isPushSubscribed(orgId: string, endpoint: string): Promise<boolean>;

  // --- Авторизация ---
  signUp(
    email: string,
    password: string,
    role: UserRole,
    contacts: { telegram?: string; whatsapp?: string; email?: string; phone?: string; instagram?: string },
  ): Promise<void>;
  /** Подтверждение регистрации кодом из письма + создание профиля */
  confirmSignup(
    email: string,
    code: string,
    role: UserRole,
    contacts: { telegram?: string; whatsapp?: string; email?: string; phone?: string; instagram?: string },
  ): Promise<CurrentUser | null>;
  signIn(email: string, password: string): Promise<CurrentUser | null>;
  signOut(): Promise<void>;
  /** Удалить свой аккаунт: профиль, историю, черновики событий и пользователя */
  deleteAccount(): Promise<void>;
  getCurrentUser(): Promise<CurrentUser | null>;
  /** Отправить письмо со ссылкой восстановления пароля (не раскрывает, есть ли email) */
  resetPassword(email: string): Promise<void>;
  /** Сменить пароль (авторизованный пользователь, recovery-сессия) */
  updatePassword(newPassword: string): Promise<void>;

  // --- Профиль и фото ---
  uploadPhoto(file: File): Promise<string>;
  /** Профиль текущего пользователя (контакты организатора) */
  getMyProfile(): Promise<Profile | null>;
  /** Сохранить контакты и публичные поля профиля организатора */
  updateProfile(profile: {
    telegram?: string;
    whatsapp?: string;
    email?: string;
    phone?: string;
    instagram?: string;
    display_name?: string | null;
    bio?: string | null;
    avatar_url?: string | null;
    contacts_public?: boolean;
  }): Promise<void>;

  // --- Галерея организатора ---
  /** Публичная галерея организатора (страница #/org/<id>) */
  listOrgGallery(orgId: string): Promise<GalleryPhoto[]>;
  /** Своя галерея (для редактирования в профиле) */
  listMyGallery(): Promise<GalleryPhoto[]>;
  /** Добавить фото в свою галерею (путь в storage; лимит 15) */
  addGalleryPhoto(path: string): Promise<void>;
  /** Удалить фото из своей галереи (запись + объект storage) */
  removeGalleryPhoto(id: string): Promise<void>;

  // --- События организатора ---
  listMyEvents(): Promise<EventItem[]>;
  /** Создать/повторить событие от имени организатора (на модерацию) */
  createOrgEvent(data: Partial<EventItem>): Promise<EventItem>;
  /** Повторить прошедшее событие с новыми датами (копия, на модерацию) */
  repeatEvent(id: string, start_date: string, end_date?: string): Promise<EventItem>;

  // --- Модерация и архив (админ) ---
  approveEvent(id: string): Promise<void>;
  /** Отклонить событие с комментарием → статус «Требует исправлений» */
  rejectEvent(id: string, reason: string): Promise<void>;
  /** Архив: админ видит все, организатор — свои */
  listArchived(): Promise<EventItem[]>;

  // --- Статистика ---
  /** Увеличить счётчик (посещения, просмотры карточек) */
  incrementCounter(name: string): Promise<void>;
  /** Текущие значения счётчиков */
  getStats(): Promise<Record<string, number>>;
  /** История счётчиков по дням (динамика для админки; только админ) */
  getStatsHistory(): Promise<StatsDailyRow[]>;
  /** Визиты по странам за период (топ; только админ) */
  getVisitsByCountry(days: number): Promise<VisitCountryRow[]>;
  /** Визиты одной страны по дням за период (график; только админ) */
  getVisitsCountrySeries(country: string, days: number): Promise<VisitCountryDay[]>;
  /** Поставить напоминание «за день» по событию (RPC set_event_reminder).
   *  remindOn — дата отправки, её считает клиент (вхождение минус день). */
  setEventReminder(eventId: string, remindOn: string): Promise<void>;
  /** Снять напоминание по событию */
  removeEventReminder(eventId: string): Promise<void>;
  /** Мои напоминания: id событий, по которым включено напоминание */
  getMyReminders(): Promise<{ event_id: string; remind_on: string }[]>;
  /** Записать клик по кнопке карточки: 'booking' — ссылка регистрации события,
   *  'contact' — переход в контакты организатора. Без PII (RPC log_event_click). */
  logEventClick(eventId: string, kind: 'booking' | 'contact'): Promise<void>;
  /** Сводка кликов по записи за период (только админ) */
  getEventClicks(days: number): Promise<EventClickRow[]>;
  /** Счётчики кликов по событиям для строк админского списка (только админ) */
  getEventClicksMap(days: number): Promise<EventClickCount[]>;
  /** Сводка источников переходов (RPC admin_visits_by_source, только админ) */
  getVisitsBySource(days: number): Promise<VisitSourceRow[]>;
  /** Качество трафика по вердиктам: реальные/VPN/боты (только админ) */
  getVisitsQuality(days: number): Promise<VisitQualitySummaryRow[]>;
  /** Детализация качества: страна, пояс, язык, провайдер (только админ) */
  getVisitsQualityRows(days: number, limit?: number): Promise<VisitQualityRow[]>;

  // --- История просмотров ---
  addHistory(eventId: string): Promise<void>;
  listHistory(): Promise<HistoryItem[]>;
  clearHistory(): Promise<void>;
  removeHistory(id: string): Promise<void>;

  // --- Уведомления организатора (бейдж «движение по заявкам») ---
  /** Сколько событий организатора изменилось с последнего просмотра «Моих событий»;
   *  для админа — сумма: события на модерации + новые пользователи/организаторы */
  getMyEventsBadge(): Promise<number>;
  /** Отметить, что организатор увидел свои события — бейдж исчезает */
  markMyEventsSeen(): Promise<void>;
  /** Отметить, что админ открыл вкладку «Модерация» — бейдж исчезает */
  markModerationSeen(): Promise<void>;
  /** Счётчики новых уведомлений админа: события на модерации и новые пользователи/организаторы */
  getAdminBadges(): Promise<{ moderation: number; users: number }>;
  /** Отметить, что админ открыл вкладку «Пользователи» — бейдж исчезает */
  markUsersSeen(): Promise<void>;
  /** Когда админ последний раз открывал вкладку «Пользователи» (для подсветки в таблице) */
  getUsersLastSeen(): Promise<string | null>;
  /** Email для уведомлений о модерации (настройка админа) */
  getNotifyEmail(): Promise<string | null>;
  /** Сохранить email для уведомлений о модерации (только админ) */
  setNotifyEmail(email: string): Promise<void>;
  /** Включена ли автопубликация проверенных событий сборщика ('on' | 'off') */
  getAutoPublish(): Promise<'on' | 'off'>;
  /** Переключить автопубликацию (только админ) */
  setAutoPublish(value: 'on' | 'off'): Promise<void>;
  /** Итоги автопроверки за N дней: {publish, review, reject} */
  getAutoModerationStats(days: number): Promise<Record<string, number>>;

  // --- Избранное ---
  /** Сохранённые события (активные; для вошедших) */
  listFavorites(): Promise<EventItem[]>;
  /** id событий, добавленных в избранное текущим пользователем */
  getFavoritesIds(): Promise<string[]>;
  /** Добавить событие в избранное */
  addFavorite(eventId: string): Promise<void>;
  /** Убрать событие из избранного */
  removeFavorite(eventId: string): Promise<void>;

  // --- Push-уведомления (браузерные, о новых событиях) ---
  /** Сохранить подписку браузера текущего пользователя (endpoint уникален) */
  pushSubscribe(endpoint: string, p256dh: string, auth: string): Promise<void>;
  /** Удалить подписку браузера (выключение уведомлений) */
  pushUnsubscribe(endpoint: string): Promise<void>;

  // --- Админка (управление) ---
  listApplications(): Promise<Application[]>;
  approveApplication(id: string): Promise<void>;
  rejectApplication(id: string, reason: string): Promise<void>;
  /** Удалить все события на модерации (только админ) */
  deleteModerationEvents(): Promise<number>;
  createEvent(data: Partial<EventItem>): Promise<EventItem>;
  updateEvent(id: string, data: Partial<EventItem>): Promise<void>;
  deleteEvent(id: string): Promise<void>;
  createCategory(data: Omit<Category, 'id'>): Promise<void>;
  updateCategory(id: string, data: Partial<Category>): Promise<void>;
  deleteCategory(id: string): Promise<void>;
  importEvents(rows: ImportRow[]): Promise<number>;
}

/** Карта локальных копий фото: ключ — исходный URL/путь в Storage,
 *  значение — путь от корня сайта (data/photos/<slug>/cover-800.webp).
 *  Файл генерирует scripts/photos-local.mjs (Фаза 2: уходим от egress Supabase). */
const PHOTO_MAP: Record<string, string> = photoMapJson as Record<string, string>;
const SITE_ORIGIN = (typeof config.siteUrl === 'string' ? config.siteUrl : '').replace(/\/+$/, '');

/** Кэширующий прокси картинок (wsrv.nl, бесплатный).
 *  Supabase Storage считается в egress на КАЖДЫЙ запрос файла, а краулеры и
 *  боты дёргают карточки тысячами — квота 5 ГБ выгорала за считанные дни.
 *  Через CDN файл забирается из Storage один раз, дальше отдаётся из кэша,
 *  попутно ужимаясь до 800 px в webp. Внешние хосты (не Supabase) не трогаем. */
const IMAGE_CDN = 'https://wsrv.nl/';
const SUPABASE_STORAGE_RE = /^https?:\/\/[^/]+\.supabase\.co\/storage\/v1\/object\/public\//i;

/** Хосты-ИСТОЧНИКИ, отдающие ОРИГИНАЛ (сотни КБ JPEG без ресайза) — гоним
 *  через тот же кэш-CDN (зеркало `scripts/seo-prerender.mjs`). URL с
 *  параметрами ресайза не трогаем: источник уже отдал оптимизированный файл,
 *  апскейл до 800 бывает тяжелее оригинала (cyprus.bz ?w=516&h=516). */
const CDN_ORIGIN_HOSTS = new Set(['media.megatix.com.au']);
const RESIZE_QUERY_RE = /[?&](w|h|width|height|fit|crop|resize|size)=/i;

/** Заглушка сайта-источника вместо фото (cyprus.bz/og-default.png, 295 КБ) —
 *  зеркало `scripts/event-photo.mjs`: живая картинка, но не фото события. */
const PLACEHOLDER_PHOTO_RE =
  /(?:^|[/_.-])(?:og-default|placeholder|no-image|noimage|default|dummy|blank|stub|logo|sprite)(?:[/_.-]|$)/i;

function originHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function viaImageCdn(url: string): string {
  if (SUPABASE_STORAGE_RE.test(url)) {
    const params = [`url=${encodeURIComponent(url)}`, 'w=800', 'output=webp', 'q=78'];
    return `${IMAGE_CDN}?${params.join('&')}`;
  }
  if (CDN_ORIGIN_HOSTS.has(originHost(url)) && !RESIZE_QUERY_RE.test(url)) {
    const params = [`url=${encodeURIComponent(url)}`, 'w=800', 'output=webp', 'q=78'];
    return `${IMAGE_CDN}?${params.join('&')}`;
  }
  return url;
}

/** Варианты ключа для ссылки на фото (зеркало scripts/lib/photo-path.mjs):
 *  полный URL Storage, «photos/tg/x.jpg» и «tg/x.jpg» — карта локальных копий
 *  может быть записана любым из них. */
const PHOTO_STORAGE_KEY_RE = /\/storage\/v1\/object\/public\/(.+)$/i;

function photoKeys(src: string): string[] {
  const s = String(src ?? '').trim();
  if (!s) return [];
  const keys = new Set<string>([s]);
  const m = PHOTO_STORAGE_KEY_RE.exec(s);
  if (m) {
    const rel = m[1].replace(/^\/+/, '');
    keys.add(rel);
    keys.add(rel.replace(/^photos\//i, ''));
  } else if (!/^(https?:|blob:|data:)/i.test(s)) {
    const rel = s.replace(/^\/+/, '');
    keys.add(rel);
    keys.add(`photos/${rel}`);
    keys.add(rel.replace(/^photos\//i, ''));
  }
  return [...keys];
}

function localPhotoFor(src: string): string {
  for (const k of photoKeys(src)) {
    const hit = PHOTO_MAP[k];
    if (hit) return hit;
  }
  return '';
}

/** Публичный URL фото.
 *  Свои фото (bucket `photos`) отдаём статикой рядом с сайтом, если для них
 *  есть локальная копия; всё, что лежит в Supabase Storage, — через кэш-CDN;
 *  внешние URL (другие хосты) не трогаем — только возвращаем как есть. */
export function photoUrl(path: string): string {
  const src = String(path ?? '').trim();
  if (!src) return '';
  // blob:/data: — локальные превью формы, отдаём без изменений
  if (/^(blob:|data:)/i.test(src)) return src;
  const local = localPhotoFor(src);
  if (local) return SITE_ORIGIN ? `${SITE_ORIGIN}/${local}` : `/${local}`;
  const absolute = /^https?:/i.test(src)
    ? src
    : `${config.supabaseUrl}/storage/v1/object/public/photos/${src}`;
  if (PLACEHOLDER_PHOTO_RE.test(absolute)) return '';
  return viaImageCdn(absolute);
}

/**
 * Признак «база закрыта по квоте» (HTTP 402, exceed_egress_quota) — это не
 * ошибка кода, а внешнее ограничение: показываем пустое состояние
 * «Данные временно недоступны», а не белый экран с исключением.
 */
export function isQuotaError(err: unknown): boolean {
  const e = err as { message?: string; details?: string; code?: string | number } | null;
  const text = `${e?.message ?? ''} ${e?.details ?? ''} ${e?.code ?? ''} ${String(err ?? '')}`.toLowerCase();
  return (
    text.includes('402') ||
    text.includes('exceed_egress_quota') ||
    text.includes('egress') ||
    text.includes('restricted') ||
    text.includes('quota')
  );
}

/** Флаг «живая база недоступна и снапшота нет» — читает Home для пустого
 *  состояния. Ставится один раз за загрузку страницы. */
let liveDataUnavailable = false;
export function isLiveDataUnavailable(): boolean {
  return liveDataUnavailable;
}

/**
 * Реализация на Supabase.
 * Публичная часть читает напрямую из таблиц (защита RLS),
 * админские операции идут через SQL-функции (модерация, правка).
 */
class SupabaseApi implements DataApi {
  private db: SupabaseClient;
  // Кэш публичного списка событий (в памяти, 30 с): list_active_events —
  // тяжёлый RPC (сотни КБ), а при навигации по сайту (карта → список →
  // обратно) список перезапрашивается многократно. 30 секунд свежести
  // достаточно: публикации редки, страница всё равно обновляется вручную.
  private static EVENTS_TTL_MS = 30_000;
  /** Размер страницы при чтении активного набора: PostgREST отдаёт максимум
   *  1000 строк на запрос, а активных событий уже больше — одиночный вызов RPC
   *  молча терял события с поздними датами (декабрь+): их не было ни в списке,
   *  ни на карте. Пагинация идёт query-параметрами limit/offset (.range()). */
  private static EVENTS_PAGE_SIZE = 1000;
  /** Снапшот старше этого возраста считается старым — но всё равно
   *  отдаётся: сайт не должен опустеть из-за блокировки базы (402
   *  exceed_egress_quota). CI пересобирает data/events.json дважды в сутки;
   *  14 суток — порог предупреждения в консоли, а не отказ от данных. */
  private static SNAPSHOT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
  /** Кэш наборов событий по городу ('' — общий список). Страница события
   *  берёт снимок своего города (~50 КБ gzip вместо 187 КБ общего). */
  private eventsCache = new Map<string, { at: number; data: EventItem[] }>();
  /** Кэш категорий (страница события/хабы): 30 с свежести + дедупликация
   *  одновременных запросов. Категории нужны карточке события в ПЕРВОМ рендере,
   *  а сам запрос стартует из main.tsx (см. warmEventPageData) — иначе он
   *  начинался только после снимка событий и отодвигал карточку/LCP на 2+ с. */
  private categoriesCache: { at: number; data: Category[] } | null = null;
  private categoriesPromise: Promise<Category[]> | null = null;
  /** Категории из статического снимка (/data/events.json, beta 1.18) — тот же
   *  файл, что и карточки: отдельный запрос к Supabase не нужен. */
  private categoriesFromSnapshot: Category[] | null = null;
  /** Текущая загрузка снимка: getCategories ждёт её, чтобы не уходить в
   *  живой REST, если снимок уже в пути (страница события грузит его сразу).
   *  Ключ — путь города ('' — общий снимок). */
  private snapshotPromises = new Map<string, Promise<EventItem[] | null>>();
  /** Незавершённые запросы события по id: префетч из main.tsx и selectEvent
   *  в Home ждут ОДИН сетевой запрос, а не два подряд. */
  private eventPromises = new Map<string, Promise<EventItem | null>>();

  constructor() {
    this.db = createClient(config.supabaseUrl, config.supabaseAnonKey);
  }

  // --- Публичная часть ---

  async listEvents(city?: CityPath | null): Promise<EventItem[]> {
    const cacheKey = city ?? '';
    const now = Date.now();
    const hit = this.eventsCache.get(cacheKey);
    if (hit && now - hit.at < SupabaseApi.EVENTS_TTL_MS) {
      return hit.data;
    }
    // Основной путь — статический снапшот рядом с сайтом (data/events.json или
    // data/events-<город>.json): его собирает CI перед сборкой статики, отдаёт
    // GitHub Pages, и он не тратит egress Supabase (краулерский трафик съедал
    // бесплатные 5 ГБ). Странице события хватает своего города.
    const snapshot = await this.loadSnapshot(city);
    if (snapshot) {
      this.eventsCache.set(cacheKey, { at: Date.now(), data: snapshot });
      return snapshot;
    }
    // Публичный список — через security definer RPC: события заблокированных
    // организаторов скрыты, работает и для анонимов. Облегчённый RPC
    // list_active_event_cards отдаёт только поля, нужные карте, ленте,
    // фильтрам, календарю и внутренним ссылкам (замер 03.10 на 1127 активных:
    // 645 КБ raw / 119 КБ gzip против 2981 КБ / 716 КБ у полного набора).
    // Описания, контакты, сайт, фото и статус дозагружаются точечно при
    // открытии события (get_public_event, см. Home.selectEvent).
    let events: EventItem[];
    try {
      events = await this.fetchActiveEvents('list_active_event_cards');
    } catch (err) {
      // Квота egress (402): данных не будет ни из базы, ни из снапшота —
      // отдаём пустой набор и флаг для пустого состояния, а не исключение.
      if (isQuotaError(err)) return this.quotaFallback(cacheKey);
      // Функции ещё нет в базе (миграция не применена) — читаем полный набор
      if (!isMissingFunction(err)) throw err;
      try {
        events = await this.fetchActiveEvents('list_active_events');
      } catch (err2) {
        if (isQuotaError(err2)) return this.quotaFallback(cacheKey);
        throw err2;
      }
    }
    this.eventsCache.set(cacheKey, { at: Date.now(), data: events });
    return events;
  }

  /** База закрыта по квоте и снапшота нет: пустой список + флаг.
   *  Кэшируем на 60 с, чтобы карта/лента не долбили 402-эндпоинт. */
  private quotaFallback(cacheKey: string): EventItem[] {
    liveDataUnavailable = true;
    this.eventsCache.set(cacheKey, { at: Date.now() - SupabaseApi.EVENTS_TTL_MS + 60_000, data: [] });
    return [];
  }

  /** Обёртка над fetchSnapshot: одна загрузка на всех, кто её ждёт
   *  (listEvents и getCategories на странице события стартуют одновременно). */
  private loadSnapshot(city?: CityPath | null): Promise<EventItem[] | null> {
    const key = city ?? '';
    const pendingNow = this.snapshotPromises.get(key);
    if (pendingNow) return pendingNow;
    const pending = this.fetchSnapshot(city);
    this.snapshotPromises.set(key, pending);
    const clear = () => {
      if (this.snapshotPromises.get(key) === pending) this.snapshotPromises.delete(key);
    };
    pending.then(clear, clear);
    return pending;
  }

  /** Статический снапшот списка, опубликованный вместе с сайтом.
   *  Путь относительный (BASE_URL) — работает и на mypins.site, и в preview.
   *  cache: 'no-cache' — ревалидация по ETag: неизменённый файл даёт 304 без
   *  повторной загрузки тела. Любая проблема (нет файла, битый JSON, старше
   *  36 часов) — null, и вызывающий идёт в живой RPC, как раньше.
   *  Для города сначала пробуем data/events-<city>.json (~50 КБ gzip), при
   *  любой проблеме — общий data/events.json (поведение как до beta 1.19). */
  private async fetchSnapshot(city?: CityPath | null): Promise<EventItem[] | null> {
    if (city) {
      const cityEvents = await this.fetchSnapshotFile(`data/events-${city}.json`);
      if (cityEvents) return cityEvents;
    }
    return this.fetchSnapshotFile('data/events.json');
  }

  /** Чтение и разбор одного файла снимка (общий или городской) */
  private async fetchSnapshotFile(relative: string): Promise<EventItem[] | null> {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}${relative}`, { cache: 'no-cache' });
      if (!res.ok) return null;
      const body = (await res.json()) as {
        generated_at?: string;
        cards?: Partial<EventItem>[];
        categories?: Category[];
      };
      const at = Date.parse(body?.generated_at ?? '');
      // Возраст снапшота больше НЕ отказ: при заблокированной по квоте базе
      // единственная альтернатива пустому сайту — этот файл с реальными
      // карточками. Старый снимок отдаём, но предупреждаем в консоли.
      if (!Number.isFinite(at)) return null;
      if (Date.now() - at > SupabaseApi.SNAPSHOT_MAX_AGE_MS) {
        console.warn(
          `[api] снапшот ${relative} старше 14 суток (${body?.generated_at}) — отдаю как есть, чтобы сайт не опустел`,
        );
      }
      // Категории приходят тем же файлом (beta 1.18): раньше это был отдельный
      // запрос к Supabase, и первый рендер карточки события ждал его ~1 с.
      const cats = Array.isArray(body?.categories)
        ? body.categories.filter((c) => c && typeof c.id === 'string')
        : [];
      if (cats.length > 0) this.categoriesFromSnapshot = cats;
      const cards = Array.isArray(body?.cards) ? body.cards : [];
      const out = cards
        .filter((c) => c && typeof c.id === 'string')
        .map((c) => ({ status: 'active', description: '', ...c }) as EventItem);
      return out.length ? out : null;
    } catch {
      return null;
    }
  }

  /** Постраничное чтение активного набора: PostgREST отдаёт максимум 1000
   *  строк на запрос, а активных событий больше — одиночный вызов RPC молча
   *  терял события с поздними датами (декабрь+): их не было ни в списке, ни на
   *  карте. Пагинация — query-параметрами limit/offset (.range()).
   *  Порядок (start_date, id) задан в самой функции и повторён здесь: по одной
   *  дате порядок строк в БД произволен, и без tie-breaker строки «прыгают»
   *  между страницами (дубли/пропуски). Пересечения гасим по id. */
  private async fetchActiveEvents(
    rpc: 'list_active_event_cards' | 'list_active_events',
  ): Promise<EventItem[]> {
    const all: EventItem[] = [];
    const seen = new Set<string>();
    // list_active_event_cards принимает p_limit/p_offset (миграция 20261006):
    // PostgREST игнорирует заголовок Range для этой функции — любой диапазон
    // отдаёт одну и ту же первую тысячу строк, поэтому .range() здесь бесполезен
    // и молча урезал выдачу. У полного list_active_events параметров нет —
    // для него остаётся .range().
    const paged = rpc === 'list_active_event_cards';
    for (let from = 0; ; from += SupabaseApi.EVENTS_PAGE_SIZE) {
      const builder = paged
        ? this.db.rpc(rpc, { p_limit: SupabaseApi.EVENTS_PAGE_SIZE, p_offset: from })
        : this.db.rpc(rpc).range(from, from + SupabaseApi.EVENTS_PAGE_SIZE - 1);
      const { data, error } = await builder
        .order('start_date', { ascending: true })
        .order('id', { ascending: true });
      if (error) throw error;
      const rows = (data ?? []) as Partial<EventItem>[];
      let fresh = 0;
      for (const row of rows) {
        if (typeof row.id !== 'string' || seen.has(row.id)) continue;
        seen.add(row.id);
        fresh += 1;
        // Облегчённый набор не несёт статуса и описания: статус всегда
        // 'active' по определению функции; описание — пустое, пока не
        // дозагружен полный объект события. Фолбэк на полный RPC значения
        // из строки не перекрывает (они уже есть и идут последними).
        all.push({ status: 'active', description: '', ...row } as EventItem);
      }
      // Страница не принесла новых строк = пагинация не сработала: выходим,
      // иначе цикл крутится бесконечно на одной и той же тысяче.
      if (rows.length < SupabaseApi.EVENTS_PAGE_SIZE || fresh === 0) break;
    }
    return all;
  }

  /** Публичное событие по id — активное ИЛИ прошедшее (RPC get_public_event,
   *  security definer). Нужен для прямых ссылок /event/<id>/<slug>/ на
   *  страницы прошедших событий: в listEvents (только active) их нет, и без
   *  этого вызова SPA показывала «событие не найдено» вместо карточки. */
  async getPublicEvent(id: string): Promise<EventItem | null> {
    const pending = this.eventPromises.get(id);
    if (pending) return pending;
    const promise = (async () => {
      const { data, error } = await this.db.rpc('get_public_event', { p_id: id });
      if (error) {
        // Квота egress: без полного объекта карточка соберётся из снапшота
        // (если событие там есть), страница не падает белым экраном.
        if (isQuotaError(error)) return null;
        throw error;
      }
      const rows = (data ?? []) as EventItem[];
      return rows.length > 0 ? rows[0] : null;
    })();
    this.eventPromises.set(id, promise);
    // Держим результат минуту: префетч из main.tsx и selectEvent в Home могут
    // разойтись во времени — второй вызов должен взять тот же ответ, а не
    // сходить в базу ещё раз.
    promise
      .then(() => {
        window.setTimeout(() => this.eventPromises.delete(id), 60_000);
      })
      .catch(() => this.eventPromises.delete(id));
    return promise;
  }

  /** Прошедшие события ячейки «город × категория» (RPC list_past_cell_events,
   *  security definer; порядок — свежие сверху, лимит ограничен базой).
   *  Нужен восстановленным посадочным страницам (RESTORED_CELLS): активных
   *  событий у них меньше порога, а блок прошедших показывает, что в этой
   *  категории вообще происходит. */
  async listPastCellEvents(
    cityPath: string,
    categoryId: string,
    limit = RESTORED_ARCHIVE_LIMIT,
  ): Promise<EventItem[]> {
    const { data, error } = await this.db.rpc('list_past_cell_events', {
      p_city_path: cityPath,
      p_category: categoryId,
      p_limit: limit,
    });
    if (error) throw error;
    return (data ?? []) as EventItem[];
  }

  async listAllEvents(): Promise<EventItem[]> {
    const { data, error } = await this.db.rpc('list_all_events');
    if (error) throw error;
    return (data ?? []) as EventItem[];
  }

  /** Серверная пагинация админской таблицы. Пока миграция admin_events_page
   *  не применена (RPC отсутствует) — старый путь с нарезкой в браузере,
   *  поэтому вкладка работает и до, и после миграции. */
  async listEventsPage(opts: {
    limit: number;
    offset: number;
    status?: string | null;
    search?: string | null;
  }): Promise<{ items: EventItem[]; total: number }> {
    const limit = Math.max(1, Math.min(opts.limit, 200));
    const offset = Math.max(0, opts.offset);
    const search = (opts.search ?? '').trim() || null;
    const status = opts.status ?? null;
    const { data, error } = await this.db.rpc('admin_events_page', {
      p_limit: limit,
      p_offset: offset,
      p_status: status,
      p_search: search,
    });
    if (!error) {
      const rows = (data ?? []) as Array<EventItem & { total_count?: number }>;
      const total = rows.length ? Number(rows[0].total_count ?? rows.length) : 0;
      return { items: rows.map(({ total_count: _t, ...rest }) => rest as EventItem), total };
    }
    const missing =
      error.code === 'PGRST202' ||
      error.code === '42883' ||
      /could not find the function|does not exist/i.test(error.message ?? '');
    if (!missing) throw error;
    // Фолбэк: миграции нет — читаем как раньше и режем в браузере.
    let all = await this.listAllEvents();
    if (status) all = all.filter((e) => e.status === status);
    if (search) {
      const q = search.toLowerCase();
      all = all.filter((e) => `${e.title ?? ''} ${e.city ?? ''}`.toLowerCase().includes(q));
    }
    return { items: all.slice(offset, offset + limit), total: all.length };
  }

  /** Полная карточка по id для формы правки (страница таблицы несёт только
   *  24 колонки, без description/photos/address — правка по ней стёрла бы их). */
  async getAdminEventById(id: string): Promise<EventItem | null> {
    const { data, error } = await this.db.rpc('admin_event_by_id', { p_id: id });
    if (!error) {
      const rows = (data ?? []) as EventItem[];
      return rows[0] ?? null;
    }
    const missing =
      error.code === 'PGRST202' ||
      error.code === '42883' ||
      /could not find the function|does not exist/i.test(error.message ?? '');
    if (!missing) throw error;
    const all = await this.listAllEvents();
    return all.find((e) => e.id === id) ?? null;
  }

  /** Счётчики «Статистики»: 1 строка вместо 9427 полных (замер 1194). До
   *  применения миграции admin_events_counts — фолбэк на полный список. */
  async getEventsCounts(today: string): Promise<{ total: number; active: number; past: number }> {
    const { data, error } = await this.db.rpc('admin_events_counts', { p_today: today });
    if (!error) {
      const rows = (data ?? []) as Array<{ total: number | string; active: number | string; past: number | string }>;
      const r = rows[0];
      return r
        ? { total: Number(r.total ?? 0), active: Number(r.active ?? 0), past: Number(r.past ?? 0) }
        : { total: 0, active: 0, past: 0 };
    }
    const missing =
      error.code === 'PGRST202' ||
      error.code === '42883' ||
      /could not find the function|does not exist/i.test(error.message ?? '');
    if (!missing) throw error;
    const all = await this.listAllEvents();
    return {
      total: all.length,
      active: all.filter((e) => (e.end_date ?? e.start_date ?? '') >= today).length,
      past: all.filter((e) => (e.end_date ?? e.start_date ?? '') < today).length,
    };
  }

  /** Счётчик событий по категориям (вкладка «Категории»). Фолбэк — по полному списку. */
  async getCategoryEventCounts(): Promise<Record<string, number>> {
    const { data, error } = await this.db.rpc('admin_category_event_counts');
    if (!error) {
      const out: Record<string, number> = {};
      for (const r of (data ?? []) as Array<{ category_id: string | null; total: number | string }>) {
        if (r.category_id) out[r.category_id] = Number(r.total ?? 0);
      }
      return out;
    }
    const missing =
      error.code === 'PGRST202' ||
      error.code === '42883' ||
      /could not find the function|does not exist/i.test(error.message ?? '');
    if (!missing) throw error;
    const out: Record<string, number> = {};
    for (const e of await this.listAllEvents()) {
      if (e.category_id) out[e.category_id] = (out[e.category_id] ?? 0) + 1;
    }
    return out;
  }

  async listModerationEvents(): Promise<EventItem[]> {
    // Только события со статусом moderation (RPC security definer + is_admin)
    const { data, error } = await this.db.rpc('list_moderation_events');
    if (error) throw error;
    return (data ?? []) as EventItem[];
  }

  async listUsersStats(): Promise<UserStatsRow[]> {
    // Все пользователи/организаторы со счётчиками событий (RPC security definer)
    const { data, error } = await this.db.rpc('admin_users_stats');
    if (error) throw error;
    return (data ?? []) as UserStatsRow[];
  }

  async blockUser(id: string): Promise<void> {
    const { error } = await this.db.rpc('admin_block_user', { target: id });
    if (error) throw error;
  }

  async unblockUser(id: string): Promise<void> {
    const { error } = await this.db.rpc('admin_unblock_user', { target: id });
    if (error) throw error;
  }

  async getCategories(): Promise<Category[]> {
    const now = Date.now();
    if (this.categoriesCache && now - this.categoriesCache.at < SupabaseApi.EVENTS_TTL_MS) {
      return this.categoriesCache.data;
    }
    if (this.categoriesPromise) return this.categoriesPromise;
    const promise = (async () => {
      // Снимок уже в пути (страница события грузит его первым делом) — ждём
      // его: категории лежат в том же файле и не стоят отдельного запроса к
      // Supabase (~0,9 с на мобильной сети, из-за него уезжал LCP).
      if (!this.categoriesFromSnapshot && this.snapshotPromises.size > 0) {
        await Promise.all([...this.snapshotPromises.values()]).catch(() => null);
      }
      if (this.categoriesFromSnapshot) {
        this.categoriesCache = { at: Date.now(), data: this.categoriesFromSnapshot };
        return this.categoriesFromSnapshot;
      }
      const { data, error } = await this.db.from('categories').select('*').order('id');
      if (error) {
        // Квота egress: категорий нет — карточки рисуются без подписей,
        // страница не падает. Категории обычно приходят снапшотом.
        if (isQuotaError(error)) {
          liveDataUnavailable = true;
          return [];
        }
        throw error;
      }
      const cats = (data ?? []) as Category[];
      this.categoriesCache = { at: Date.now(), data: cats };
      return cats;
    })();
    this.categoriesPromise = promise;
    try {
      return await promise;
    } finally {
      this.categoriesPromise = null;
    }
  }

  async submitApplication(draft: ApplicationDraft): Promise<void> {
    // Таблица applications не содержит country/languages/donation — лишние поля
    // роняют INSERT (42703), и пользователь видит «Не удалось отправить заявку».
    const clean: Record<string, unknown> = { ...(draft as Record<string, unknown>) };
    delete clean.country;
    delete clean.languages;
    delete clean.donation;
    const { error } = await this.db.from('applications').insert(clean as never);
    if (error) throw error;
  }

  // --- Авторизация ---

  private async profileOf(userId: string): Promise<Profile | null> {
    const { data, error } = await this.db
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error) return null;
    return data as Profile | null;
  }

  async signUp(
    email: string,
    password: string,
    _role: UserRole,
    _contacts: { telegram?: string; whatsapp?: string; email?: string; phone?: string; instagram?: string },
  ): Promise<void> {
    const { data, error } = await this.db.auth.signUp({ email, password });
    if (error) throw new Error(error.message);
    if (!data.user) throw new Error('Не удалось создать аккаунт');
    // Профиль создаётся ПОСЛЕ подтверждения почты кодом (см. confirmSignup)
  }

  async signIn(email: string, password: string): Promise<CurrentUser | null> {
    const { data, error } = await this.db.auth.signInWithPassword({ email, password });
    if (error) return null;
    const user = data.user;
    if (!user) return null;
    const profile = await this.profileOf(user.id);
    // Заблокированный не входит: гасим созданную сессию и сообщаем AuthModal,
    // что это блокировка, а не неверный пароль
    if (profile?.blocked_at) {
      await this.db.auth.signOut().catch(() => {});
      throw new AccountBlockedError();
    }
    return {
      id: user.id,
      email: user.email ?? email,
      role: profile?.role ?? 'user',
    };
  }

  async confirmSignup(
    email: string,
    code: string,
    role: UserRole,
    contacts: { telegram?: string; whatsapp?: string; email?: string; phone?: string; instagram?: string },
  ): Promise<CurrentUser | null> {
    // Любые ошибки OTP пробрасываем как OtpError с кодом — AuthModal показывает
    // отдельное сообщение и не сбрасывает шаг подтверждения
    let data: { user: { id: string } | null };
    try {
      const res = await this.db.auth.verifyOtp({
        email,
        token: code.trim(),
        type: 'signup',
      });
      data = res.data;
      if (res.error || !data.user) {
        throw new OtpError(otpErrorCode(res.error));
      }
    } catch (ex) {
      if (ex instanceof OtpError) throw ex;
      // Сетевой сбой (GoTrue недоступен, нет интернета)
      throw new OtpError('otp_network');
    }
    const { error: pErr } = await this.db.rpc('create_profile', {
      uid: data.user.id,
      p_role: role,
      tg: contacts.telegram ?? '',
      wa: contacts.whatsapp ?? '',
      em: contacts.email ?? '',
      ph: contacts.phone ?? '',
      ig: contacts.instagram ?? '',
      // Версия политики конфиденциальности, принятой при регистрации
      // (фиксируется в profiles.consent_version, закон Вьетнама 91/2025)
      c_version: config.privacyPolicyVersion,
    });
    if (pErr) throw new OtpError('otp_server');
    return { id: data.user.id, email, role };
  }

  async signOut(): Promise<void> {
    await this.db.auth.signOut();
  }

  async deleteAccount(): Promise<void> {
    // Удаление выполняет SQL-функция (security definer): профиль, история,
    // черновики событий и сам пользователь auth.users
    const { error } = await this.db.rpc('delete_my_account');
    if (error) throw error;
    // Сессия уже недействительна — чистим её локально
    await this.db.auth.signOut().catch(() => {});
  }

  async getCurrentUser(): Promise<CurrentUser | null> {
    const { data } = await this.db.auth.getSession();
    const user = data.session?.user;
    if (!user) return null;
    const profile = await this.profileOf(user.id);
    // Заблокированного разлогиниваем при следующей проверке сессии:
    // живая сессия перестаёт работать
    if (profile?.blocked_at) {
      await this.db.auth.signOut().catch(() => {});
      return null;
    }
    return {
      id: user.id,
      email: user.email ?? '',
      role: profile?.role ?? 'user',
    };
  }

  async resetPassword(email: string): Promise<void> {
    const { error } = await this.db.auth.resetPasswordForEmail(email, {
      redirectTo: config.siteUrl,
    });
    if (error) throw new Error(error.message);
  }

  async updatePassword(newPassword: string): Promise<void> {
    const { error } = await this.db.auth.updateUser({ password: newPassword });
    if (error) throw new Error(error.message);
  }

  // --- Профиль и фото ---

  async uploadPhoto(file: File): Promise<string> {
    const path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${file.name.split('.').pop()}`;
    const { error } = await this.db.storage.from('photos').upload(path, file, {
      cacheControl: '3600',
      upsert: false,
    });
    if (error) throw new Error(error.message);
    return path;
  }

  async getOrgProfile(orgId: string): Promise<OrgProfile | null> {
    // Публичный RPC: контакты отдаются только при contacts_public = true,
    // заблокированный/не-org возвращает пустую выборку
    const { data, error } = await this.db
      .rpc('get_org_profile', { p_org_id: orgId })
      .maybeSingle();
    if (error) throw error;
    return (data as OrgProfile | null) ?? null;
  }

  async listOrgEvents(orgId: string): Promise<EventItem[]> {
    // Активные события организатора. RLS «read active events public»
    // пропускает только активные события незаблокированных организаторов —
    // события заблокированных не утекут и через этот запрос.
    const { data, error } = await this.db
      .from('events')
      .select('*')
      .eq('owner_id', orgId)
      .eq('status', 'active')
      .order('start_date', { ascending: true });
    if (error) throw error;
    return (data ?? []) as EventItem[];
  }

  async subscribeOrg(orgId: string, email: string): Promise<string> {
    const { data, error } = await this.db.rpc('subscribe_org', {
      p_org_id: orgId,
      p_email: email,
    });
    if (error) throw error;
    return (data as string) ?? 'subscribed';
  }

  async unsubscribeOrg(token: string): Promise<void> {
    const { error } = await this.db.rpc('unsubscribe_org', { p_token: token });
    if (error) throw error;
  }

  async subscribePush(
    orgId: string,
    sub: { endpoint: string; p256dh: string; auth: string },
    lang: string,
    siteOrigin: string,
  ): Promise<string> {
    const { data, error } = await this.db.rpc('subscribe_push', {
      p_org_id: orgId,
      p_sub: sub,
      p_lang: lang,
      p_site_origin: siteOrigin,
    });
    if (error) throw error;
    return (data as string) ?? 'subscribed';
  }

  async unsubscribePush(orgId: string, endpoint: string): Promise<void> {
    const { error } = await this.db.rpc('unsubscribe_push', {
      p_org_id: orgId,
      p_endpoint: endpoint,
    });
    if (error) throw error;
  }

  async isPushSubscribed(orgId: string, endpoint: string): Promise<boolean> {
    const { data, error } = await this.db.rpc('is_push_subscribed', {
      p_org_id: orgId,
      p_endpoint: endpoint,
    });
    if (error) throw error;
    return Boolean(data);
  }

  async getMyProfile(): Promise<Profile | null> {
    const me = await this.getCurrentUser();
    if (!me) return null;
    return this.profileOf(me.id);
  }

  async updateProfile(profile: {
    telegram?: string;
    whatsapp?: string;
    email?: string;
    phone?: string;
    instagram?: string;
    display_name?: string | null;
    bio?: string | null;
    avatar_url?: string | null;
    contacts_public?: boolean;
  }): Promise<void> {
    // Прямой UPDATE своей строки: политика «profiles own» (ALL, auth.uid() = id)
    const me = await this.getCurrentUser();
    if (!me) throw new Error('Войдите, чтобы изменить профиль');
    const patch: Record<string, unknown> = {
      contact_telegram: profile.telegram || null,
      contact_whatsapp: profile.whatsapp || null,
      contact_email: profile.email || null,
      contact_phone: profile.phone || null,
      instagram: profile.instagram || null,
    };
    // Публичные поля профиля организатора (undefined = не трогать,
    // null = очистить)
    if (profile.display_name !== undefined) patch.display_name = profile.display_name;
    if (profile.bio !== undefined) patch.bio = profile.bio;
    if (profile.avatar_url !== undefined) patch.avatar_url = profile.avatar_url;
    if (profile.contacts_public !== undefined) patch.contacts_public = profile.contacts_public;
    const { error } = await this.db
      .from('profiles')
      .update(patch)
      .eq('id', me.id);
    if (error) throw error;
  }

  // --- Галерея организатора ---

  async listOrgGallery(orgId: string): Promise<GalleryPhoto[]> {
    // Публичное чтение (RPC security definer: скрывает заблокированных)
    const { data, error } = await this.db.rpc('get_org_gallery', { p_org_id: orgId });
    if (error) throw error;
    return (data ?? []) as GalleryPhoto[];
  }

  async listMyGallery(): Promise<GalleryPhoto[]> {
    // Своя галерея — прямой SELECT (политика select: not is_banned(org_id))
    const me = await this.getCurrentUser();
    if (!me) return [];
    const { data, error } = await this.db
      .from('org_gallery')
      .select('id, photo_path, created_at')
      .eq('org_id', me.id)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data ?? []) as GalleryPhoto[];
  }

  async addGalleryPhoto(path: string): Promise<void> {
    // RPC проверяет роль org и лимит 15; 'Gallery limit' пробрасываем как есть
    const { error } = await this.db.rpc('add_gallery_photo', { p_path: path });
    if (error) throw error;
  }

  async removeGalleryPhoto(id: string): Promise<void> {
    // Удаление через Edge Function gallery_delete (verify JWT + service role):
    // storage API запрещает прямое DELETE из storage.objects (42501), поэтому
    // объект удаляет Edge Function через Storage API.
    const { data } = await this.db.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error('Войдите, чтобы удалить фото');
    const res = await fetch(`${config.supabaseUrl}/functions/v1/gallery_delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ p_id: id }),
    });
    if (!res.ok) throw new Error(await res.text().catch(() => 'delete failed'));
  }

  // --- События организатора ---

  async listMyEvents(): Promise<EventItem[]> {
    const me = await this.getCurrentUser();
    if (!me) return [];
    const { data, error } = await this.db
      .from('events')
      .select('*')
      .eq('owner_id', me.id)
      .order('start_date', { ascending: false });
    if (error) throw error;
    return (data ?? []) as EventItem[];
  }

  async createOrgEvent(data: Partial<EventItem>): Promise<EventItem> {
    const me = await this.getCurrentUser();
    if (!me) throw new Error('Войдите как организатор');
    const { data: ev, error } = await this.db
      .from('events')
      .insert({
        title: data.title ?? '',
        title_ru: data.title_ru,
        title_en: data.title_en,
        description: data.description ?? '',
        description_ru: data.description_ru,
        description_en: data.description_en,
        source_lang: data.source_lang ?? 'ru',
        language: data.language ?? null,
        start_date: data.start_date ?? '',
        end_date: data.end_date,
        start_time: data.start_time,
        end_time: data.end_time,
        city: data.city ?? '',
        address: data.address,
        lat: data.lat ?? 0,
        lng: data.lng ?? 0,
        category_id: data.category_id ?? '',
        website: data.website,
        contact: data.contact,
        contact_telegram: data.contact_telegram,
        contact_whatsapp: data.contact_whatsapp,
        contact_email: data.contact_email,
        contact_phone: data.contact_phone,
        price: data.price ?? null,
        donation: data.donation ?? false,
        currency: data.currency ?? null,
        photos: data.photos ?? [],
        recurrence: data.recurrence ?? null,
        owner_id: me.id,
        status: 'moderation',
        source_type: 'organizer',
      })
      .select()
      .single();
    if (error) throw error;
    return ev as EventItem;
  }

  async repeatEvent(id: string, start_date: string, end_date?: string): Promise<EventItem> {
    const me = await this.getCurrentUser();
    if (!me) throw new Error('Войдите как организатор');
    const { data: src, error: gErr } = await this.db
      .from('events')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (gErr || !src) throw new Error('Событие не найдено');
    const { data, error } = await this.db
      .from('events')
      .insert({
        title: src.title,
        title_ru: src.title_ru,
        title_en: src.title_en,
        description: src.description,
        description_ru: src.description_ru,
        description_en: src.description_en,
        source_lang: src.source_lang,
        start_date,
        end_date,
        start_time: src.start_time,
        end_time: src.end_time,
        city: src.city,
        address: src.address,
        lat: src.lat,
        lng: src.lng,
        category_id: src.category_id,
        website: src.website,
        contact: src.contact,
        contact_telegram: src.contact_telegram,
        contact_whatsapp: src.contact_whatsapp,
        contact_email: src.contact_email,
        contact_phone: src.contact_phone,
        contact_instagram: src.contact_instagram,
        price: src.price,
        currency: src.currency,
        country: src.country,
        language: src.language,
        donation: src.donation ?? false,
        photos: src.photos ?? [],
        recurrence: src.recurrence ?? null,
        owner_id: me.id,
        status: 'moderation',
        source_type: 'organizer',
      })
      .select()
      .single();
    if (error) throw error;
    return data as EventItem;
  }

  // --- Модерация и архив ---

  async approveEvent(id: string): Promise<void> {
    // Только через RPC (security definer + проверка is_admin), как rejectEvent
    const { error } = await this.db.rpc('approve_event', { ev_id: id });
    if (error) throw error;
  }

  async rejectEvent(id: string, reason: string): Promise<void> {
    const { error } = await this.db.rpc('reject_event', { ev_id: id, reason });
    if (error) throw error;
  }

  async incrementCounter(name: string): Promise<void> {
    try {
      await this.db.rpc('increment_counter', { counter_name: name });
    } catch {
      /* счётчик не критичен */
    }
  }

  async getStats(): Promise<Record<string, number>> {
    const { data, error } = await this.db.from('stats').select('name, value');
    if (error || !data) return {};
    const out: Record<string, number> = {};
    for (const row of data) out[row.name] = Number(row.value) || 0;
    return out;
  }

  async getStatsHistory(): Promise<StatsDailyRow[]> {
    // Все строки stats_daily (RPC security definer + is_admin)
    const { data, error } = await this.db.rpc('admin_stats_history');
    if (error) throw error;
    return (data ?? []) as StatsDailyRow[];
  }

  async getVisitsByCountry(days: number): Promise<VisitCountryRow[]> {
    // Топ стран за период (RPC security definer + is_admin)
    const { data, error } = await this.db.rpc('admin_visits_by_country', { p_days: days });
    if (error) throw error;
    return (data ?? []) as VisitCountryRow[];
  }

  /** Напоминание «за день»: upsert по (user_id, event_id) на стороне базы */
  async setEventReminder(eventId: string, remindOn: string): Promise<void> {
    const { error } = await this.db.rpc('set_event_reminder', {
      p_event_id: eventId,
      p_remind_on: remindOn,
    });
    if (error) throw error;
  }

  async removeEventReminder(eventId: string): Promise<void> {
    const { error } = await this.db.rpc('remove_event_reminder', { p_event_id: eventId });
    if (error) throw error;
  }

  async getMyReminders(): Promise<{ event_id: string; remind_on: string }[]> {
    const { data, error } = await this.db.rpc('my_event_reminders');
    if (error) throw error;
    return (data ?? []) as { event_id: string; remind_on: string }[];
  }

  /** Клик по кнопке карточки: fire-and-forget, ошибки не влияют на переход
   *  по ссылке (RPC log_event_click, security definer, доступен анониму). */
  async logEventClick(eventId: string, kind: 'booking' | 'contact'): Promise<void> {
    const { error } = await this.db.rpc('log_event_click', {
      p_event_id: eventId,
      p_kind: kind,
    });
    if (error) throw error;
  }

  /** Клики по записи за период: события с числом кликов (RPC admin_event_clicks) */
  async getEventClicks(days: number): Promise<EventClickRow[]> {
    const { data, error } = await this.db.rpc('admin_event_clicks', { p_days: days });
    if (error) throw error;
    return (data ?? []) as EventClickRow[];
  }

  /** Счётчики кликов по событиям (RPC admin_event_clicks_map) — для строк
   *  админского списка: один запрос на таблицу, без запроса на строку. */
  async getEventClicksMap(days: number): Promise<EventClickCount[]> {
    const { data, error } = await this.db.rpc('admin_event_clicks_map', { p_days: days });
    if (error) throw error;
    return (data ?? []) as EventClickCount[];
  }

  /** Источники переходов за период (RPC admin_visits_by_source, security
   *  definer + is_admin): домен источника, визиты, страны, страницы входа. */
  async getVisitsBySource(days: number): Promise<VisitSourceRow[]> {
    const { data, error } = await this.db.rpc('admin_visits_by_source', { p_days: days });
    if (error) throw error;
    return (data ?? []) as VisitSourceRow[];
  }

  async getVisitsCountrySeries(country: string, days: number): Promise<VisitCountryDay[]> {
    // Визиты страны по дням (RPC security definer + is_admin)
    const { data, error } = await this.db.rpc('admin_visits_country_series', {
      p_country: country,
      p_days: days,
    });
    if (error) throw error;
    return (data ?? []) as VisitCountryDay[];
  }

  /** Сводка качества трафика за период (RPC admin_visits_quality): сколько
   *  визитов «реальных», сколько с подозрением на VPN и сколько ботов. */
  async getVisitsQuality(days: number): Promise<VisitQualitySummaryRow[]> {
    const { data, error } = await this.db.rpc('admin_visits_quality', { p_days: days });
    if (error) throw error;
    return (data ?? []) as VisitQualitySummaryRow[];
  }

  /** Детализация качества трафика (RPC admin_visits_quality_rows): топ
   *  сочетаний страна/часовой пояс/язык/провайдер с вердиктом. */
  async getVisitsQualityRows(days: number, limit = 50): Promise<VisitQualityRow[]> {
    const { data, error } = await this.db.rpc('admin_visits_quality_rows', {
      p_days: days,
      p_limit: limit,
    });
    if (error) throw error;
    return (data ?? []) as VisitQualityRow[];
  }

  async listArchived(): Promise<EventItem[]> {
    const me = await this.getCurrentUser();
    if (!me) return [];
    let q = this.db.from('events').select('*').eq('status', 'archived');
    if (me.role !== 'admin') {
      q = q.eq('owner_id', me.id);
    }
    const { data, error } = await q.order('start_date', { ascending: false });
    if (error) throw error;
    return (data ?? []) as EventItem[];
  }

  // --- История просмотров ---

  async addHistory(eventId: string): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me) return;
    const { error } = await this.db.from('history').insert({ user_id: me.id, event_id: eventId });
    if (error) {
      // Уже было в истории — обновляем время просмотра
      await this.db
        .from('history')
        .update({ viewed_at: new Date().toISOString() })
        .eq('user_id', me.id)
        .eq('event_id', eventId);
    }
  }

  async listHistory(): Promise<HistoryItem[]> {
    const me = await this.getCurrentUser();
    if (!me) return [];
    const { data, error } = await this.db
      .from('history')
      .select('id, event_id, viewed_at, events(*)')
      .order('viewed_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as HistoryItem[];
  }

  async clearHistory(): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me) return;
    await this.db.from('history').delete().eq('user_id', me.id);
  }

  async removeHistory(id: string): Promise<void> {
    await this.db.from('history').delete().eq('id', id);
  }

  // --- Уведомления (бейдж колокольчика) ---

  async getMyEventsBadge(): Promise<number> {
    const me = await this.getCurrentUser();
    if (!me) return 0;
    const profile = await this.profileOf(me.id);
    // Организатор: события, которые изменились после последнего просмотра
    // «Моих событий» (любой статус, кроме архивных). Если lastSeen не задан
    // (ещё ни разу не открывал «Мои события») — бейдж показывает все его события.
    if (me.role === 'org') {
      const lastSeen = profile?.last_seen_my_events_at ?? null;
      let q = this.db
        .from('events')
        .select('id', { count: 'exact', head: true })
        .eq('owner_id', me.id)
        .neq('status', 'archived');
      if (lastSeen) q = q.gt('updated_at', lastSeen);
      const { count, error } = await q;
      if (error) throw error;
      return count ?? 0;
    }
    // Админ: события на модерации + новые пользователи/организаторы,
    // появившиеся после последнего просмотра вкладок «Модерация»/«Пользователи».
    // Прямой select скрыт RLS (moderation не видна обычным запросам) —
    // считаем через security definer RPC, как list_moderation_events.
    if (me.role === 'admin') {
      const b = await this.getAdminBadges();
      return b.moderation + b.users;
    }
    return 0;
  }

  async markMyEventsSeen(): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me || me.role !== 'org') return;
    const { error } = await this.db
      .from('profiles')
      .update({ last_seen_my_events_at: new Date().toISOString() })
      .eq('id', me.id);
    if (error) throw error;
  }

  async markModerationSeen(): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me || me.role !== 'admin') return;
    const { error } = await this.db
      .from('profiles')
      .update({ last_seen_moderation_at: new Date().toISOString() })
      .eq('id', me.id);
    if (error) throw error;
  }

  async getAdminBadges(): Promise<{ moderation: number; users: number }> {
    const me = await this.getCurrentUser();
    if (!me || me.role !== 'admin') return { moderation: 0, users: 0 };
    const profile = await this.profileOf(me.id);
    // Два RPC параллельно: события на модерации и новые пользователи
    const [mod, usr] = await Promise.all([
      this.db.rpc('count_moderation_events', {
        p_last_seen: profile?.last_seen_moderation_at ?? null,
      }),
      this.db.rpc('count_new_users', {
        p_last_seen: profile?.last_seen_users_at ?? null,
      }),
    ]);
    if (mod.error) throw mod.error;
    if (usr.error) throw usr.error;
    return { moderation: Number(mod.data ?? 0), users: Number(usr.data ?? 0) };
  }

  async markUsersSeen(): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me || me.role !== 'admin') return;
    const { error } = await this.db
      .from('profiles')
      .update({ last_seen_users_at: new Date().toISOString() })
      .eq('id', me.id);
    if (error) throw error;
  }

  async getUsersLastSeen(): Promise<string | null> {
    const me = await this.getCurrentUser();
    if (!me || me.role !== 'admin') return null;
    const profile = await this.profileOf(me.id);
    return profile?.last_seen_users_at ?? null;
  }

  async getNotifyEmail(): Promise<string | null> {
    const { data, error } = await this.db.rpc('get_notify_email');
    if (error) throw error;
    return (data as string | null) ?? null;
  }

  async setNotifyEmail(email: string): Promise<void> {
    const { error } = await this.db.rpc('set_notify_email', { p_email: email });
    if (error) throw error;
  }

  async getAutoPublish(): Promise<'on' | 'off'> {
    const { data, error } = await this.db.rpc('get_auto_publish');
    if (error) throw error;
    return data === 'off' ? 'off' : 'on';
  }

  async setAutoPublish(value: 'on' | 'off'): Promise<void> {
    const { error } = await this.db.rpc('set_auto_publish', { p_value: value });
    if (error) throw error;
  }

  async getAutoModerationStats(days: number): Promise<Record<string, number>> {
    const { data, error } = await this.db.rpc('admin_auto_moderation_stats', { p_days: days });
    if (error) throw error;
    return (data ?? {}) as Record<string, number>;
  }

  // --- Избранное ---

  async listFavorites(): Promise<EventItem[]> {
    const me = await this.getCurrentUser();
    if (!me) return [];
    const { data, error } = await this.db
      .from('favorites')
      .select('events(*)')
      .eq('user_id', me.id)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const rows = (data ?? []) as unknown as { events: EventItem | null }[];
    // Только активные события: отклонённые/на модерации посетителю не видны
    return rows
      .map((row) => row.events)
      .filter((e): e is EventItem => e != null && e.status === 'active');
  }

  async getFavoritesIds(): Promise<string[]> {
    const me = await this.getCurrentUser();
    if (!me) return [];
    const { data, error } = await this.db
      .from('favorites')
      .select('event_id')
      .eq('user_id', me.id);
    if (error) throw error;
    return ((data ?? []) as { event_id: string }[]).map((r) => r.event_id);
  }

  async addFavorite(eventId: string): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me) throw new Error('Войдите, чтобы сохранять события');
    // Повторное добавление не даёт ошибку (unique(user_id, event_id))
    const { error } = await this.db
      .from('favorites')
      .upsert({ user_id: me.id, event_id: eventId }, { onConflict: 'user_id,event_id', ignoreDuplicates: true });
    if (error) throw error;
  }

  async removeFavorite(eventId: string): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me) return;
    const { error } = await this.db
      .from('favorites')
      .delete()
      .eq('user_id', me.id)
      .eq('event_id', eventId);
    if (error) throw error;
  }

  // --- Push-уведомления ---

  async pushSubscribe(endpoint: string, p256dh: string, auth: string): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me) throw new Error('Войдите, чтобы включить уведомления');
    // Повторное включение той же подписки не ошибка (endpoint unique,
    // ON CONFLICT DO NOTHING — политики UPDATE нет и не нужно)
    const { error } = await this.db
      .from('push_subscriptions')
      .upsert({ user_id: me.id, endpoint, p256dh, auth }, { onConflict: 'endpoint', ignoreDuplicates: true });
    if (error) throw error;
  }

  async pushUnsubscribe(endpoint: string): Promise<void> {
    const me = await this.getCurrentUser();
    if (!me) return;
    const { error } = await this.db
      .from('push_subscriptions')
      .delete()
      .eq('user_id', me.id)
      .eq('endpoint', endpoint);
    if (error) throw error;
  }

  // --- Админка (управление) ---

  async listApplications(): Promise<Application[]> {
    const { data, error } = await this.db.rpc('list_all_applications');
    if (error) throw error;
    return (data ?? []) as Application[];
  }

  async approveApplication(id: string): Promise<void> {
    const { error } = await this.db.rpc('approve_application', { app_id: id });
    if (error) throw error;
  }

  async deleteModerationEvents(): Promise<number> {
    const { data, error } = await this.db.rpc('delete_moderation_events');
    if (error) throw error;
    return Number(data ?? 0);
  }

  async rejectApplication(id: string, reason: string): Promise<void> {
    const { error } = await this.db.rpc('reject_application', { app_id: id, reason });
    if (error) throw error;
  }

  async createEvent(data: Partial<EventItem>): Promise<EventItem> {
    const { data: ev, error } = await this.db.rpc('create_event', { data });
    if (error) throw error;
    return ev as EventItem;
  }

  async updateEvent(id: string, data: Partial<EventItem>): Promise<void> {
    const { error } = await this.db.rpc('update_event', { ev_id: id, data });
    if (error) throw error;
  }

  async deleteEvent(id: string): Promise<void> {
    const { error } = await this.db.rpc('delete_event', { ev_id: id });
    if (error) throw error;
  }

  async createCategory(data: Omit<Category, 'id'>): Promise<void> {
    const { error } = await this.db.rpc('create_category', { data });
    if (error) throw error;
  }

  async updateCategory(id: string, data: Partial<Category>): Promise<void> {
    const { error } = await this.db.rpc('update_category', { cat_id: id, data });
    if (error) throw error;
  }

  async deleteCategory(id: string): Promise<void> {
    const { error } = await this.db.rpc('delete_category', { cat_id: id });
    if (error) throw error;
  }

  async importEvents(rows: ImportRow[]): Promise<number> {
    const { data, error } = await this.db.rpc('import_events', { rows });
    if (error) throw error;
    return (data as number) ?? 0;
  }
}

let apiInstance: DataApi | null = null;

/** Возвращает текущую реализацию данных (демо или Supabase) */
export function getApi(): DataApi {
  if (!apiInstance) {
    apiInstance = (config.demoMode ? new DemoApi() : new SupabaseApi()) as unknown as DataApi;
  }
  return apiInstance as DataApi;
}
