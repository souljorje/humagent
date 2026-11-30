import type { Plugin } from '@/plugin-api';
import { createElement } from '@/shared/dom';

export function pluginStyles(plugins: Iterable<Plugin>) {
  const sheets = new Map<string, CSSStyleSheet>();
  for (const { id, styles } of plugins) {
    if (!styles) continue;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    sheets.set(id, sheet);
  }
  return sheets;
}

export function previewContent(
  plugin: string,
  sheet: CSSStyleSheet | undefined,
  content: Node,
) {
  const host = createElement('span', { dataset: { humagentUi: '' } });
  const root = host.attachShadow({ mode: 'open' });
  if (sheet) root.adoptedStyleSheets = [sheet];
  const container = createElement('span', {
    dataset: { humagentPlugin: plugin },
  });
  container.append(content);
  root.append(container);
  return host;
}
