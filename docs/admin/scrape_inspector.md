# Scrape Inspector

The Scrape Inspector (user menu → **Debug**, `/admin/debug`) shows what PriceStalker reads from a product page, which selector decided it, and why the others did not. You can try a fix on the fetched page before you save it. It must be switched on with **Enable Admin Debug Page** under **Admin → System**.

## Inspecting a page

Enter a product URL, or the ID of a tracked product. An ID also uses the option (size, colour, storage) that product tracks.

**Fetch Options** changes how the page is fetched, for this test only: the scrape engine, the User-Agent and the proxies. **Plain HTTP only** sends one request and falls back to nothing, which shows what the shop answers to a simple request.

Like any other scrape, an inspection of a retailer with AI auto-mapping can teach PriceStalker new selectors. Trying selectors afterwards does not.

If the retailer has a [price source](price_sources.md), an inspection asks it only for the last known price, which spends no credits. It appears among the candidates as `price-source`.

## Reading the selector table

| Status | Meaning |
| :--- | :--- |
| Winner | This selector's match became the result |
| Matched | It found a usable value, but another one won |
| Parse Failed | It found something that is not a price, or not a known stock phrase |
| Pruned | It matches the page, but the denoiser removed the element first. The reason names the exclusion selector |
| No Match | Nothing on the page matches |
| Invalid | It cannot be run, or takes too long |

The retailer's own selectors come first. Global defaults that found nothing are hidden until you ask for them. One invalid exclusion selector stops all exclusions, and the table says so.

## Trying and saving a change

**Test** runs one selector. **Add & Re-test**, **Use** and **Remove** change a draft and repeat the extraction on the page that was already fetched, without any request to the shop or an AI provider. The page is kept for 30 minutes.

**Save to Retailer Config** writes only the lists you changed. If such a list changed in the meantime, for example because a check learned a selector, nothing is saved. Your changes are moved onto the current version, and you can check them and save again. A retailer that is switched off is not changed.

The scrape engine, proxies and User-Agent are saved under **Admin → Retailers**, and AI extraction is tested under **Admin → AI**.

## Raw HTML

**Open raw HTML** shows the page as it was fetched. Click an element to get a selector for it. The page's own scripts do not run there.
