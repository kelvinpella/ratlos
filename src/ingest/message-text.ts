export interface LocationLike {
  latitude: number;
  longitude: number;
  description?: string | null;
  url?: string | null;
}

export function locationText(location: LocationLike): string {
  const url =
    location.url?.trim() || `https://maps.google.com/?q=${location.latitude},${location.longitude}`;
  const description = location.description?.trim();
  return [description, url].filter(Boolean).join('\n');
}

/** Extracts a readable "Name: phone" line from raw vCard strings. */
export function vCardsText(vCards: readonly string[]): string {
  return vCards
    .map((card) => {
      const name = /^FN:(.*)$/im.exec(card)?.[1]?.trim();
      const phone = /^TEL[^:]*:(.*)$/im.exec(card)?.[1]?.trim();
      return [name, phone].filter(Boolean).join(': ');
    })
    .filter(Boolean)
    .join('\n');
}
