/**
 * Image URL normalisation.
 *
 * A selector can match the right element and still yield an unusable URL. Pages
 * routinely express image sources as:
 *
 *   /content/dam/example/image.jpg     relative to the site root
 *   ../img/product.jpg                 relative to the current path
 *   //cdn.example.com/image.jpg        protocol-relative
 *   data:image/gif;base64,R0lGOD...    a 1x1 spacer standing in for a lazy image
 *
 * None of these were resolved against the page they came from, so they were
 * stored and rendered as-is and the product showed a broken image.
 */

/**
 * Fragments that identify a stand-in rather than a product image. Matched
 * against the lowercased URL path.
 *
 * `placeholder` alone was the previous test, which missed every other spelling
 * a CDN uses for the same thing.
 *
 * Only fragments that cannot occur in a real product slug belong here. Anything
 * shaped like a bare filename -- `empty.gif`, `grey.png` -- goes in
 * `SPACER_FILENAME_STEMS` instead; see the note there.
 */
const PLACEHOLDER_MARKERS = [
  'placeholder',
  'no-image',
  'noimage',
  'no_image',
  'image-not-available',
  'image-missing',
  'image_missing',
  'notfound',
  'not-found',
  'default-product',
  'dummy',
];

/**
 * `noimg`, `no-img` and `no_img` as a word of their own.
 *
 * As plain substrings they match inside real product names: `domino-img-1.jpg`,
 * `casino-img2.jpg` and `kimono_img_3.jpg` all contain one.
 */
const NO_IMG_MARKER = /(?<![a-z0-9])no[-_]?img(?![a-z])/;

/**
 * Spacer and empty stand-in images, matched against the *whole filename*
 * rather than as a substring of the path (#389).
 *
 * The substring form is unsafe for this family, and was already wrong for
 * `grey.gif` before these were added. Colour is part of the filename on a large
 * share of retail product images, so `grey.png` as a substring rejects
 * `/media/catalog/sofa-3-seater-grey.png`, and `gray.png` rejects
 * `/media/catalog/nike-air-max-gray.png` -- real product shots, discarded in
 * favour of whatever lower-priority candidate came next. Both were verified to
 * match before this was changed.
 *
 * A spacer, by contrast, is never named after the product: it is the entire
 * filename (`/images/empty.gif`), because it is one file reused site-wide. So
 * requiring the whole basename to be made of spacer words separates the two --
 * `/assets/blank.gif` still matches, `/p/crystal-clear.png` no longer does.
 *
 * Matching the basename also accepts Cloudinary URLs that carry a spacer as a
 * mid-path fallback segment, `/d_transparent.gif/`. Every Logitech image does.
 *
 * `empty` is the Salesforce Commerce Cloud / Demandware default and the case
 * that prompted this (#389); `shim` and `clear` are the other common names for
 * the same 1x1 transparent GIF.
 */
const SPACER_FILENAME_STEMS = [
  'blank',
  'spacer',
  'transparent',
  'empty',
  'shim',
  'clear',
  'grey',
  'gray',
  'pixel',
  '1x1',
];

/**
 * Spacers are also named with two of these words together: `1x1.trans.gif`
 * (WordPress Lazy Load), `transparent-pixel.gif`, `lazy_blank.gif`. Such a name
 * is a spacer only when *every* word in it is listed here, so
 * `transparent-tape-50m.jpg` is still a product.
 *
 * The colour words are left out on purpose: `pixel-grey.png` is a phone.
 */
const SPACER_COMPOUND_WORDS = ['blank', 'spacer', 'transparent', 'empty', 'shim', 'pixel', '1x1'];

/** Words that appear in a compound spacer name but do not make one alone. */
const SPACER_QUALIFIERS = ['trans', 'lazy'];

function isSpacerStem(stem: string): boolean {
  if (SPACER_FILENAME_STEMS.includes(stem)) return true;

  const words = stem.split(/[-_.]+/).filter(Boolean);
  return (
    words.some((word) => SPACER_COMPOUND_WORDS.includes(word)) &&
    words.every((word) => SPACER_COMPOUND_WORDS.includes(word) || SPACER_QUALIFIERS.includes(word))
  );
}

/** Extensions a spacer is actually served with. */
const SPACER_EXTENSIONS = ['gif', 'png', 'svg', 'webp', 'jpg', 'jpeg'];

function hasSpacerFilename(path: string): boolean {
  // Strip any query or fragment: a relative URL is matched as a whole string,
  // so `/img/empty.gif?v=2` still has to reduce to `empty.gif`.
  const basename = path
    .slice(path.lastIndexOf('/') + 1)
    .split('?')[0]
    .split('#')[0];
  if (!basename) return false;

  const dot = basename.lastIndexOf('.');
  if (dot <= 0) return false;

  const stem = basename.slice(0, dot);
  const ext = basename.slice(dot + 1);
  return SPACER_EXTENSIONS.includes(ext) && isSpacerStem(stem);
}

/**
 * Loading indicators are identified by the *name of the file*, not by a
 * substring of the path. A substring test rejects real products: a price
 * tracker legitimately tracks a "fidget-spinner.jpg", a
 * "top-loading-washer-01.jpg" and a "front-loader-dryer.webp", and all three
 * contain one of these words. A spinner shipped as UI, by contrast, is named
 * for what it is -- loading.svg, spinner-2x.png, loader.gif -- so requiring
 * the basename to *begin* with the word separates the two cleanly.
 */
const LOADING_FILENAME_WORDS = ['loading', 'spinner', 'loader', 'preloader', 'ajax-loader', 'ajaxloader'];

function hasLoadingIndicatorFilename(path: string): boolean {
  const basename = path.slice(path.lastIndexOf('/') + 1);
  if (!basename) return false;

  return LOADING_FILENAME_WORDS.some((word) => {
    if (!basename.startsWith(word)) return false;
    const next = basename.charAt(word.length);
    // End of name, an extension, or a size/variant suffix such as -2x or _large.
    return next === '' || next === '.' || next === '-' || next === '_' || next === '@';
  });
}

/** Schemes that can never be fetched by a browser rendering the dashboard. */
const UNUSABLE_SCHEMES = ['javascript:', 'about:', 'blob:', 'file:'];

export function isPlaceholderImageUrl(url: string): boolean {
  const lowered = url.toLowerCase();

  // A data: URI is almost always the transparent spacer a lazy-loading script
  // swaps out. Keep a genuinely large inline image, which is occasionally the
  // real product shot on a small shop.
  if (lowered.startsWith('data:')) return lowered.length < 1000;

  let path = lowered;
  try {
    path = new URL(lowered).pathname;
  } catch {
    // Not absolute yet; match against the whole string.
  }

  if (hasLoadingIndicatorFilename(path)) return true;
  if (hasSpacerFilename(path)) return true;
  if (NO_IMG_MARKER.test(path)) return true;

  return PLACEHOLDER_MARKERS.some((marker) => path.includes(marker));
}

/**
 * Resolve a raw image value against the page it was scraped from.
 *
 * Returns null when the value cannot become something fetchable. A trailing
 * slash is deliberately *not* a rejection: several CDNs serve images from a
 * directory-style endpoint, and rejecting those threw away working images.
 */
/**
 * Single-token CDN image transformation parameters (e.g. from fragmented srcsets
 * or malformed extraction) that must not resolve as relative URL paths (issue #262).
 */
const CDN_TRANSFORM_FRAGMENT = /^(c_[a-z0-9_-]+|w_\d+|h_\d+|ar_\d+:\d+|q_[a-z0-9]+|f_[a-z0-9]+|dpr_[\d.]+)$/i;

export function resolveImageUrl(rawValue: string, pageUrl?: string | null): string | null {
  const value = rawValue?.trim();
  if (!value) return null;

  if (CDN_TRANSFORM_FRAGMENT.test(value)) {
    return null;
  }

  if (UNUSABLE_SCHEMES.some((scheme) => value.toLowerCase().startsWith(scheme))) {
    return null;
  }

  // Inline images are already self-contained; there is nothing to resolve.
  if (value.toLowerCase().startsWith('data:')) {
    return isPlaceholderImageUrl(value) ? null : value;
  }

  let resolved: URL;
  try {
    if (pageUrl) {
      // Handles absolute, root-relative, path-relative and protocol-relative in
      // one step: the URL constructor inherits scheme and host from the base.
      resolved = new URL(value, pageUrl);
    } else {
      // Without a page to resolve against, only an absolute URL is usable. A
      // protocol-relative one can still be rescued by assuming https.
      resolved = value.startsWith('//') ? new URL(`https:${value}`) : new URL(value);
    }
  } catch {
    return null;
  }

  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
  if (!resolved.hostname) return null;

  // A page served over https resolving a protocol-relative URL correctly yields
  // https. A page served over http would yield http for the same input, which a
  // browser on an https dashboard then blocks as mixed content. Prefer https for
  // the image regardless of how the page itself was fetched.
  if (resolved.protocol === 'http:' && value.startsWith('//')) {
    resolved.protocol = 'https:';
  }

  if (isPlaceholderImageUrl(resolved.href)) return null;

  return resolved.href;
}
