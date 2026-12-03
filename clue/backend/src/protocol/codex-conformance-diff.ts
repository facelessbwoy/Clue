/**
 * Order-insensitive structural diff between a CLUE contract shape and a generated
 * Codex JSON Schema shape.
 *
 * Paths are JSON-pointer-like and start at `#`. Object members are compared by name, so
 * property order never matters. Union variants are compared as sets unless the mapping
 * declares the order significant (the pinned `JSONRPCMessage` untagged enum).
 *
 * This module is backend-internal and is not exported from `@clue/backend`.
 */

import {
  canonicalJson,
  canonicalShapeKey,
  type AdditionalPropertiesShape,
  type ObjectPropertyShape,
  type ProtocolShape,
} from './codex-conformance-shape.js';

export type DifferenceKind =
  | 'type-changed'
  | 'required-changed'
  | 'default-changed'
  | 'property-unmodeled'
  | 'property-extra'
  | 'enum-value-added'
  | 'enum-value-removed'
  | 'additional-properties-changed'
  | 'variant-added'
  | 'variant-removed'
  | 'variant-order-changed';

export interface ShapeDifference {
  readonly path: string;
  readonly kind: DifferenceKind;
  /** Short description of the CLUE contract side. */
  readonly contract: string;
  /** Short description of the generated schema side. */
  readonly generated: string;
}

export interface DiffOptions {
  readonly variantOrder?: 'significant' | 'insensitive' | undefined;
}

export function escapePathSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function joinPath(base: string, segment: string): string {
  return `${base}/${escapePathSegment(segment)}`;
}

function describeProperty(property: ObjectPropertyShape): string {
  const optional = property.required ? '' : '?';
  const defaultText = property.defaultValue === undefined ? '' : ` = ${property.defaultValue}`;
  return `${optional}${canonicalShapeKey(property.shape)}${defaultText}`;
}

function describeAdditional(additional: AdditionalPropertiesShape): string {
  return typeof additional === 'string' ? additional : canonicalShapeKey(additional);
}

function isPlainObjectShape(shape: ProtocolShape): shape is Extract<ProtocolShape, { kind: 'object' }> {
  return shape.kind === 'object';
}

function variantLabel(shape: ProtocolShape): string {
  if (isPlainObjectShape(shape)) {
    const discriminators = Object.entries(shape.properties)
      .filter(([, property]) => property.shape.kind === 'literal')
      .map(([name, property]) => `${name}=${canonicalShapeKey(property.shape)}`);
    if (discriminators.length > 0) {
      return discriminators.join(',');
    }
    const names = Object.keys(shape.properties);
    return names.length === 1 ? names[0]! : 'object';
  }
  if (shape.kind === 'enum') {
    return `enum(${shape.values.map((value) => canonicalJson(value)).join('|')})`;
  }
  if (shape.kind === 'literal') {
    return canonicalShapeKey(shape);
  }
  return shape.kind;
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  const union = new Set([...left, ...right]);
  if (union.size === 0) {
    return 0.5;
  }
  let intersection = 0;
  for (const value of left) {
    if (right.has(value)) {
      intersection += 1;
    }
  }
  return intersection / union.size;
}

/** A 0..1 similarity used only to pair changed union variants for nested diagnostics. */
function shapeSimilarity(left: ProtocolShape, right: ProtocolShape): number {
  if (left.kind !== right.kind) {
    return 0;
  }
  switch (left.kind) {
    case 'object': {
      if (right.kind !== 'object') {
        return 0;
      }
      const leftNames = new Set(Object.keys(left.properties));
      const rightNames = new Set(Object.keys(right.properties));
      let score = jaccard(leftNames, rightNames);
      for (const [name, property] of Object.entries(left.properties)) {
        const other = right.properties[name];
        if (
          property.shape.kind === 'literal' &&
          other?.shape.kind === 'literal' &&
          canonicalJson(property.shape.value) === canonicalJson(other.shape.value)
        ) {
          score += 0.25;
          break;
        }
      }
      return score;
    }
    case 'enum':
      return right.kind === 'enum'
        ? jaccard(
            new Set(left.values.map((value) => canonicalJson(value))),
            new Set(right.values.map((value) => canonicalJson(value)))
          )
        : 0;
    case 'literal':
      return right.kind === 'literal' &&
        canonicalJson(left.value) === canonicalJson(right.value)
        ? 1
        : 0;
    default:
      return 0.5;
  }
}

function countKeys(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function diffUnion(
  path: string,
  contract: Extract<ProtocolShape, { kind: 'union' }>,
  generated: Extract<ProtocolShape, { kind: 'union' }>,
  options: DiffOptions,
  out: ShapeDifference[]
): void {
  const contractKeys = contract.variants.map((variant) => canonicalShapeKey(variant));
  const generatedKeys = generated.variants.map((variant) => canonicalShapeKey(variant));
  const generatedRemaining = countKeys(generatedKeys);
  const contractRemaining = countKeys(contractKeys);

  const unmatchedContract: ProtocolShape[] = [];
  const contractMatchedKeys: string[] = [];
  contract.variants.forEach((variant, index) => {
    const key = contractKeys[index]!;
    const available = generatedRemaining.get(key) ?? 0;
    if (available > 0) {
      generatedRemaining.set(key, available - 1);
      contractMatchedKeys.push(key);
    } else {
      unmatchedContract.push(variant);
    }
  });

  const unmatchedGenerated: ProtocolShape[] = [];
  const generatedMatchedKeys: string[] = [];
  generated.variants.forEach((variant, index) => {
    const key = generatedKeys[index]!;
    const available = contractRemaining.get(key) ?? 0;
    if (available > 0) {
      contractRemaining.set(key, available - 1);
      generatedMatchedKeys.push(key);
    } else {
      unmatchedGenerated.push(variant);
    }
  });

  // Pair changed variants by similarity so nested differences are reported precisely.
  const candidates: Array<{ score: number; contractIndex: number; generatedIndex: number }> = [];
  unmatchedContract.forEach((contractVariant, contractIndex) => {
    unmatchedGenerated.forEach((generatedVariant, generatedIndex) => {
      const score = shapeSimilarity(contractVariant, generatedVariant);
      if (score > 0) {
        candidates.push({ score, contractIndex, generatedIndex });
      }
    });
  });
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.contractIndex - b.contractIndex ||
      a.generatedIndex - b.generatedIndex
  );

  const pairedContract = new Set<number>();
  const pairedGenerated = new Set<number>();
  const pairs: Array<{ contract: ProtocolShape; generated: ProtocolShape }> = [];
  for (const candidate of candidates) {
    if (
      pairedContract.has(candidate.contractIndex) ||
      pairedGenerated.has(candidate.generatedIndex)
    ) {
      continue;
    }
    pairedContract.add(candidate.contractIndex);
    pairedGenerated.add(candidate.generatedIndex);
    pairs.push({
      contract: unmatchedContract[candidate.contractIndex]!,
      generated: unmatchedGenerated[candidate.generatedIndex]!,
    });
  }

  const labelCounts = new Map<string, number>();
  for (const pair of pairs) {
    const label = variantLabel(pair.contract);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const labelSeen = new Map<string, number>();
  for (const pair of pairs) {
    const baseLabel = variantLabel(pair.contract);
    const occurrence = (labelSeen.get(baseLabel) ?? 0) + 1;
    labelSeen.set(baseLabel, occurrence);
    const label = (labelCounts.get(baseLabel) ?? 0) > 1 ? `${baseLabel}#${occurrence}` : baseLabel;
    diffShapes(joinPath(path, `(${label})`), pair.contract, pair.generated, options, out);
  }

  unmatchedContract.forEach((variant, index) => {
    if (!pairedContract.has(index)) {
      out.push({
        path,
        kind: 'variant-removed',
        contract: canonicalShapeKey(variant),
        generated: '(absent)',
      });
    }
  });
  unmatchedGenerated.forEach((variant, index) => {
    if (!pairedGenerated.has(index)) {
      out.push({
        path,
        kind: 'variant-added',
        contract: '(absent)',
        generated: canonicalShapeKey(variant),
      });
    }
  });

  if (
    options.variantOrder === 'significant' &&
    contractMatchedKeys.join('|') !== generatedMatchedKeys.join('|')
  ) {
    out.push({
      path,
      kind: 'variant-order-changed',
      contract: contractKeys.join(' | '),
      generated: generatedKeys.join(' | '),
    });
  }
}

function diffObject(
  path: string,
  contract: Extract<ProtocolShape, { kind: 'object' }>,
  generated: Extract<ProtocolShape, { kind: 'object' }>,
  options: DiffOptions,
  out: ShapeDifference[]
): void {
  const names = [...new Set([...Object.keys(contract.properties), ...Object.keys(generated.properties)])].sort();
  for (const name of names) {
    const contractProperty = contract.properties[name];
    const generatedProperty = generated.properties[name];
    const propertyPath = joinPath(path, name);
    if (contractProperty !== undefined && generatedProperty === undefined) {
      out.push({
        path: propertyPath,
        kind: 'property-extra',
        contract: describeProperty(contractProperty),
        generated: '(absent)',
      });
      continue;
    }
    if (contractProperty === undefined && generatedProperty !== undefined) {
      out.push({
        path: propertyPath,
        kind: 'property-unmodeled',
        contract: '(not modeled)',
        generated: describeProperty(generatedProperty),
      });
      continue;
    }
    if (contractProperty === undefined || generatedProperty === undefined) {
      continue;
    }
    if (contractProperty.required !== generatedProperty.required) {
      out.push({
        path: propertyPath,
        kind: 'required-changed',
        contract: contractProperty.required ? 'required' : 'optional',
        generated: generatedProperty.required ? 'required' : 'optional',
      });
    }
    if (contractProperty.defaultValue !== generatedProperty.defaultValue) {
      out.push({
        path: propertyPath,
        kind: 'default-changed',
        contract: contractProperty.defaultValue ?? '(none)',
        generated: generatedProperty.defaultValue ?? '(none)',
      });
    }
    diffShapes(propertyPath, contractProperty.shape, generatedProperty.shape, options, out);
  }

  const contractAdditional = contract.additionalProperties;
  const generatedAdditional = generated.additionalProperties;
  if (typeof contractAdditional === 'string' || typeof generatedAdditional === 'string') {
    if (describeAdditional(contractAdditional) !== describeAdditional(generatedAdditional)) {
      out.push({
        path,
        kind: 'additional-properties-changed',
        contract: describeAdditional(contractAdditional),
        generated: describeAdditional(generatedAdditional),
      });
    }
  } else {
    diffShapes(
      joinPath(path, 'additionalProperties'),
      contractAdditional,
      generatedAdditional,
      options,
      out
    );
  }
}

function diffShapes(
  path: string,
  contract: ProtocolShape,
  generated: ProtocolShape,
  options: DiffOptions,
  out: ShapeDifference[]
): void {
  if (contract.kind === 'any' && generated.kind === 'any') {
    return;
  }
  if (contract.kind !== generated.kind) {
    out.push({
      path,
      kind: 'type-changed',
      contract: canonicalShapeKey(contract),
      generated: canonicalShapeKey(generated),
    });
    return;
  }

  switch (contract.kind) {
    case 'any':
    case 'null':
    case 'boolean':
    case 'string':
      return;
    case 'number':
      if (generated.kind === 'number' && contract.integer !== generated.integer) {
        out.push({
          path,
          kind: 'type-changed',
          contract: canonicalShapeKey(contract),
          generated: canonicalShapeKey(generated),
        });
      }
      return;
    case 'literal':
      if (
        generated.kind === 'literal' &&
        canonicalJson(contract.value) !== canonicalJson(generated.value)
      ) {
        out.push({
          path,
          kind: 'type-changed',
          contract: canonicalShapeKey(contract),
          generated: canonicalShapeKey(generated),
        });
      }
      return;
    case 'enum': {
      if (generated.kind !== 'enum') {
        return;
      }
      const contractValues = new Set(contract.values.map((value) => canonicalJson(value)));
      const generatedValues = new Set(generated.values.map((value) => canonicalJson(value)));
      for (const value of generated.values) {
        if (!contractValues.has(canonicalJson(value))) {
          out.push({
            path,
            kind: 'enum-value-added',
            contract: '(not accepted)',
            generated: canonicalJson(value),
          });
        }
      }
      for (const value of contract.values) {
        if (!generatedValues.has(canonicalJson(value))) {
          out.push({
            path,
            kind: 'enum-value-removed',
            contract: canonicalJson(value),
            generated: '(absent)',
          });
        }
      }
      return;
    }
    case 'array':
      if (generated.kind === 'array') {
        diffShapes(joinPath(path, 'items'), contract.items, generated.items, options, out);
      }
      return;
    case 'object':
      if (generated.kind === 'object') {
        diffObject(path, contract, generated, options, out);
      }
      return;
    case 'union':
      if (generated.kind === 'union') {
        diffUnion(path, contract, generated, options, out);
      }
      return;
  }
}

/** Returns every structural difference between the CLUE contract shape and the generated shape. */
export function diffProtocolShapes(
  contract: ProtocolShape,
  generated: ProtocolShape,
  options: DiffOptions = {}
): ShapeDifference[] {
  const differences: ShapeDifference[] = [];
  diffShapes('#', contract, generated, options, differences);
  return differences;
}
