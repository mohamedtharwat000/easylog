import { LanguageAdapter } from "./types";

/**
 * Resolves documents to injected language adapters by LSP language id first
 * and by file extension second. Unknown documents resolve to null and are left
 * alone by the server.
 */
export class LanguageRegistry {
  private readonly adapters: readonly LanguageAdapter[];
  private readonly byLanguageId = new Map<string, LanguageAdapter>();
  private readonly byExtension: Array<{ extension: string; adapter: LanguageAdapter }> = [];

  constructor(adapters: readonly LanguageAdapter[]) {
    this.adapters = [...adapters];
    for (const adapter of this.adapters) {
      for (const languageId of adapter.languageIds) {
        const key = languageId.toLowerCase();
        if (this.byLanguageId.has(key)) {
          throw new Error(`Duplicate language id in registry: ${languageId}`);
        }
        this.byLanguageId.set(key, adapter);
      }
      for (const extension of adapter.extensions) {
        this.byExtension.push({ extension: extension.toLowerCase(), adapter });
      }
    }
    // Prefer the most specific suffix (e.g. `.pyw` before `.py` if both existed).
    this.byExtension.sort((a, b) => b.extension.length - a.extension.length);
  }

  all(): readonly LanguageAdapter[] {
    return this.adapters;
  }

  forLanguageId(languageId: unknown): LanguageAdapter | null {
    return this.byLanguageId.get(String(languageId || "").toLowerCase()) || null;
  }

  forExtension(filename: unknown): LanguageAdapter | null {
    const lower = String(filename || "").toLowerCase();
    for (const entry of this.byExtension) {
      if (lower.endsWith(entry.extension)) return entry.adapter;
    }
    return null;
  }

  forDocument(languageId: unknown, filename: unknown): LanguageAdapter | null {
    return this.forLanguageId(languageId) || this.forExtension(filename);
  }
}
