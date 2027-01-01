import { dogeSource } from './integrations/doge/source.ts';
import type { DataSource, SourceCatalog } from './query/nouns.ts';
import { buildCatalog } from './query/verbs.ts';

/** Statically registered Data Sources included in the unified govdata catalog (D9, D20, D34). */
export const defaultDataSources: readonly DataSource[] = [dogeSource];

const builtCatalog = buildCatalog(defaultDataSources);
if (!builtCatalog.ok) {
  throw new Error(`invalid static source catalog: ${builtCatalog.error.message}`);
}

/** Validated default Source Catalog shared by the unified CLI, MCP server, and library callers. */
export const defaultCatalog: SourceCatalog = builtCatalog.value;
