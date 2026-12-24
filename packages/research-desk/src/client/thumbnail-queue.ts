/** Deterministic priority order for page thumbnails: current page, neighbours, then outward. */
export function orderThumbnailPages(
  totalPages: number,
  focusPage: number,
  loaded: ReadonlySet<number>,
  skipped: ReadonlySet<number> = new Set(),
): number[] {
  const focus = Math.min(Math.max(1, focusPage), Math.max(1, totalPages))
  const pages: number[] = []
  for (let page = 1; page <= totalPages; page += 1) {
    if (loaded.has(page) || skipped.has(page)) continue
    pages.push(page)
  }
  return pages.sort((a, b) => {
    const distance = Math.abs(a - focus) - Math.abs(b - focus)
    if (distance !== 0) return distance
    // At an equal distance prefer the following page so a downward read
    // shows the next page before the previous one.
    const direction = (a >= focus ? 0 : 1) - (b >= focus ? 0 : 1)
    return direction !== 0 ? direction : a - b
  })
}

/** Keep a bounded window around the current page and release distant bitmap strings. */
export function retainThumbnailsNear(
  thumbnails: Readonly<Record<number, string>>,
  focusPage: number,
  limit = 24,
): Record<number, string> {
  const entries = Object.entries(thumbnails).map(([key, value]) => ({
    page: Number(key),
    value,
  }))
  entries.sort((a, b) => {
    const distance = Math.abs(a.page - focusPage) - Math.abs(b.page - focusPage)
    return distance !== 0 ? distance : a.page - b.page
  })
  return Object.fromEntries(
    entries.slice(0, Math.max(0, limit)).map((entry) => [entry.page, entry.value]),
  )
}
