import { createHash } from 'node:crypto';

export interface EmbeddedResourceLocationHint {
  origin: 'canonical-path-annotation';
  confidence: 'candidate';
  scope: 'embedded-resource';
  identityHashContract: 'sha256(resourceType/id)';
  resourceType: string;
  resourceIdentitySha256: string;
  elementPath: string;
}

const locationPattern = /^[A-Za-z][A-Za-z0-9_.:[\]*()+|-]{0,2047}$/;
const referencePattern = /^([A-Z][A-Za-z0-9]{0,63})\/([A-Za-z0-9.-]{1,64})$/;

/** An annotation locates a candidate child, never its owning document or scenario. */
export function inspectCorrectionLocation(value: unknown) {
  if (typeof value !== 'string' || value.length > 8192) return { path: null, embeddedResourceHints: [] as EmbeddedResourceLocationHint[],
    annotationCoverage: 'unavailable' as const, unparsedResourceAnnotations: 0 };
  const annotations = [...value.matchAll(/\/\*([\s\S]*?)\*\//g)];
  const normalized = value.replace(/\/\*[\s\S]*?\*\//g, '');
  if (!locationPattern.test(normalized)) return { path: null, embeddedResourceHints: [] as EmbeddedResourceLocationHint[],
    annotationCoverage: 'unavailable' as const, unparsedResourceAnnotations: annotations.length };
  const hints = new Map<string, EmbeddedResourceLocationHint>(); let unparsed = 0;
  for (const [index, annotation] of annotations.entries()) {
    const reference = referencePattern.exec(annotation[1]);
    const elementPath = value.slice(0, annotation.index).replace(/\/\*[\s\S]*?\*\//g, '');
    if (index >= 16 || !reference || !/(?:\.resource|\.contained\[\d+\])$/.test(elementPath)) { unparsed++; continue; }
    const resourceType = reference[1]; const resourceIdentitySha256 = createHash('sha256').update(`${resourceType}/${reference[2]}`).digest('hex');
    hints.set(`${elementPath}:${resourceIdentitySha256}`, { origin: 'canonical-path-annotation', confidence: 'candidate', scope: 'embedded-resource',
      identityHashContract: 'sha256(resourceType/id)', resourceType, resourceIdentitySha256, elementPath });
  }
  return { path: normalized, embeddedResourceHints: [...hints.values()],
    annotationCoverage: annotations.length === 0 ? 'none' as const : unparsed ? 'partial-syntactic' as const : 'complete-syntactic' as const,
    unparsedResourceAnnotations: unparsed };
}
