export interface PresentationPosition {
  page: number;
  ended: boolean;
}

export function nextPresentationPosition(
  page: number,
  pages: number,
  ended: boolean,
): PresentationPosition {
  if (ended || pages <= 0) return { page, ended };
  if (page < pages) return { page: page + 1, ended: false };
  return { page: pages, ended: true };
}

export function previousPresentationPosition(
  page: number,
  pages: number,
  ended: boolean,
): PresentationPosition {
  if (pages <= 0) return { page, ended };
  if (ended) return { page: pages, ended: false };
  if (page > 1) return { page: page - 1, ended: false };
  return { page: 1, ended: false };
}
