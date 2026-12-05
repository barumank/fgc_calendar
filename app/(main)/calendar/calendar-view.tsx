'use client';

import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import { useSession } from 'next-auth/react';
import { ChevronLeft, ChevronRight, Filter, MapPin, Users, CalendarDays, Clock, Wifi, ExternalLink, Bell, Trophy } from 'lucide-react';
import { Tournament, FORMAT_LABELS, REGION_LABELS, GameType, FormatType, RegionType } from '@/src/types';
import { Modal } from '@/src/components/common/modal';
import { LinkifiedText } from '@/src/components/common/linkified-text';
import { showToast } from '@/src/components/common/toast-notification';
import { useClickOutside } from '@/src/hooks/use-click-outside';
import { useGames } from '@/src/hooks/use-games';
import { HeaderActions } from '@/src/components/layout/header-actions';
import { useSidebarLayout } from '@/src/components/layout/sidebar-layout-context';
import { buildGoogleCalendarUrl, buildTournamentIcs } from '@/src/lib/add-to-calendar';
import { formatDateRange } from '@/src/lib/format-date';

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const DAY_NAMES = ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ', 'ВС'];
const MONTH_NAMES = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
const MONTH_ABBR = ['Янв','Фев','Мар','Апр','Май','Июн','Июл','Авг','Сен','Окт','Ноя','Дек'];

const ALL_REGIONS: RegionType[] = ['russia','belarus','kazakhstan','usa','japan','ukraine','cis','europe','other'];

// Matches the day cell's min-h-[165px]; used to cap the grid to a whole
// number of visible weeks on narrow screens instead of shrinking cells further.
const GRID_ROW_HEIGHT_PX = 165;

function getCalendarDays(year: number, month: number) {
  const firstDay = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevDays = new Date(year, month, 0).getDate();
  const days: { day: number; month: number; year: number; isCurrentMonth: boolean }[] = [];
  for (let i = firstDay - 1; i >= 0; i--) {
    days.push({
      day: prevDays - i,
      month: month === 0 ? 11 : month - 1,
      year: month === 0 ? year - 1 : year,
      isCurrentMonth: false,
    });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    days.push({ day: d, month, year, isCurrentMonth: true });
  }
  const remaining = 42 - days.length;
  for (let d = 1; d <= remaining; d++) {
    days.push({
      day: d,
      month: month === 11 ? 0 : month + 1,
      year: month === 11 ? year + 1 : year,
      isCurrentMonth: false,
    });
  }
  return days;
}

function dateStr(y: number, m: number, d: number) {
  // Calendar cells can carry an adjacent month as -1 or 12 at year boundaries.
  // Normalize through Date so their date string matches tournament start/end dates.
  const date = new Date(y, m, d);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function isTournamentOnDay(t: Tournament, y: number, m: number, d: number) {
  const ds = dateStr(y, m, d);
  return ds >= (t?.startDate ?? '') && ds <= (t?.endDate ?? '');
}

const FEATURED_DESCRIPTION_MAX_LENGTH = 430;

function truncateText(text: string | undefined, maxLength: number) {
  if (!text || text.length <= maxLength) return text ?? '';
  return `${text.slice(0, maxLength).trimEnd()}…`;
}

export function CalendarView() {
  const { status: authStatus } = useSession();
  const { tier } = useSidebarLayout();
  const isMobile = tier === 'compact';
  const { gameKeys: ALL_GAMES, labels: GAME_LABELS, shortLabels: GAME_SHORT_LABELS, colors: GAME_COLORS } = useGames();
  const { data: tournaments } = useSWR<Tournament[]>('/next-api/tournaments', fetcher);
  const [currentMonth, setCurrentMonth] = useState(() => new Date().getMonth());
  const [currentYear, setCurrentYear] = useState(() => new Date().getFullYear());
  const [selectedTournament, setSelectedTournament] = useState<Tournament | null>(null);
  // The list endpoint omits bannerUrl (can be several MB each); fetch the
  // one being viewed on demand instead of shipping every banner up front.
  const { data: selectedTournamentDetail } = useSWR<Tournament>(
    selectedTournament ? `/next-api/tournaments/${selectedTournament.id}` : null,
    fetcher,
  );
  const [showFilters, setShowFilters] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const [filterGames, setFilterGames] = useState<GameType[]>([]);
  const [filterFormat, setFilterFormat] = useState<FormatType | ''>('');
  const [filterRegions, setFilterRegions] = useState<RegionType[]>([]);
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');

  // <1090px shows 4 weeks, 1090-1274px shows 5, >=1275px is unchanged (all 6,
  // no scroll wrapper). Rows beyond the cap aren't removed, just scrolled to.
  const visibleGridRows = tier === 'compact' ? 4 : tier === 'collapsed' ? 5 : null;
  const gridScrollRef = useRef<HTMLDivElement>(null);
  const todayCellRef = useRef<HTMLDivElement>(null);

  const closeFilters = useCallback(() => setShowFilters(false), []);
  useClickOutside(filterRef, closeFilters);

  const [remindedKeys, setRemindedKeys] = useState<Set<string>>(new Set());
  const isReminded = (tournamentId: string, offset: 'day' | 'hour') => remindedKeys.has(`${tournamentId}:${offset}`);

  const handleRemind = async (tournamentId: string, offset: 'day' | 'hour') => {
    if (isReminded(tournamentId, offset)) return;
    if (authStatus !== 'authenticated') {
      showToast('Авторизуйтесь и настройте Telegram в разделе «Уведомления» личного кабинета, чтобы подписаться на уведомления', 'info');
      return;
    }
    try {
      const res = await fetch(`/next-api/tournaments/${tournamentId}/remind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offset }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 409) {
          setRemindedKeys((prev) => new Set(prev).add(`${tournamentId}:${offset}`));
          showToast(data?.error ?? 'Вы уже подписаны на это уведомление по этому турниру', 'info');
          return;
        }
        showToast(data?.error ?? 'Не удалось оформить подписку', 'error');
        return;
      }
      setRemindedKeys((prev) => new Set(prev).add(`${tournamentId}:${offset}`));
      showToast('Вы подписались на уведомление об этом турнире', 'success');
    } catch {
      showToast('Не удалось оформить подписку', 'error');
    }
  };

  const toCalendarEventTournament = (t: Tournament) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    startDate: t.startDate,
    startTime: t.startTime,
    format: t.format,
    city: t.city,
    regionLabel: REGION_LABELS[t.region as RegionType],
    sourceUrl: t.sourceUrl,
  });

  const handleAddToGoogleCalendar = (t: Tournament) => {
    const url = buildGoogleCalendarUrl(toCalendarEventTournament(t));
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleAddToYandexCalendar = (t: Tournament) => {
    const ics = buildTournamentIcs(toCalendarEventTournament(t));
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = `${t.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'tournament'}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(blobUrl);
    showToast('Файл .ics скачан — откройте его, чтобы добавить событие в Яндекс Календарь', 'success');
  };

  const filteredTournaments = useMemo(() => {
    return (tournaments ?? []).filter((t: Tournament) => {
      if ((filterGames?.length ?? 0) > 0 && !filterGames.includes(t?.game)) return false;
      if (filterFormat && t?.format !== filterFormat) return false;
      if ((filterRegions?.length ?? 0) > 0 && !filterRegions.includes(t?.region)) return false;
      if (filterDateFrom && (t?.endDate ?? '') < filterDateFrom) return false;
      if (filterDateTo && (t?.startDate ?? '') > filterDateTo) return false;
      return true;
    });
  }, [tournaments, filterGames, filterFormat, filterRegions, filterDateFrom, filterDateTo]);

  const calendarDays = useMemo(() => getCalendarDays(currentYear, currentMonth), [currentYear, currentMonth]);

  // When the grid is height-capped, default the scroll position to today's
  // week (if the real current month is being viewed) so it's never hidden
  // below the fold; otherwise start from the top of the displayed month.
  useEffect(() => {
    const container = gridScrollRef.current;
    if (!container || !visibleGridRows) return;
    const now = new Date();
    const isViewingCurrentMonth = currentMonth === now.getMonth() && currentYear === now.getFullYear();
    if (isViewingCurrentMonth && todayCellRef.current) {
      todayCellRef.current.scrollIntoView({ block: 'start' });
    } else {
      container.scrollTop = 0;
    }
  }, [currentMonth, currentYear, visibleGridRows]);

  const prevMonth = () => {
    if (currentMonth === 0) { setCurrentMonth(11); setCurrentYear((y: number) => y - 1); }
    else setCurrentMonth((m: number) => m - 1);
  };
  const nextMonth = () => {
    if (currentMonth === 11) { setCurrentMonth(0); setCurrentYear((y: number) => y + 1); }
    else setCurrentMonth((m: number) => m + 1);
  };
  const goToday = () => {
    const now = new Date();
    setCurrentMonth(now.getMonth());
    setCurrentYear(now.getFullYear());
  };

  const toggleGame = (g: GameType) => setFilterGames((prev: GameType[]) => prev.includes(g) ? prev.filter((x: GameType) => x !== g) : [...prev, g]);
  const toggleRegion = (r: RegionType) => setFilterRegions((prev: RegionType[]) => prev.includes(r) ? prev.filter((x: RegionType) => x !== r) : [...prev, r]);
  const resetFilters = () => { setFilterGames([]); setFilterFormat(''); setFilterRegions([]); setFilterDateFrom(''); setFilterDateTo(''); };

  const featuredTournament = (filteredTournaments ?? []).find((t: Tournament) => t?.featured);
  const todayStr = useMemo(() => {
    const now = new Date();
    return dateStr(now.getFullYear(), now.getMonth(), now.getDate());
  }, []);
  const upcomingTournaments = (filteredTournaments ?? [])
    .filter((t: Tournament) => (t?.endDate ?? '') >= todayStr)
    .sort((a: Tournament, b: Tournament) => {
      const dateDiff = (a?.startDate ?? '').localeCompare(b?.startDate ?? '');
      if (dateDiff !== 0) return dateDiff;
      return (a?.createdAt ?? '').localeCompare(b?.createdAt ?? '');
    })
    .slice(0, 6);

  return (
    <div className="flex flex-col xl:flex-row gap-6 px-6 pt-6">
      <div className="flex-1 min-w-0">
        <div className={`flex items-center justify-between gap-3 mb-4 ${isMobile ? 'pl-10' : ''}`}>
          <div className={`flex items-center ${isMobile ? 'gap-1.5' : 'gap-3'}`}>
            <button onClick={goToday} className={`${isMobile ? 'px-2.5' : 'px-4'} py-2 bg-white/5 hover:bg-white/10 rounded-lg text-sm font-medium transition-colors`}>Сегодня</button>
            <button onClick={prevMonth} className="p-2 hover:bg-white/10 rounded-lg transition-colors"><ChevronLeft className="w-4 h-4" /></button>
            <button onClick={nextMonth} className="p-2 hover:bg-white/10 rounded-lg transition-colors"><ChevronRight className="w-4 h-4" /></button>
            <h2 className={`${isMobile ? 'text-base' : 'text-lg'} font-semibold`}>{MONTH_NAMES[currentMonth]} {currentYear}</h2>
          </div>
          <div className="flex items-center gap-3">
            <div className="relative" ref={filterRef}>
              <button onClick={() => setShowFilters((p: boolean) => !p)} title={isMobile ? 'Фильтры' : undefined}
                className={`flex items-center gap-2 ${isMobile ? 'px-2.5' : 'px-4'} py-2 rounded-lg text-sm font-medium transition-colors ${showFilters ? 'bg-[#EF4444] text-white' : 'bg-white/5 hover:bg-white/10'}`}>
                <Filter className="w-4 h-4" /> {!isMobile && 'Фильтры'}
                {((filterGames?.length ?? 0) + (filterRegions?.length ?? 0) + (filterFormat ? 1 : 0)) > 0 && (
                  <span className="ml-1 bg-[#EF4444] text-white text-xs rounded-full px-1.5 py-0.5">{(filterGames?.length ?? 0) + (filterRegions?.length ?? 0) + (filterFormat ? 1 : 0)}</span>
                )}
              </button>
              {showFilters && (
                <div className="absolute right-0 top-12 w-[420px] bg-[#1A1A2E] rounded-xl border border-border/50 shadow-2xl p-5 z-50">
                  <h3 className="text-sm font-semibold mb-3">Игра</h3>
                  <div className="flex flex-wrap gap-2 mb-4">
                    {ALL_GAMES.map((g: GameType) => (
                      <button key={g} onClick={() => toggleGame(g)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${filterGames.includes(g) ? 'text-white' : 'bg-white/5 text-muted-foreground hover:bg-white/10'}`}
                        style={filterGames.includes(g) ? { backgroundColor: GAME_COLORS[g] } : {}}>
                        {GAME_LABELS[g]}
                      </button>
                    ))}
                  </div>
                <h3 className="text-sm font-semibold mb-3">Формат</h3>
                <div className="flex gap-2 mb-4">
                  {(['online','offline'] as FormatType[]).map((f: FormatType) => (
                    <button key={f} onClick={() => setFilterFormat((prev: FormatType | '') => prev === f ? '' : f)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${filterFormat === f ? 'bg-[#EF4444] text-white' : 'bg-white/5 text-muted-foreground hover:bg-white/10'}`}>
                      {FORMAT_LABELS[f]}
                    </button>
                  ))}
                </div>
                <h3 className="text-sm font-semibold mb-3">Регион</h3>
                <div className="flex flex-wrap gap-2 mb-4">
                  {ALL_REGIONS.map((r: RegionType) => (
                    <button key={r} onClick={() => toggleRegion(r)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${filterRegions.includes(r) ? 'bg-[#EF4444] text-white' : 'bg-white/5 text-muted-foreground hover:bg-white/10'}`}>
                      {REGION_LABELS[r]}
                    </button>
                  ))}
                </div>
                <h3 className="text-sm font-semibold mb-3">Диапазон дат</h3>
                <div className="flex gap-3 mb-4">
                  <input type="date" value={filterDateFrom} onChange={(e: any) => setFilterDateFrom(e?.target?.value ?? '')} className="flex-1 bg-white/5 border border-border/50 rounded-lg px-3 py-1.5 text-sm text-foreground" />
                  <input type="date" value={filterDateTo} onChange={(e: any) => setFilterDateTo(e?.target?.value ?? '')} className="flex-1 bg-white/5 border border-border/50 rounded-lg px-3 py-1.5 text-sm text-foreground" />
                </div>
                <div className="flex gap-3">
                  <button onClick={() => setShowFilters(false)} className="flex-1 bg-[#EF4444] hover:bg-[#DC2626] text-white py-2 rounded-lg text-sm font-medium transition-colors">Применить</button>
                  <button onClick={resetFilters} className="flex-1 bg-white/5 hover:bg-white/10 py-2 rounded-lg text-sm font-medium transition-colors">Сбросить</button>
                </div>
              </div>
            )}
            </div>
            <HeaderActions hideReportButtonOnMobile />
          </div>
        </div>
        <div className="bg-[#1A1A2E] rounded-xl border border-border/30 overflow-hidden">
          <div className="grid grid-cols-7">
            {DAY_NAMES.map((d: string) => (<div key={d} className="text-center text-xs font-medium text-muted-foreground py-3 border-b border-border/20">{d}</div>))}
          </div>
          <div
            ref={visibleGridRows ? gridScrollRef : undefined}
            className={`grid grid-cols-7 ${visibleGridRows ? 'overflow-y-auto' : ''}`}
            style={visibleGridRows ? { maxHeight: visibleGridRows * GRID_ROW_HEIGHT_PX } : undefined}
          >
            {(calendarDays ?? []).map((dayObj: any, idx: number) => {
              const dayTournaments = (filteredTournaments ?? []).filter((t: Tournament) => isTournamentOnDay(t, dayObj?.year, dayObj?.month, dayObj?.day));
              const visible = dayTournaments.slice(0, 4);
              const remaining = (dayTournaments?.length ?? 0) - 4;
              const cellDateStr = dateStr(dayObj?.year, dayObj?.month, dayObj?.day);
              const isPastDay = cellDateStr < todayStr;
              const isToday = cellDateStr === todayStr;
              const stretched = (visible?.length ?? 0) <= 2;
              return (
                <div key={idx} ref={isToday ? todayCellRef : undefined} className={`min-h-[165px] p-1.5 border-b border-r border-border/10 flex flex-col ${isPastDay ? 'opacity-30' : ''} ${isToday ? 'ring-2 ring-inset ring-white' : ''}`}>
                  <div className="text-xs text-muted-foreground mb-1 pl-1 shrink-0">{dayObj?.day}</div>
                  <div className="flex-1 flex flex-col gap-1">
                    {(visible ?? []).map((t: Tournament) => (
                      <button key={t?.id} onClick={() => setSelectedTournament(t)}
                        className={`w-full text-left px-1.5 py-1 rounded text-[10px] font-medium text-white overflow-hidden ${stretched ? 'flex-1 flex flex-col justify-between' : 'flex items-center gap-1'}`}
                        style={{ backgroundColor: GAME_COLORS[t?.game] ?? '#666' }}>
                        {stretched ? (
                          <>
                            <span className="flex items-center gap-1 min-w-0">
                              {t?.format === 'online' ? <Wifi className="w-2.5 h-2.5 shrink-0" /> : <MapPin className="w-2.5 h-2.5 shrink-0" />}
                              <span className="truncate">{t?.name}</span>
                            </span>
                            <span className="flex items-center gap-1">
                              {t?.startTime && <span className="opacity-80">{t.startTime}</span>}
                              {t?.resultsFetchedAt && <Trophy className="w-2.5 h-2.5 shrink-0 opacity-80" />}
                              <span className="shrink-0 opacity-80 ml-auto">{GAME_SHORT_LABELS[t?.game]}</span>
                            </span>
                          </>
                        ) : (
                          <>
                            {t?.format === 'online' ? <Wifi className="w-2.5 h-2.5 shrink-0" /> : <MapPin className="w-2.5 h-2.5 shrink-0" />}
                            <span className="truncate flex-1 min-w-0">{t?.name}</span>
                            {t?.startTime && <span className="shrink-0 opacity-80">{t.startTime}</span>}
                            {t?.resultsFetchedAt && <Trophy className="w-2.5 h-2.5 shrink-0 opacity-80" />}
                            <span className="shrink-0 opacity-80">{GAME_SHORT_LABELS[t?.game]}</span>
                          </>
                        )}
                      </button>
                    ))}
                    {remaining > 0 && (
                      <Link
                        href={`/tournaments?date=${dateStr(dayObj?.year, dayObj?.month, dayObj?.day)}`}
                        className="block text-[10px] text-muted-foreground hover:text-[#EF4444] pl-1 transition-colors"
                      >
                        +{remaining} ещё
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 mt-4 justify-center">
          {ALL_GAMES.map((g: GameType) => (<div key={g} className="flex items-center gap-2"><div className={`${isMobile ? 'w-2.5 h-2.5' : 'w-5 h-5'} rounded-full`} style={{ backgroundColor: GAME_COLORS[g] }} /><span className={`${isMobile ? 'text-xs' : 'text-2xl'} text-muted-foreground`}>{GAME_LABELS[g]}</span></div>))}
        </div>
      </div>
      {!isMobile && (
      <div className="w-full xl:w-[340px] xl:shrink-0 space-y-6">
        {featuredTournament && (
          <div className="bg-[#1A1A2E] rounded-xl border border-border/30 overflow-hidden">
            <div className="relative h-40 bg-gradient-to-br from-purple-600 to-red-600 flex items-center justify-center">
              <span className="absolute top-3 left-3 bg-[#EF4444] text-white text-[10px] font-bold px-2 py-0.5 rounded">FEATURED</span>
              <span className="text-white text-xl font-bold text-center px-4">{featuredTournament?.name}</span>
            </div>
            <div className="p-4 space-y-2">
              <h3 className="text-sm font-semibold">{featuredTournament?.name}</h3>
              <div className="flex items-center gap-2 text-xs text-muted-foreground"><CalendarDays className="w-3.5 h-3.5" />{formatDateRange(featuredTournament?.startDate ?? '', featuredTournament?.endDate ?? '')}</div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground"><MapPin className="w-3.5 h-3.5" />{featuredTournament?.format === 'online' ? 'Online' : [featuredTournament?.city, REGION_LABELS[featuredTournament?.region as RegionType]].filter(Boolean).join(', ')}</div>
              <div className="flex items-center gap-2 text-xs text-muted-foreground"><Users className="w-3.5 h-3.5" />{featuredTournament?.playersCount} игроков</div>
              <p className="text-xs text-muted-foreground mt-2">{truncateText(featuredTournament?.description, FEATURED_DESCRIPTION_MAX_LENGTH)}</p>
              <div className="flex gap-2 mt-3">
                <button onClick={() => setSelectedTournament(featuredTournament)} className="flex-1 bg-white/5 hover:bg-white/10 text-sm py-2 rounded-lg transition-colors">Подробнее</button>
                {featuredTournament?.sourceUrl && (
                  <a href={featuredTournament.sourceUrl} target="_blank" rel="noopener noreferrer" className="flex-1 bg-[#EF4444] hover:bg-[#DC2626] text-white text-sm py-2 rounded-lg text-center flex items-center justify-center gap-1 transition-colors">Турнир <ExternalLink className="w-3.5 h-3.5" /></a>
                )}
              </div>
            </div>
          </div>
        )}
        <div className="bg-[#1A1A2E] rounded-xl border border-border/30 p-4">
          <h3 className="text-sm font-semibold mb-3">БЛИЖАЙШИЕ ТУРНИРЫ</h3>
          <div className="space-y-3">
            {(upcomingTournaments ?? []).map((t: Tournament) => (
              <button key={t?.id} onClick={() => setSelectedTournament(t)} className="w-full text-left flex items-center gap-3 p-2.5 rounded-lg bg-white/5 hover:bg-white/10 transition-colors">
                <div className="text-center shrink-0 w-12 py-1.5 rounded-lg bg-white/10">
                  <div className="text-[10px] text-muted-foreground uppercase">{MONTH_ABBR[(parseInt(t?.startDate?.split('-')?.[1] ?? '1', 10) - 1 + 12) % 12]}</div>
                  <div className="text-sm font-bold">{t?.startDate?.split('-')?.[2]?.replace(/^0/, '')}</div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium truncate">{t?.name}</div>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5">
                    {t?.startTime && <span className="shrink-0">{t.startTime}</span>}
                    <span className="flex items-center gap-1 shrink-0">
                      {t?.format === 'online' ? <Wifi className="w-3 h-3" /> : <MapPin className="w-3 h-3" />}
                      {t?.format === 'online' ? 'Online' : 'Offline'}
                    </span>
                    <span className="ml-auto shrink-0 px-2 py-0.5 rounded text-[10px] font-medium text-white" style={{ backgroundColor: GAME_COLORS[t?.game] ?? '#666' }}>{GAME_LABELS[t?.game]}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
      )}
      <Modal isOpen={!!selectedTournament} onClose={() => setSelectedTournament(null)} title={selectedTournament?.name ?? ''}>
        {selectedTournament && (
          <div className="space-y-4">
            {selectedTournamentDetail?.bannerUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={selectedTournamentDetail.bannerUrl} alt={selectedTournament?.name} className="w-full aspect-video object-cover rounded-lg" />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1 rounded-lg text-xs font-medium text-white" style={{ backgroundColor: GAME_COLORS[selectedTournament?.game] }}>{GAME_LABELS[selectedTournament?.game]}</span>
              <span className="px-3 py-1 rounded-lg text-xs font-medium bg-white/10">{FORMAT_LABELS[selectedTournament?.format]}</span>
              {selectedTournament?.format !== 'online' && (
                <span className="px-3 py-1 rounded-lg text-xs font-medium bg-white/10">{REGION_LABELS[selectedTournament?.region]}</span>
              )}
              {selectedTournament?.format === 'offline' && selectedTournament?.city && (
                <span className="px-3 py-1 rounded-lg text-xs font-medium bg-white/10">{selectedTournament.city}</span>
              )}
              {selectedTournament?.resultsFetchedAt && (
                <span className="flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium bg-yellow-500/15 text-yellow-400"><Trophy className="w-3.5 h-3.5" />Результаты собраны</span>
              )}
              <span className="flex items-center gap-1.5 text-sm text-muted-foreground ml-1"><CalendarDays className="w-4 h-4" />{formatDateRange(selectedTournament?.startDate ?? '', selectedTournament?.endDate ?? '')}</span>
              {selectedTournament?.startTime && <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><Clock className="w-4 h-4" />{selectedTournament.startTime}</span>}
            </div>
            <LinkifiedText text={selectedTournament?.description} className="text-sm text-muted-foreground" />
            <div className="flex gap-3 pt-2">
              {selectedTournament?.sourceUrl && (
                <a href={selectedTournament.sourceUrl} target="_blank" rel="noopener noreferrer" className="flex-1 bg-white/5 hover:bg-white/10 text-foreground py-2.5 rounded-lg text-sm font-medium text-center flex items-center justify-center gap-1.5 transition-colors">Перейти к турниру <ExternalLink className="w-4 h-4" /></a>
              )}
              {selectedTournament?.communicationUrl && (
                <a href={selectedTournament.communicationUrl} target="_blank" rel="noopener noreferrer" className="flex-1 bg-white/5 hover:bg-white/10 text-foreground py-2.5 rounded-lg text-sm font-medium text-center flex items-center justify-center gap-1.5 transition-colors">Общение по турниру <ExternalLink className="w-4 h-4" /></a>
              )}
            </div>
            {(selectedTournament?.endDate ?? '') >= todayStr && (
            <div className="pt-3 border-t border-border/20 flex flex-wrap items-start gap-x-6 gap-y-3">
              <div>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-2"><Bell className="w-3.5 h-3.5" />Уведомить меня в Telegram</div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleRemind(selectedTournament.id, 'day')}
                    disabled={isReminded(selectedTournament.id, 'day')}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isReminded(selectedTournament.id, 'day')
                        ? 'bg-[#EF4444]/15 text-[#EF4444] cursor-not-allowed'
                        : 'bg-white/5 hover:bg-white/10'
                    }`}
                  >
                    {isReminded(selectedTournament.id, 'day') ? '✓ За день' : 'За день'}
                  </button>
                  <button
                    onClick={() => handleRemind(selectedTournament.id, 'hour')}
                    disabled={isReminded(selectedTournament.id, 'hour')}
                    className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      isReminded(selectedTournament.id, 'hour')
                        ? 'bg-[#EF4444]/15 text-[#EF4444] cursor-not-allowed'
                        : 'bg-white/5 hover:bg-white/10'
                    }`}
                  >
                    {isReminded(selectedTournament.id, 'hour') ? '✓ За час' : 'За час'}
                  </button>
                </div>
              </div>
              <div className="ml-auto">
                <div className="text-xs text-muted-foreground mb-2">Добавить в свой календарь</div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleAddToYandexCalendar(selectedTournament)}
                    className="px-4 py-2 rounded-lg text-sm font-medium bg-white/5 hover:bg-white/10 transition-colors"
                  >
                    В Яндекс
                  </button>
                  <button
                    onClick={() => handleAddToGoogleCalendar(selectedTournament)}
                    className="px-4 py-2 rounded-lg text-sm font-medium bg-white/5 hover:bg-white/10 transition-colors"
                  >
                    В Google
                  </button>
                </div>
              </div>
            </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
