export const EVENT_TITLE_MAX: number;
export const EVENT_TITLE_MIN_NAME: number;
export const EVENT_TITLE_HARD_MAX: number;

export function snippetCore(text: string | null | undefined, max: number): string;
export function dedupeTitleKey(value: string | null | undefined): string;
export function resolveTitleCity(date: string, city: string, cityShort?: string): string;
export function eventTitleCore(
  name: string | null | undefined,
  date: string,
  city: string,
  lang?: 'ru' | 'en',
  cityShort?: string,
  dateShort?: string,
): string;
export function eventTitleWithSuffix(
  name: string | null | undefined,
  date: string,
  city: string,
  suffix: string,
  lang?: 'ru' | 'en',
  cityShort?: string,
  dateShort?: string,
): string;
export function venueShort(address: string | null | undefined): string;
export function assignUniqueTitles<T extends {
  id: string;
  lang: 'ru' | 'en';
  name: string;
  date: string;
  city: string;
  cityShort?: string;
  dateShort?: string;
  time?: string;
  venue?: string;
  title: string;
  indexable?: boolean;
}>(records: T[]): T[];
