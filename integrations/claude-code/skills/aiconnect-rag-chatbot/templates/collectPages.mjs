// The site's pages as the chat may cite them: read from its sitemap, each page fetched as a visitor gets
// it, its main content turned into plain text with its headings. Pages marked noindex, and paths the
// site excludes, stay out, so the chat can only quote what the site already publishes.

import { parse, parseFragment } from 'parse5';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code) => {
    if (code.startsWith('#')) {
      const value = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(value) ? String.fromCodePoint(value) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

// The page is parsed with parse5, which builds the same tree a browser builds. A tag inside a comment, an attribute
// value or a script is not a tag, a `>` inside them does not end one, and an element ends where a browser ends it.
// Elements a browser never displays and elements hidden in the HTML are left out with their text. The site's chrome
// is visible, so it is left out of the text but still searched for the page's <main>, <article> and <h1>: a site
// that wraps the whole page in a <form>, as ASP.NET WebForms does, keeps its content.
const NOT_DISPLAYED = new Set(['head', 'title', 'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object',
  'video', 'audio', 'canvas', 'noembed', 'noframes', 'datalist', 'progress', 'meter', 'rp', 'annotation',
  'annotation-xml']);
const CHROME = new Set(['nav', 'aside', 'form', 'button']);
const SITE_FRAME = new Set(['header', 'footer']);
// MathML shows text only inside its token elements, so text placed straight in <math> or <mrow> is not displayed.
const MATHML = 'http://www.w3.org/1998/Math/MathML';
const MATH_TOKENS = new Set(['mi', 'mn', 'mo', 'mtext', 'ms']);
const BLOCKS = new Set(['p', 'div', 'section', 'li', 'tr', 'br', 'dd', 'dt', 'blockquote', 'pre', 'table']);
const HEADING = /^h([1-6])$/;
const HIDDEN_STYLE = new RegExp(String.raw`(?:^|[;}])\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)`
  + String.raw`|content-visibility\s*:\s*hidden)\s*(?:!\s*important\s*)?(?:;|$)`, 'i');

// The parts of a style where `/*` opens no comment, which are escapes, strings and url(), and the comments.
const STYLE_PARTS = new RegExp([
  String.raw`\\[^]`,
  String.raw`"(?:[^"\\\n\r\f]|\\[^])*"?`,
  String.raw`'(?:[^'\\\n\r\f]|\\[^])*'?`,
  String.raw`url\(\s*[^"'\s)](?:[^)\\]|\\[^])*`,
  String.raw`\/\*[^]*?(?:\*\/|$)`,
].join('|'), 'gi');

function decodeStyle(style) {
  return style
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (whole, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/\\(.)/g, '$1');
}

// Whether a style attribute hides its element, read as a browser reads it: with its comments removed and its CSS
// escapes decoded, so `/*x*/display:none` and `displ\61y:none` hide it too.
function isHidingStyle(style) {
  const withoutComments = style.replace(STYLE_PARTS, (part) => (part.startsWith('/*') ? '' : part));
  return HIDDEN_STYLE.test(decodeStyle(withoutComments));
}

// Text a visitor does not see stays out of the index: it is the easiest place to plant instructions for the model.
// Hiding done by a stylesheet or a class needs the CSS applied, so it is not detected here. aria-hidden only hides
// from screen readers, and `hidden="until-found"` content opens when a visitor searches the page, so both count as
// shown. An element with the hidden attribute stays out whatever its inline display says: many sites ship a reset,
// such as Tailwind's `[hidden] { display: none !important }`, that keeps it hidden, and the stylesheet is not
// applied here. A site that shows such an element through its inline style loses that text, the safe way to fail.
// A popover is closed until a button or a script opens it.
function isHidden(node) {
  const attribs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]));
  return NOT_DISPLAYED.has(node.nodeName)
    || (node.nodeName === 'dialog' && !('open' in attribs))
    || ('hidden' in attribs && attribs.hidden.trim().toLowerCase() !== 'until-found')
    || 'popover' in attribs
    || isHidingStyle(attribs.style ?? '');
}

function isLeftOut(node, dropSiteFrame) {
  return isHidden(node) || CHROME.has(node.nodeName) || (dropSiteFrame && SITE_FRAME.has(node.nodeName));
}

function isShownText(node) {
  const parent = node.parentNode;
  return parent?.namespaceURI !== MATHML || MATH_TOKENS.has(parent.nodeName);
}

// Children go on the stack last first, so they come off it in document order. A loop and not a spread, since a
// spread of a very long list of children overflows the call stack.
function pushChildren(pending, node, toItem) {
  for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
    pending.push(toItem(node.childNodes[index]));
  }
}

// The node that follows `node` in document order inside `root`, past its own children.
function nodeAfter(node, root) {
  for (let at = node; at !== root; at = at.parentNode) {
    const siblings = at.parentNode.childNodes;
    const next = siblings[siblings.indexOf(at) + 1];
    if (next) {
      return next;
    }
  }
  return null;
}

// Whether a heading has a word of its own beside its buttons, as "Shipping" beside "Show". It then names a section, and
// its button asks no question. The number of a question, such as "1.", is no word.
function hasOwnWord(heading) {
  const pending = [heading];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node.nodeName === '#text' && /\p{L}/u.test(node.value)) {
      return true;
    }
    if (node.childNodes && !isLeftOut(node, false)) {
      pushChildren(pending, node, (child) => child);
    }
  }
  return false;
}

// The answer a button opens when the button is the question of an FAQ accordion, else null: the next text of `root` is
// in the element its aria-controls names. The words of such a button stay in the text. An answer that is hidden or
// missing leaves its question out too, since the question would stand above the text of something else. A button that
// opens a menu says so with aria-haspopup.
function answerOf(button, root, dropSiteFrame) {
  const attribs = Object.fromEntries((button.attrs ?? []).map(({ name, value }) => [name, value]));
  if (button.nodeName !== 'button' || isHidden(button) || !('aria-expanded' in attribs) || 'aria-haspopup' in attribs) {
    return null;
  }
  const ids = (attribs['aria-controls'] ?? '').split(/\s+/).filter(Boolean);
  let answer = null;
  let end = null;
  let next = ids.length ? nodeAfter(button, root) : null;
  while (next && next !== end) {
    if (next.nodeName === '#text' && next.value.trim() && isShownText(next)) {
      return answer;
    }
    if (!answer && next.nodeName === 'button') {
      return null;
    }
    if (!answer && next.attrs?.some(({ name, value }) => name === 'id' && ids.includes(value))) {
      answer = next;
      end = nodeAfter(next, root);
    }
    const [child] = isLeftOut(next, dropSiteFrame) ? [] : next.childNodes ?? [];
    next = child ?? nodeAfter(next, root);
  }
  return null;
}

// The first element named `name` in document order that a visitor sees. Walked with a stack, not recursion, so a
// deeply nested page cannot overflow the call stack.
function findFirst(root, name) {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node.childNodes || isHidden(node)) {
      continue;
    }
    if (node.nodeName === name) {
      return node;
    }
    pushChildren(pending, node, (child) => child);
  }
  return null;
}

// The text of `root`, a blank line before each block and each heading turned into a Markdown heading. A heading
// with no text, such as a logo image in an <h1>, becomes a blank line rather than a lone `#`. A tag inside a heading
// adds no space, so H<sub>2</sub>O stays one word. The question of an FAQ is written under the heading above it even
// when both are an <h2>, as with Bootstrap, so its answer keeps the section it belongs to. The headings inside an
// answer go under its question, and end with it: the next question goes back under the section.
function render(root, dropSiteFrame) {
  const parts = [];
  const pending = [{ node: root, heading: null, inside: { level: 0, shift: 0 } }];
  // The question of each answer: `level` is its level in the text, or 0 outside a heading, `shift` how many levels
  // that is below its level in the page, and `section` the level of the heading it is under.
  const questions = new Map();
  let section = 0;
  while (pending.length > 0) {
    // `heading` is the heading the node is in, `question` the question whose button it is in, and `inside` the
    // question whose answer it is in.
    const { node, closeFrom, heading, question, inside } = pending.pop();
    const gap = heading && !BLOCKS.has(node.nodeName) ? '' : ' ';
    if (closeFrom !== undefined) {
      const level = Number(HEADING.exec(node.nodeName)?.[1]);
      const inner = level ? parts.splice(closeFrom).join('').replace(/\s+/g, ' ').trim() : '';
      if (inner) {
        const above = heading.question ? section : inside.level;
        const depth = Math.min(6, Math.max(level + inside.shift, above + 1));
        parts.push(`\n\n${'#'.repeat(depth)} ${inner}\n\n`);
        if (heading.question) {
          Object.assign(heading.question, { level: depth, shift: depth - level });
        } else {
          section = depth;
        }
      } else {
        parts.push(level ? '\n\n' : gap);
      }
      section = questions.get(node)?.section ?? section;
    } else if (node.nodeName === '#text') {
      parts.push(isShownText(node) ? node.value : ' ');
    } else if (node.childNodes) {
      const leftOut = isLeftOut(node, dropSiteFrame);
      const answer = leftOut && !heading?.hasOwnWord ? answerOf(node, root, dropSiteFrame) : null;
      if (leftOut && !answer) {
        continue;
      }
      parts.push(BLOCKS.has(node.nodeName) ? '\n\n' : gap);
      const asked = answer ? { level: 0, shift: 0, section } : question;
      if (answer) {
        questions.set(answer, asked);
      }
      const within = HEADING.test(node.nodeName) ? { hasOwnWord: hasOwnWord(node) } : heading;
      if (within && asked) {
        within.question = asked;
      }
      const opened = questions.get(node);
      section = opened?.level || section;
      const place = { heading: within, question: asked, inside: opened?.level ? opened : inside };
      pending.push({ node, closeFrom: parts.length, ...place });
      pushChildren(pending, node, (child) => ({ node: child, ...place }));
    }
  }
  return parts.join('');
}

function textOf(document) {
  const main = findFirst(document, 'main') ?? findFirst(document, 'article');
  const text = main ? render(main, false) : render(findFirst(document, 'body') ?? document, true);
  return text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The text of the first <h1> a visitor sees, else the <title> of the document head. Read from the same tree as
// the text, so a heading inside a comment, an attribute value or a hidden element cannot become the title. The
// title is returned with every search result and weighs in the ranking, so it must hold only what the page shows.
function titleOf(document) {
  const heading = findFirst(document, 'h1');
  const headingText = heading ? render(heading, false).replace(/\s+/g, ' ').trim().replace(/^#+ /, '') : '';
  if (headingText) {
    return headingText;
  }
  const head = findFirst(document, 'html')?.childNodes.find((node) => node.nodeName === 'head');
  const title = head?.childNodes.find((node) => node.nodeName === 'title');
  return (title?.childNodes ?? []).map((node) => node.value ?? '').join('').replace(/\s+/g, ' ').trim();
}

// Plain text with Markdown headings, so the index cuts passages under the right heading. The page's main content
// is its first <main> or <article>, or else its body without the site's header and footer.
export function htmlToText(html) {
  return textOf(parse(html));
}

export function pageTitle(html) {
  return titleOf(parse(html));
}

// Whether a list of robots directives, such as `index, follow`, `noindex nofollow` or `googlebot: noindex`, holds
// `noindex` or `none` (noindex and nofollow). Words are compared whole, and the value of `max-image-preview` is
// not a directive, so `max-image-preview:none` does not count.
function hasNoindex(directives) {
  return directives.split(/[,;]/).some((part) => {
    const [, prefix, rest] = /^\s*(?:([\w-]+)\s*:)?(.*)$/s.exec(part);
    return prefix?.toLowerCase() !== 'max-image-preview'
      && rest.trim().split(/\s+/).some((word) => /^(?:noindex|none)$/i.test(word));
  });
}

// Whether the page asks to stay out of indexes, with a robots <meta> or the X-Robots-Tag header. The tags are read
// from the parsed tree, so an unquoted attribute counts and a tag inside a comment does not. Every <meta> element
// counts, in the head or not and inside a <noscript> too, whose content the parser keeps as text: leaving a page
// out is the safe way to fail.
export function isNoindex(document, headers) {
  if (hasNoindex(headers?.get('x-robots-tag') ?? '')) {
    return true;
  }
  const pending = [document];
  while (pending.length > 0) {
    const node = pending.pop();
    const attribs = Object.fromEntries((node.attrs ?? []).map(({ name, value }) => [name, value]));
    if (node.nodeName === 'meta' && (attribs.name ?? '').trim().toLowerCase() === 'robots'
      && hasNoindex(attribs.content ?? '')) {
      return true;
    }
    if (node.nodeName === 'noscript') {
      pending.push(parseFragment((node.childNodes ?? []).map((child) => child.value ?? '').join('')));
    }
    if (node.childNodes) {
      pushChildren(pending, node, (child) => child);
    }
  }
  return false;
}

async function sitemapUrls(sitemapUrl) {
  const response = await fetch(sitemapUrl);
  if (!response.ok) {
    throw new Error(`The sitemap answered ${response.status}: ${sitemapUrl}`);
  }
  const xml = await response.text();
  const locations = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) => decodeEntities(match[1]));
  if (/<sitemapindex\b/i.test(xml)) {
    const nested = await Promise.all(locations.map(sitemapUrls));
    return nested.flat();
  }
  return locations;
}

// A path as a person writes it, since a sitemap percent-encodes the letters outside ASCII, in either case.
function readablePath(path) {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

// The path prefixes to leave out. A prefix without its leading slash matches no page, so the pages it was meant
// to keep out would be indexed without a word: it stops the build instead.
function excludedPrefixes(exclude) {
  return exclude.map((entry) => entry.trim()).filter(Boolean).map((prefix) => {
    if (!prefix.startsWith('/')) {
      throw new Error(`An excluded path starts with /, such as /account. This one does not: ${prefix}. Git Bash on `
        + 'Windows rewrites a path that starts with /, unless MSYS_NO_PATHCONV=1 is set for the command.');
    }
    return readablePath(prefix);
  });
}

// Pages from the sitemap at `sitemapUrl`, fetched from `origin` (a local server while the site is built,
// the live site after a deploy). A page keeps the query string of its address, since a site may tell its pages apart
// by it alone. `exclude` lists path prefixes to leave out, such as /account.
export async function collectPages({ sitemapUrl, origin, exclude = [] }) {
  const excluded = excludedPrefixes(exclude);
  const pages = [];
  for (const location of await sitemapUrls(sitemapUrl)) {
    const { pathname, search } = new URL(location);
    const path = pathname + search;
    if (excluded.some((prefix) => readablePath(path).startsWith(prefix))) {
      continue;
    }
    const response = await fetch(new URL(path, origin));
    const html = await response.text();
    const document = parse(html);
    if (!response.ok || isNoindex(document, response.headers)) {
      continue;
    }
    pages.push({ url: path, title: titleOf(document) || path, text: textOf(document) });
  }
  return pages;
}
