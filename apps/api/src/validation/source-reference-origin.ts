import type { SourceRef } from "./invoice-candidate.js";

export type ReferenceOrigin = { externalSourceId: string; quote: string; contract: "source_alias_v1" | "legacy_internal_v1" };
// Preserve wire provenance without changing the existing candidate schema. Persisted trace results
// contain this metadata; offline replay recreates it from the original response and saved contract.
const origins = new WeakMap<SourceRef, ReferenceOrigin>();
export function withReferenceOrigin(ref: SourceRef, origin: ReferenceOrigin) { origins.set(ref, origin); return ref; }
export function referenceOrigin(ref: SourceRef) { return origins.get(ref); }
