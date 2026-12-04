import type { PdfSourceSnapshot } from "../pdf/source.js";

export type SourceReferenceContract =
  | { version: "legacy_internal_v1" }
  | { version: "source_alias_v1"; snapshotId: string; aliases: Record<string, string> };

export function sourceAliasContract(snapshot: PdfSourceSnapshot): SourceReferenceContract & { version: "source_alias_v1" } {
  const aliases: Record<string, string> = {};
  for (const item of snapshot.items) {
    const alias = `p${item.page}_i${item.index}`;
    if (Object.hasOwn(aliases, alias)) throw new Error("SOURCE_ALIAS_COLLISION");
    aliases[alias] = item.sourceId;
  }
  return { version: "source_alias_v1", snapshotId: snapshot.snapshotId, aliases };
}

export function validateAliasContract(snapshot: PdfSourceSnapshot, contract: SourceReferenceContract) {
  if (contract.version === "legacy_internal_v1") return;
  const expected = sourceAliasContract(snapshot);
  if (contract.snapshotId !== expected.snapshotId || Object.keys(contract.aliases).length !== Object.keys(expected.aliases).length ||
      Object.entries(expected.aliases).some(([key, value]) => contract.aliases[key] !== value)) throw new Error("SOURCE_ALIAS_MAP_INVALID");
}

/** Map only source-ID values, including arrays in rows/hints; never rewrite source text or quotes. */
export function aliasSourcePayload<T>(payload: T, contract: ReturnType<typeof sourceAliasContract>): T {
  const reverse = new Map(Object.entries(contract.aliases).map(([alias, id]) => [id, alias]));
  function visit(value: unknown, key?: string): unknown {
    if (typeof value === "string" && (key === "sourceId" || key === "sourceIds")) {
      const alias = reverse.get(value);
      if (!alias) throw new Error("SOURCE_ALIAS_MAP_INVALID");
      return alias;
    }
    if (Array.isArray(value)) return value.map(item => visit(item, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, visit(v,k)]));
    return value;
  }
  return visit(payload) as T;
}
