import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireRole } from '@/lib/require-role';
import { extractVkPlayTournamentId, fetchVkPlayBracket, fetchVkPlayTournament, computeVkPlayStandings, countVkPlayParticipants } from '@/lib/vkplay';
import { reversePreviousCredits, creditRankedPlayers } from '@/lib/tournament-results';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { error } = await requireRole(['admin', 'moderator']);
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const force = !!body?.force;
  const tournament = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!tournament) return NextResponse.json({ error: 'Турнир не найден' }, { status: 404 });

  const alreadyCollected = await prisma.tournamentResultCredit.count({ where: { tournamentId: tournament.id } });
  if (alreadyCollected > 0 && !force) {
    return NextResponse.json({ error: 'Результаты уже собраны для этого турнира', resultsFetchedAt: tournament.resultsFetchedAt }, { status: 409 });
  }

  const vkPlayId = extractVkPlayTournamentId(tournament.sourceUrl);
  if (!vkPlayId) return NextResponse.json({ error: 'Ссылка на турнир не похожа на VK Play' }, { status: 400 });

  let matches;
  let sourceTournament;
  try {
    [sourceTournament, matches] = await Promise.all([fetchVkPlayTournament(vkPlayId), fetchVkPlayBracket(vkPlayId)]);
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? 'Не удалось получить данные с VK Play' }, { status: 502 });
  }
  if (!sourceTournament) return NextResponse.json({ error: 'Турнир не найден на VK Play' }, { status: 404 });

  const standings = computeVkPlayStandings(matches).slice(0, 16);
  const playersCount = countVkPlayParticipants(matches);
  if (standings.length === 0) {
    await prisma.tournament.update({ where: { id: tournament.id }, data: { playersCount } });
    return NextResponse.json({ playersCount, top8: [], top16Count: 0, tournamentFinished: false });
  }

  if (alreadyCollected > 0) await reversePreviousCredits(tournament.id);
  const players = await creditRankedPlayers(tournament.id, tournament, standings);
  await prisma.tournament.update({ where: { id: tournament.id }, data: { playersCount, resultsFetchedAt: new Date() } });

  return NextResponse.json({
    playersCount,
    top8: players.filter((player) => player.finalRank <= 8),
    top16Count: players.length,
    tournamentFinished: true,
  });
}
