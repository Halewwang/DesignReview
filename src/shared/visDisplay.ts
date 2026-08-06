export type VisDisplaySection = {
  id: string;
  title?: string;
  ruleType?: string;
  content?: string;
};

export function filterVisSections<T extends VisDisplaySection>(sections: T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return sections;

  return sections.filter((section) => [section.title, section.ruleType, section.content]
    .some((value) => String(value ?? "").toLocaleLowerCase().includes(needle)));
}
