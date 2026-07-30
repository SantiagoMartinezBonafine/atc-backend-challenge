export const CACHE_VERSION = 'v1';
const P = `atc:${CACHE_VERSION}`;

export const CacheKeys = {
  clubs: (placeId: string) => `${P}:clubs:${placeId}`,
  courts: (clubId: number) => `${P}:courts:${clubId}`,
  slots: (clubId: number, courtId: number, date: string) =>
    `${P}:slots:${clubId}:${courtId}:${date}`,

  idxPlaceClubs: (placeId: string) => `${P}:idx:place-clubs:${placeId}`,
  idxClubCourts: (clubId: number) => `${P}:idx:club-courts:${clubId}`,
  idxCourtDates: (clubId: number, courtId: number) =>
    `${P}:idx:court-dates:${clubId}:${courtId}`,
  idxClubPlaces: (clubId: number) => `${P}:idx:club-places:${clubId}`,
  idxPlaces: () => `${P}:idx:places`,

  slotsPrefix: (clubId: number, courtId: number) =>
    `${P}:slots:${clubId}:${courtId}:`,
} as const;

export function toDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}
