import { describe, it, expect } from 'vitest';
import { resolveImageUrl, isPlaceholderImageUrl } from '../../src/services/scraper/metadata/image-url';
import { sanitizeProductImage } from '../../src/services/domain/product/utils/metadata';

const PAGE = 'https://shop.example.com/catalog/widgets/blue-widget';

describe('resolveImageUrl', () => {
  describe('resolves against the page it was scraped from', () => {
    it('resolves a root-relative path', () => {
      expect(resolveImageUrl('/content/dam/example/image.jpg', PAGE)).toBe(
        'https://shop.example.com/content/dam/example/image.jpg'
      );
    });

    it('resolves a path-relative value against the current directory', () => {
      expect(resolveImageUrl('../img/product.jpg', PAGE)).toBe(
        'https://shop.example.com/catalog/img/product.jpg'
      );
    });

    it('normalizes a protocol-relative URL', () => {
      expect(resolveImageUrl('//cdn.example.com/image.jpg', PAGE)).toBe(
        'https://cdn.example.com/image.jpg'
      );
    });

    it('leaves an absolute URL alone', () => {
      expect(resolveImageUrl('https://cdn.example.com/a.jpg', PAGE)).toBe(
        'https://cdn.example.com/a.jpg'
      );
    });

    it('upgrades a protocol-relative URL to https even from an http page', () => {
      // The dashboard is usually served over https; an http image is blocked
      // there as mixed content and shows as broken.
      expect(resolveImageUrl('//cdn.example.com/a.jpg', 'http://shop.example.com/p')).toBe(
        'https://cdn.example.com/a.jpg'
      );
    });
  });

  describe('accepts URLs that are valid but unusual', () => {
    it('keeps a dynamic endpoint ending in a slash', () => {
      // Several CDNs serve images from a directory-style endpoint. Rejecting
      // these threw away working images.
      expect(resolveImageUrl('https://cdn.example.com/img/12345/', PAGE)).toBe(
        'https://cdn.example.com/img/12345/'
      );
    });

    it('keeps a query-string image endpoint', () => {
      expect(resolveImageUrl('/render?sku=99&w=800', PAGE)).toBe(
        'https://shop.example.com/render?sku=99&w=800'
      );
    });

    it('keeps a large inline image', () => {
      const big = `data:image/png;base64,${'A'.repeat(2000)}`;
      expect(resolveImageUrl(big, PAGE)).toBe(big);
    });
  });

  describe('rejects what cannot be displayed', () => {
    it('rejects an empty or whitespace value', () => {
      expect(resolveImageUrl('', PAGE)).toBeNull();
      expect(resolveImageUrl('   ', PAGE)).toBeNull();
    });

    it('rejects non-fetchable schemes', () => {
      expect(resolveImageUrl('javascript:void(0)', PAGE)).toBeNull();
      expect(resolveImageUrl('about:blank', PAGE)).toBeNull();
      expect(resolveImageUrl('file:///etc/hosts', PAGE)).toBeNull();
    });

    it('rejects a tiny inline spacer', () => {
      // The 1x1 transparent gif a lazy-loading script swaps out.
      expect(
        resolveImageUrl('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', PAGE)
      ).toBeNull();
    });

    it('rejects placeholder assets under several spellings', () => {
      for (const path of [
        '/img/placeholder.jpg',
        '/assets/no-image.png',
        '/static/noimage.jpg',
        '/i/image-not-available.webp',
        '/img/spacer.gif',
        '/img/1x1.png',
        '/media/default-product.jpg',
        '/static/loading.svg',
        '/assets/spinner.gif',
        '/images/loader.gif',
      ]) {
        expect(resolveImageUrl(path, PAGE), path).toBeNull();
      }
    });

    it('rejects a relative value when there is no page to resolve against', () => {
      expect(resolveImageUrl('/content/dam/image.jpg', null)).toBeNull();
    });

    it('rejects an unparseable value', () => {
      expect(resolveImageUrl('http://', PAGE)).toBeNull();
    });
  });

  it('does not treat a product whose name contains a marker as a placeholder', () => {
    // The marker check runs on the path, and only for known stand-in filenames.
    expect(isPlaceholderImageUrl('https://cdn.example.com/products/widget.jpg')).toBe(false);
  });
});

describe('sanitizeProductImage', () => {
  it('refuses to overwrite a stored image with an unresolvable value', () => {
    const stored = 'https://cdn.example.com/good.jpg';
    expect(sanitizeProductImage('/still/relative.jpg', stored)).toBeNull();
    expect(sanitizeProductImage('data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', stored)).toBeNull();
    expect(sanitizeProductImage('/img/placeholder.png', stored)).toBeNull();
  });

  it('still lets a genuinely new image replace a stale one', () => {
    // Retailers rotate CDN asset URLs; a stored URL that never refreshes 404s
    // forever once the old asset disappears.
    expect(
      sanitizeProductImage('https://cdn.example.com/new.jpg', 'https://cdn.example.com/old.jpg')
    ).toBe('https://cdn.example.com/new.jpg');
  });

  it('reports no change when the image is unchanged', () => {
    expect(
      sanitizeProductImage('https://cdn.example.com/same.jpg', 'https://cdn.example.com/same.jpg')
    ).toBeNull();
  });

  describe('loading indicators are matched by filename, not by substring', () => {
    // The markers were originally substrings of the whole path, which rejected
    // real products: a price tracker tracks fidget spinners and top-loading
    // washing machines, and both contain one of these words.
    it('rejects files actually named for a loading indicator', () => {
      expect(isPlaceholderImageUrl('https://x.test/static/loading.svg')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/assets/spinner.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/img/loader.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/assets/spinner-2x.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/assets/loading_large.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/js/ajax-loader.gif')).toBe(true);
    });

    it('keeps product photos whose names merely contain those words', () => {
      expect(isPlaceholderImageUrl('https://x.test/media/fidget-spinner.jpg')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/media/top-loading-washer-01.jpg')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/media/hand-spinner-blue.png')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/media/front-loader-dryer.webp')).toBe(false);
    });
  });
});

describe('spacer and empty stand-in images (#389)', () => {
  describe('rejects the lazy-load placeholders that were being stored as product images', () => {
    it('rejects the Demandware/SFCC empty.gif from the reported product', () => {
      // Verbatim from #389: ralphlauren.com.au stored this as `image_url`
      // because `og:image` did not resolve and the next candidate --
      // `.thumb-img img::attr(src)` -- returned the lazy-load placeholder.
      expect(
        isPlaceholderImageUrl(
          'https://www.ralphlauren.com.au/on/demandware.static/Sites-RalphLauren_AU-Site/-/default/dwa88d3a49/images/empty.gif'
        )
      ).toBe(true);
    });

    it('rejects every extension a spacer ships with', () => {
      expect(isPlaceholderImageUrl('https://x.test/i/empty.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/empty.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/empty.svg')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/empty.webp')).toBe(true);
    });

    it('rejects the other common names for the same 1x1 transparent GIF', () => {
      expect(isPlaceholderImageUrl('https://x.test/i/shim.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/shim.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/clear.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/clear.png')).toBe(true);
    });

    it('rejects format and US-spelling variants of the existing markers', () => {
      expect(isPlaceholderImageUrl('https://x.test/i/pixel.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/grey.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/gray.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/gray.png')).toBe(true);
    });

    it('still rejects the markers that were already covered', () => {
      expect(isPlaceholderImageUrl('https://x.test/i/blank.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/spacer.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/transparent.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/grey.gif')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/1x1.gif')).toBe(true);
    });

    it('rejects a spacer carrying a cache-busting query on a relative URL', () => {
      // A relative URL is matched as a whole string rather than via `new URL`,
      // so the query has to be stripped here or the basename never matches.
      expect(isPlaceholderImageUrl('/on/demandware.static/images/empty.gif?v=2')).toBe(true);
    });

    it.each(['1x1.trans.gif', 'transparent-pixel.gif', 'trans-pixel.gif', '1x1-pixel.gif', 'lazy_blank.gif'])(
      'rejects the compound spacer name %s',
      (name) => {
        expect(isPlaceholderImageUrl(`https://x.test/assets/${name}`)).toBe(true);
      }
    );

    it('rejects short-form and missing-image markers', () => {
      expect(isPlaceholderImageUrl('https://x.test/i/noimg.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/no-img-large.jpg')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/no_img.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/product_noimg.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/image-missing.png')).toBe(true);
      expect(isPlaceholderImageUrl('https://x.test/i/image_missing.png')).toBe(true);
    });
  });

  /*
   * The reason these are matched as whole filenames and not as substrings.
   * Colour is part of the filename on a large share of retail product images,
   * so a substring test on `grey.png`/`gray.png` discards real product shots.
   * Every case below matches the corresponding substring and must still be
   * accepted.
   */
  describe('accepts real product images whose filename ends in a spacer word', () => {
    it('accepts colour-variant product shots', () => {
      expect(isPlaceholderImageUrl('https://x.test/media/catalog/sofa-3-seater-grey.png')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/media/catalog/nike-air-max-gray.png')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/media/catalog/tee-light-gray.jpg')).toBe(false);
    });

    it('accepts products whose name contains a spacer word', () => {
      expect(isPlaceholderImageUrl('https://x.test/p/crystal-clear.png')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/p/empty-bottle.jpg')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/p/clear-phone-case.webp')).toBe(false);
      expect(isPlaceholderImageUrl('https://x.test/p/transparent-tape-50m.jpg')).toBe(false);
    });

    it.each(['pixel-grey.png', 'google-pixel.jpg', 'lazy-chair.jpg', 'empty-pixel-frame.png'])(
      'accepts %s, where only some of the words are spacer words',
      (name) => {
        expect(isPlaceholderImageUrl(`https://x.test/p/${name}`)).toBe(false);
      }
    );

    it.each(['domino-img-1.jpg', 'casino-img2.jpg', 'kimono_img_3.jpg', 'casinoimg.jpg'])(
      'accepts %s, where "no img" is only part of a word',
      (name) => {
        expect(isPlaceholderImageUrl(`https://x.test/p/${name}`)).toBe(false);
      }
    );

    it.each([
      // Verbatim from #389: `d_transparent.gif` is a Cloudinary fallback
      // transform in the middle of the path, not the file being served.
      'https://resource.logitech.com/c_fill,q_auto,f_auto,dpr_1.0/d_transparent.gif/content/dam/logitech/en/products/mice/m650/update-2025/gallery/rose-medium/m650-rose-medium-top-angle-gallery-1.png',
      'https://resource.logitech.com/w_800,c_lpad,ar_4:3,q_auto,f_auto,dpr_1.0/d_transparent.gif/content/dam/logitech/en/products/mice/m650/m650.png',
    ])('accepts a Logitech URL with a /d_transparent.gif/ segment: %s', (url) => {
      expect(isPlaceholderImageUrl(url)).toBe(false);
      expect(resolveImageUrl(url, PAGE)).toBe(url);
    });

    it('accepts a Demandware locale path, which contains /default/', () => {
      // `default-product` is a marker; a bare `/default/` path segment is not.
      expect(
        isPlaceholderImageUrl(
          'https://x.test/on/demandware.static/Sites-X/-/default/dwabc/images/large/shirt-01.jpg'
        )
      ).toBe(false);
    });
  });
});
