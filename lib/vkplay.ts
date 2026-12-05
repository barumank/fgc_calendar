const VKPLAY_API_URL = 'https://pvp.vkplay.ru/api/tournament';

export function extractVkPlayTournamentId(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!/(^|\.)pvp\.vkplay\.ru$/i.test(parsed.hostname)) return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    const index = parts.findIndex((part) => part.toLowerCase() === 'tournament');
    return index >= 0 && /^\d+$/.test(parts[index + 1] ?? '') ? parts[index + 1] : null;
  } catch {
    return null;
  }
}

async function getVkPlay(path: string): Promise<any> {
  const res = await fetch(`${VKPLAY_API_URL}${path}`, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`VK Play API error: ${res.status}`);
  return res.json();
}

export interface VkPlayMatch {
  id?: string | number;
  idWinner?: string | number | null;
  team1?: { id?: string | number; name?: string | null } | null;
  team2?: { id?: string | number; name?: string | null } | null;
  place3?: boolean;
  [key: string]: any;
}

function collectMatches(value: any, matches: VkPlayMatch[], seen: Set<any>) {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectMatches(item, matches, seen);
    return;
  }
  if (value.team1 && value.team2) matches.push(value as VkPlayMatch);
  for (const child of Object.values(value)) collectMatches(child, matches, seen);
}

export async function fetchVkPlayTournament(tournamentId: string): Promise<any | null> {
  return getVkPlay(`/${encodeURIComponent(tournamentId)}`);
}

export async function fetchVkPlayBracket(tournamentId: string): Promise<VkPlayMatch[]> {
  const data = await getVkPlay(`/${encodeURIComponent(tournamentId)}/bracket`);
  if (!data) throw new Error('Сетка турнира не найдена на VK Play');
  const matches: VkPlayMatch[] = [];
  collectMatches(data, matches, new Set());
  return matches;
}

export interface VkPlayStanding {
  rank: number;
  name: string;
}

function matchTeamIds(match: VkPlayMatch): [string | null, string | null] {
  return [match.team1?.id == null ? null : String(match.team1.id), match.team2?.id == null ? null : String(match.team2.id)];
}

// VK Play does not publish participant standings in the bracket response.
// Reconstruct single-elimination placements by following each match winner
// into the next match; participants eliminated in the same round share a rank.
export function computeVkPlayStandings(matches: VkPlayMatch[]): VkPlayStanding[] {
  const participants = new Map<string, string>();
  const completed = matches.filter((match) => {
    const [a, b] = matchTeamIds(match);
    if (!a || !b || match.idWinner == null || ![a, b].includes(String(match.idWinner))) return false;
    if (match.team1?.name) participants.set(a, match.team1.name);
    if (match.team2?.name) participants.set(b, match.team2.name);
    return true;
  });
  const sourceOrder = new Map(matches.map((match, index) => [match, index]));
  const matchTime = (match: VkPlayMatch) => Number(match.tsStartTime ?? match.startTimestamp ?? 0);
  const nextMatch = (match: VkPlayMatch): VkPlayMatch | undefined => {
    const winner = String(match.idWinner);
    const candidates = completed.filter((candidate) => candidate !== match && matchTeamIds(candidate).includes(winner));
    const currentTime = matchTime(match);
    const later = candidates.filter((candidate) =>
      matchTime(candidate) > currentTime || (matchTime(candidate) === currentTime && (sourceOrder.get(candidate) ?? -1) > (sourceOrder.get(match) ?? -1)),
    );
    return later.sort((a, b) => matchTime(a) - matchTime(b) || (sourceOrder.get(a) ?? 0) - (sourceOrder.get(b) ?? 0))[0];
  };
  const depthCache = new Map<VkPlayMatch, number>();
  const depthOf = (match: VkPlayMatch, visiting = new Set<VkPlayMatch>()): number => {
    const cached = depthCache.get(match);
    if (cached != null) return cached;
    if (visiting.has(match)) return 0;
    const next = nextMatch(match);
    if (!next) return 0;
    const path = new Set(visiting);
    path.add(match);
    const depth = 1 + depthOf(next, path);
    depthCache.set(match, depth);
    return depth;
  };

  const thirdPlace = completed.find((match) => match.place3 === true);
  const finalCandidates = completed.filter((match) => !match.place3 && !nextMatch(match));
  const final = finalCandidates.sort((a, b) => depthOf(b) - depthOf(a))[0];
  if (!final) return [];
  const [finalTeam1, finalTeam2] = matchTeamIds(final);
  const winner = String(final.idWinner);
  if (!finalTeam1 || !finalTeam2 || (winner !== finalTeam1 && winner !== finalTeam2)) return [];
  const loser = winner === finalTeam1 ? finalTeam2 : finalTeam1;
  const standings: VkPlayStanding[] = [
    { rank: 1, name: participants.get(winner) ?? 'Unknown' },
    { rank: 2, name: participants.get(loser) ?? 'Unknown' },
  ];

  const loserOf = (match: VkPlayMatch) => {
    const [a, b] = matchTeamIds(match);
    const idWinner = String(match.idWinner);
    if (!a || !b || (idWinner !== a && idWinner !== b)) return null;
    return idWinner === a ? b : a;
  };
  if (thirdPlace) {
    const third = loserOf(thirdPlace);
    const [a, b] = matchTeamIds(thirdPlace);
    const thirdWinner = String(thirdPlace.idWinner);
    if (third && (thirdWinner === a || thirdWinner === b)) {
      standings.push({ rank: 3, name: participants.get(thirdWinner) ?? 'Unknown' });
      standings.push({ rank: 4, name: participants.get(third) ?? 'Unknown' });
    }
  }

  const groups = new Map<number, string[]>();
  const alreadyPlaced = new Set<string>();
  if (thirdPlace) {
    for (const match of [thirdPlace]) {
      const [a, b] = matchTeamIds(match);
      if (a) alreadyPlaced.add(a);
      if (b) alreadyPlaced.add(b);
    }
  }
  for (const match of completed) {
    if (match === final || match === thirdPlace) continue;
    const eliminated = loserOf(match);
    if (!eliminated || alreadyPlaced.has(eliminated)) continue;
    const depth = depthOf(match);
    groups.set(depth, [...(groups.get(depth) ?? []), eliminated]);
  }
  let rank = thirdPlace ? 5 : 3;
  for (const depth of [...groups.keys()].sort((a, b) => b - a)) {
    for (const id of groups.get(depth) ?? []) {
      standings.push({ rank, name: participants.get(id) ?? 'Unknown' });
    }
    rank += (groups.get(depth) ?? []).length;
  }
  return standings.sort((a, b) => a.rank - b.rank).slice(0, 16);
}

export function countVkPlayParticipants(matches: VkPlayMatch[]): number {
  const ids = new Set<string>();
  for (const match of matches) {
    const [a, b] = matchTeamIds(match);
    if (a) ids.add(a);
    if (b) ids.add(b);
  }
  return ids.size;
}
