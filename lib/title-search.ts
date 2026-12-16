// Titelsuche (?q=) für Board, Kalender, Nach Cutter und Nach Clients
export function searchQuery(params: Record<string, string | string[] | undefined>) {
  return typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
}

export function titleMatches(title: string, q: string) {
  return !q || title.toLocaleLowerCase("de").includes(q.toLocaleLowerCase("de"));
}
