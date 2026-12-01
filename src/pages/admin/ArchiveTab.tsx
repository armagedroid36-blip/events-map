// Вкладка «Архив» (админ): завершившиеся мероприятия.
// Клик по строке — просмотр полной карточки (EventCard) в модалке;
// админ может удалить архивное событие из карточки.
//
// Чтение — СТРАНИЦАМИ через RPC admin_events_page(status='archived'), а не
// listArchived(): у select('*') по 8130 архивным строкам ~57 МБ на КАЖДОЕ
// открытие вкладки, при том что на экране 20 строк. Фолбэк на listArchived —
// если миграции ещё нет (RPC отсутствует).
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getApi } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { formatDate } from '../../lib/dates';
import EventCard from '../../components/EventCard';
import type { Category, EventItem } from '../../lib/types';

const PAGE_SIZE = 20;

export default function ArchiveTab() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [events, setEvents] = useState<EventItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selected, setSelected] = useState<EventItem | null>(null);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [version, setVersion] = useState(0);

  // Список: страница архива (20 строк). Строка страницы НЕ несёт описание и
  // фотографии, поэтому карточка в модалке тянется целиком по id.
  useEffect(() => {
    let alive = true;
    getApi()
      .listEventsPage({ limit: PAGE_SIZE, offset: page * PAGE_SIZE, status: 'archived' })
      .then((r) => {
        if (!alive) return;
        setEvents(r.items);
        setTotal(r.total);
      })
      .catch((err) => console.error('Не удалось загрузить архив:', err));
    return () => {
      alive = false;
    };
  }, [page, version]);

  useEffect(() => {
    getApi()
      .getCategories()
      .then(setCategories)
      .catch((err) => console.error('Не удалось загрузить категории:', err));
  }, []);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);

  // Доводка страницы, если после удаления список сузился.
  useEffect(() => {
    if (page > 0 && page * PAGE_SIZE >= total) setPage(pages - 1);
  }, [total, pages, page]);

  // Открытие карточки: полная строка по id (страница несёт 24 колонки).
  async function openCard(row: EventItem) {
    setSelected(row);
    try {
      const full = await getApi().getAdminEventById(row.id);
      if (full) setSelected(full);
    } catch (err) {
      console.error('Не удалось загрузить карточку:', err);
    }
  }

  // Удаление из карточки: EventCard уже показал подтверждение — здесь только
  // удаление, закрытие модалки и перезагрузка страницы.
  async function handleDelete(id: string) {
    try {
      await getApi().deleteEvent(id);
      setSelected(null);
      setVersion((v) => v + 1);
    } catch (err) {
      console.error('Не удалось удалить событие:', err);
      alert('Не удалось удалить событие');
    }
  }

  if (!events.length) {
    return (
      <div className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-500">
        {t('admin.archive.empty')}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {events.map((ev) => (
        <div
          key={ev.id}
          className="flex flex-col gap-1 rounded-lg border border-gray-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <button onClick={() => openCard(ev)} className="min-w-0 flex-1 text-left">
            <span className="block break-words font-medium text-gray-900 hover:underline sm:truncate">
              {ev.title_ru || ev.title_en || ev.title}
            </span>
            <span className="block text-xs text-gray-500">
              {formatDate(ev.start_date)} {ev.end_date ? `— ${formatDate(ev.end_date)}` : ''} • {ev.city}
            </span>
          </button>
        </div>
      ))}

      {/* Пагинация: архив большой (тысячи строк), в DOM только страница */}
      {pages > 1 && (
        <div className="mt-3 flex items-center justify-center gap-2">
          <button
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={safePage === 0}
            className="rounded-md border border-gray-300 px-3 py-1 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40"
          >
            ←
          </button>
          <span className="text-sm text-gray-500">
            {safePage + 1} / {pages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
            disabled={safePage >= pages - 1}
            className="rounded-md border border-gray-300 px-3 py-1 text-sm text-gray-600 hover:bg-gray-50 disabled:opacity-40"
          >
            →
          </button>
        </div>
      )}

      {/* Просмотр полной карточки архивного события */}
      {selected && (
        <div
          className="fixed inset-0 z-[2000] overflow-y-auto bg-black/40 p-4"
          onClick={() => setSelected(null)}
        >
          <div
            className="glass-strong relative mx-auto my-6 w-full max-w-lg rounded-xl p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setSelected(null)}
              className="absolute -right-3 -top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white text-gray-700 shadow-lg hover:bg-gray-100"
              aria-label={t('common.close')}
            >
              ✕
            </button>
            <EventCard
              event={selected}
              categories={categories}
              onClose={() => setSelected(null)}
              isAdmin={user?.role === 'admin'}
              isOwner={user?.id === selected.owner_id}
              onDelete={handleDelete}
              favoriteIds={null}
            />
          </div>
        </div>
      )}
    </div>
  );
}
