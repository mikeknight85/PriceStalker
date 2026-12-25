import { normalizeSchemaTypeToken } from './jsonld-utils';

/**
 * What a schema.org `priceType` / `validForMemberTier` says a price *is*.
 *
 * Shared by the JSON-LD and the HTML-microdata extractors so the two cannot
 * drift. They had drifted: JSON-LD classified `validForMemberTier` as a member
 * price, while microdata walked straight past `UnitPriceSpecification` to the
 * enclosing `Offer` and emitted every nested price as a standard
 * `schema-microdata` candidate (issue #377).
 *
 * The consequence is not a missing `memberPrice` field. A member price and a
 * struck-through RRP entering the standard-price pool compete in consensus
 * against the price the user would actually pay -- so a page advertising
 * "$179.99, $89.99 for members" could be tracked at either number depending on
 * which way the weights fell.
 */

/**
 * `priceType` values naming a loyalty or members-only price.
 *
 * `normalizeSchemaTypeToken` strips the schema.org URI prefix and lowercases
 * but does not remove spaces, so the spaced forms are listed too -- Harris
 * Scarfe publishes a bare `content="Member Price"` with no URI at all, which
 * is not a schema.org enumeration member but is what is actually on the page.
 */
export const MEMBER_PRICE_TYPES: ReadonlySet<string> = new Set([
  'memberprice',
  'member price',
  'tierbenefitloyaltyprice',
  'tierbenefit loyaltyprice',
  'loyaltyprice',
  'loyalty price',
]);

/** `priceType` values naming the pre-discount or recommended price. */
export const ORIGINAL_PRICE_TYPES: ReadonlySet<string> = new Set([
  'strikethroughprice',
  'listprice',
  'srp',
  'msrp',
]);

/** `priceType` values naming an active promotional price. */
export const SALE_PRICE_TYPES: ReadonlySet<string> = new Set([
  'saleprice',
]);

/** The classification of one price specification. `null` means "a plain price". */
export type SchemaPriceClass = 'member-price' | 'original-price' | 'deal-price' | null;

export interface SchemaPriceTypeInput {
  /** The raw `priceType`, however the page spells it. */
  priceType?: string | null;
  /** Whether a `validForMemberTier` is present, in any form. */
  hasMemberTier?: boolean;
}

export function formatSchemaToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  const hashIdx = trimmed.lastIndexOf('#');
  const slashIdx = trimmed.lastIndexOf('/');
  const idx = Math.max(hashIdx, slashIdx);
  const token = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  return token || null;
}

/**
 * Classifies a price specification.
 *
 * `validForMemberTier` wins over `priceType`. A specification carrying both --
 * Harris Scarfe's Friends price has `priceType="Member Price"` *and* a
 * `validForMemberTier` -- is a member price whatever else it claims, and the
 * membership requirement is the stronger statement: it is a price most visitors
 * cannot pay.
 */
export function classifySchemaPriceType(input: SchemaPriceTypeInput): SchemaPriceClass {
  if (input.hasMemberTier) return 'member-price';

  const token = typeof input.priceType === 'string'
    ? normalizeSchemaTypeToken(input.priceType)
    : '';
  if (!token) return null;

  if (MEMBER_PRICE_TYPES.has(token)) return 'member-price';
  if (ORIGINAL_PRICE_TYPES.has(token)) return 'original-price';
  if (SALE_PRICE_TYPES.has(token)) return 'deal-price';
  return null;
}
