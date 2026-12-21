// Social video posts (TikTok, Instagram): the recipe usually lives in the
// post caption, not on a recipe page. We only read the caption text — we
// never download or transcribe the video.

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

export function detectSocialPlatform(hostname) {
  const h = (hostname || '').toLowerCase().replace(/^www\./, '').replace(/^m\./, '')
  if (h === 'tiktok.com' || h.endsWith('.tiktok.com')) return 'tiktok'
  if (h === 'instagram.com' || h === 'instagr.am') return 'instagram'
  return null
}

async function fetchWithTimeout(url, opts = {}, ms = 8000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await fetch(url, { redirect: 'follow', ...opts, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

function decodeEntities(s) {
  return (s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function metaContent(html, prop) {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']` +
    `|<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`, 'i')
  const m = html.match(re)
  return m ? decodeEntities(m[1] ?? m[2] ?? '') : ''
}

// ── TikTok ────────────────────────────────────────────────────────────────────
// 1. Public oEmbed endpoint: no login or token; `title` was the caption, but
//    as of Dec 2026 it often comes back without title/author.
// 2. The video page's embedded rehydration JSON has the full `desc` (verified
//    working Dec 2026).
async function getTikTokCaption(url) {
  let canonical = url
  // Short links (vm.tiktok.com/…, tiktok.com/t/…) redirect to the full video URL.
  if (/vm\.tiktok\.com|vt\.tiktok\.com|tiktok\.com\/t\//i.test(url)) {
    try {
      const r = await fetchWithTimeout(url, { headers: { 'User-Agent': BROWSER_UA } })
      if (r.url) canonical = r.url
    } catch { /* use as-is */ }
  }

  let caption = ''
  let author = ''
  try {
    const r = await fetchWithTimeout(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(canonical)}`,
      { headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' } })
    if (r.ok) {
      const data = await r.json()
      caption = (data.title || '').trim()
      author = data.author_name || data.author_unique_id || ''
    }
  } catch { /* try the page */ }

  // oEmbed can trim very long captions; the page JSON has the full text.
  if (caption.length < 400) {
    try {
      const r = await fetchWithTimeout(canonical, {
        headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.5' },
      })
      if (r.ok) {
        const html = await r.text()
        const m = html.match(/"desc"\s*:\s*"((?:[^"\\]|\\.)*)"/)
        if (m) {
          const desc = JSON.parse(`"${m[1]}"`).trim()
          if (desc.length > caption.length) caption = desc
        }
        if (!author) {
          const a = html.match(/"author":\{[^}]*?"uniqueId":"([^"]+)"/)
          if (a) author = a[1]
        }
        if (!caption) caption = metaContent(html, 'og:description')
      }
    } catch { /* keep what we have */ }
  }

  return { caption, author }
}

// ── Instagram ─────────────────────────────────────────────────────────────────
// 1. Official Meta oEmbed, when META_OEMBED_TOKEN ("APP_ID|CLIENT_TOKEN" of a
//    Meta app with the oEmbed Read feature) is set. The caption is inside the
//    returned embed HTML.
// 2. Without a token: the public embed page (/p/CODE/embed/captioned/). As of
//    Dec 2026 this returns a JS-only shell with no caption from server IPs, so
//    expect it to fail and the UI to offer paste / screenshot instead.
function instagramShortcode(url) {
  const m = url.match(/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i)
  return m ? m[1] : null
}

function stripHtml(html) {
  return decodeEntities(
    html.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  ).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

async function getInstagramCaptionViaOembed(code) {
  const token = process.env.META_OEMBED_TOKEN
  if (!token) return null
  try {
    const postUrl = `https://www.instagram.com/p/${code}/`
    const r = await fetchWithTimeout(
      `https://graph.facebook.com/v21.0/instagram_oembed?url=${encodeURIComponent(postUrl)}` +
      `&omitscript=true&access_token=${encodeURIComponent(token)}`)
    if (!r.ok) return null
    const data = await r.json()
    // Embed HTML: <blockquote …><div>…<p>CAPTION</p>…<p>A post shared by …</p>
    const html = data.html || ''
    const paras = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => stripHtml(m[1]))
    const caption = paras.filter(t => !/^A post shared by/i.test(t)).sort((a, b) => b.length - a.length)[0] || data.title || ''
    const authorMatch = html.match(/A post shared by[^@(]*\(@([\w.]+)\)/i)
    return { caption: caption.trim(), author: authorMatch ? authorMatch[1] : '' }
  } catch {
    return null
  }
}

async function getInstagramCaption(url) {
  const code = instagramShortcode(url)
  if (!code) return { caption: '', author: '' }

  const viaOembed = await getInstagramCaptionViaOembed(code)
  if (viaOembed?.caption) return viaOembed

  try {
    const r = await fetchWithTimeout(`https://www.instagram.com/p/${code}/embed/captioned/`, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.5' },
    })
    if (r.ok) {
      const html = await r.text()
      const m = html.match(/<div class="Caption">([\s\S]*?)<div class="CaptionComments">/i)
        || html.match(/<div class="Caption">([\s\S]*?)<\/div>/i)
      if (m) {
        const authorMatch = m[1].match(/class="CaptionUsername"[^>]*>([^<]*)</i)
        const author = authorMatch ? decodeEntities(authorMatch[1]).trim() : ''
        let caption = stripHtml(m[1])
        if (author && caption.startsWith(author)) caption = caption.slice(author.length).trim()
        if (caption) return { caption, author }
      }
    }
  } catch { /* fall through */ }

  return { caption: '', author: '' }
}

export async function getSocialCaption(platform, url) {
  if (platform === 'tiktok') return getTikTokCaption(url)
  if (platform === 'instagram') return getInstagramCaption(url)
  return { caption: '', author: '' }
}

// Cheap check before spending a Groq call: does the caption look like it
// actually contains a recipe (quantities / ingredient list), or is it just
// "recipe in bio" / "full recipe on my blog"?
export function captionLooksLikeRecipe(caption) {
  const text = caption || ''
  if (text.length < 60) return false
  const units = text.match(/\b\d+(?:[./]\d+)?\s*(?:cups?|c\b|tbsp|tablespoons?|tsp|teaspoons?|oz|ounces?|lbs?|pounds?|g\b|grams?|kg|ml|cloves?|cans?|pinch|sticks?)\b|[½¼¾⅓⅔]/gi) || []
  const hasHeader = /\bingredients?\b|\bdirections\b|\binstructions\b|\bmethod\b/i.test(text)
  return units.length >= 2 || (hasHeader && units.length >= 1)
}
