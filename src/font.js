// Restores the glyph-scrambled text used by some Chaoxing popup quizzes.
// The encrypted font keeps the expected glyphs but maps them to different
// code points. Rendering a known common character with the same font lets us
// find which code point produces the same bitmap.
//
// This is intentionally self-contained and conservative: if the environment
// cannot load fonts or draw on a canvas, the original text is left untouched.

const GLYPH_SIZE = 32;
const GLYPH_FONT_SIZE = 28;
const GLYPH_BASELINE_Y = 17;

// Used only when the browser has no GBK decoder. TextDecoder('gbk') is
// available in current Chromium/Firefox/Safari, including userscript worlds.
const FALLBACK_CANDIDATES =
  '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物实现加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞';

let faceSequence = 0;

function quoteFamily(name) {
  return `"${String(name).replace(/["\\]/g, '\\$&')}"`;
}

function cleanFamily(value) {
  return String(value || '').split(',')[0].trim().replace(/^['"]|['"]$/g, '');
}

function familyTokens(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean);
}

function extractFirstUrl(src) {
  const re = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let match;
  while ((match = re.exec(String(src || '')))) {
    const value = match[2].trim();
    if (value) return value;
  }
  return '';
}

/**
 * Common characters used as plain-text candidates. The compact high-frequency
 * list is tried first, followed by the 3755 GB2312 level-1 characters, so most
 * question text is covered without embedding a large table in the bundle.
 */
export function candidateChars() {
  let gbText = '';
  try {
    if (typeof TextDecoder === 'function') {
      const decoder = new TextDecoder('gbk');
      const pair = new Uint8Array(2);
      // GB2312 level 1 (0xB0A1-0xD7F9): 3755 characters, enough for
      // question text while keeping the glyph scan fast.
      for (let high = 0xb0; high <= 0xd7; high++) {
        const last = high === 0xd7 ? 0xf9 : 0xfe;
        for (let low = 0xa1; low <= last; low++) {
          pair[0] = high;
          pair[1] = low;
          const ch = decoder.decode(pair);
          if (ch.length === 1 && ch !== '\uFFFD') gbText += ch;
        }
      }
    }
  } catch {
    // Fall through to the compact fallback below.
  }
  // Try the compact, high-frequency list first so a time-limited scan still
  // resolves most question text. The GB2312 list then fills in the rest.
  const text =
    FALLBACK_CANDIDATES +
    gbText +
    '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' +
    '，。、；：？！“”‘’（）《》〈〉【】[]{}·—…%＋－×÷＝√（）+-×÷=%/\\.,;:!?_*&#@';
  return Array.from(new Set(Array.from(text))).filter((ch) => ch && !/\s/.test(ch));
}

function collectFontFaces(doc) {
  const faces = [];
  const add = (family, src) => {
    const name = cleanFamily(family);
    const url = extractFirstUrl(src);
    if (name && url) faces.push({ family: name, src: url });
  };

  for (const sheet of Array.from(doc.styleSheets || [])) {
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules || [])) {
      try {
        const css = String(rule.cssText || '');
        if (!/^@font-face/i.test(css)) continue;
        const style = rule.style;
        if (!style) continue;
        add(
          style.getPropertyValue('font-family') || style.fontFamily,
          style.getPropertyValue('src') || style.src
        );
      } catch {
        // Ignore inaccessible rules.
      }
    }
  }

  for (const style of Array.from(doc.querySelectorAll('style'))) {
    const css = String(style.textContent || '');
    if (!/@font-face/i.test(css)) continue;
    const re = /@font-face\s*\{([^}]*)\}/gi;
    let match;
    while ((match = re.exec(css))) {
      const block = match[1];
      const family = block.match(/font-family\s*:\s*([^;]+)/i);
      const src = block.match(/src\s*:\s*([^;]+)/i);
      if (family && src) add(family[1], src[1]);
    }
  }

  const seen = new Set();
  return faces.filter((face) => {
    const key = `${face.family}\u0000${face.src}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function selectFace(element, faces, computedFamily) {
  const tokens = familyTokens(computedFamily);
  for (const face of faces) {
    if (tokens.includes(face.family.toLowerCase())) return face;
  }
  if (faces.length === 1) return faces[0];
  return null;
}

async function loadFaceAlias(doc, face) {
  const win = doc.defaultView;
  const FontFaceCtor = win && win.FontFace;
  if (!FontFaceCtor || !doc.fonts) return '';
  try {
    const alias = `CourseAutopilotFont${++faceSequence}`;
    const source = `url("${String(face.src).replace(/"/g, '%22')}")`;
    const fontFace = new FontFaceCtor(alias, source);
    doc.fonts.add(fontFace);
    await fontFace.load();
    return alias;
  } catch {
    return '';
  }
}

function makeRenderer(doc, fontSpec) {
  let canvas;
  let ctx;
  try {
    canvas = doc.createElement('canvas');
    canvas.width = GLYPH_SIZE;
    canvas.height = GLYPH_SIZE;
    ctx = canvas.getContext('2d');
  } catch {
    return null;
  }
  if (!ctx) return null;

  return (ch) => {
    ctx.clearRect(0, 0, GLYPH_SIZE, GLYPH_SIZE);
    ctx.font = `${GLYPH_FONT_SIZE}px ${fontSpec}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#000';
    ctx.fillText(ch, 16, GLYPH_BASELINE_Y);
    const data = ctx.getImageData(0, 0, GLYPH_SIZE, GLYPH_SIZE).data;
    let bits = '';
    for (let i = 3; i < data.length; i += 4) bits += data[i] > 120 ? '1' : '0';
    return bits;
  };
}

function collectTextNodes(element, out = []) {
  for (const node of Array.from(element.childNodes || [])) {
    if (node.nodeType === 3) out.push(node);
    else if (node.nodeType === 1) collectTextNodes(node, out);
  }
  return out;
}

function replaceTextNodes(nodes, mapping) {
  let changed = false;
  for (const node of nodes) {
    const value = String(node.nodeValue || '');
    let next = '';
    for (const ch of Array.from(value)) {
      const replacement = mapping.get(ch);
      if (replacement && replacement !== ch) {
        next += replacement;
        changed = true;
      } else {
        next += ch;
      }
    }
    if (next !== value) node.nodeValue = next;
  }
  return changed;
}

/**
 * Compare rendered glyph bitmaps. `render` receives one character and returns
 * a bitmap string. Exposed for unit tests; production code uses the canvas
 * renderer in makeRenderer().
 */
export async function matchGlyphs(
  targets,
  candidates,
  render,
  { timeoutMs = 6000, now = () => Date.now(), yieldEvery = 400 } = {}
) {
  const targetChars = Array.from(new Set(Array.from(targets || [])));
  const bitsToTargets = new Map();
  const pending = new Set();
  for (const ch of targetChars) {
    let bits = '';
    try {
      bits = render(ch) || '';
    } catch {
      bits = '';
    }
    if (!bits) continue;
    if (!bitsToTargets.has(bits)) bitsToTargets.set(bits, []);
    bitsToTargets.get(bits).push(ch);
    pending.add(ch);
  }

  const mapping = new Map();
  const started = now();
  let examined = 0;
  let timedOut = false;

  for (const candidate of candidates) {
    if (!pending.size) break;
    if (examined > 0 && examined % yieldEvery === 0) {
      if (now() - started > timeoutMs) {
        timedOut = true;
        break;
      }
      // Give the page a chance to paint/respond while a font is being decoded.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    examined++;
    let bits = '';
    try {
      bits = render(candidate) || '';
    } catch {
      bits = '';
    }
    if (!bits) continue;
    const hits = bitsToTargets.get(bits);
    if (!hits) continue;
    for (const target of hits) {
      if (!pending.has(target) || target === candidate) continue;
      mapping.set(target, candidate);
      pending.delete(target);
    }
  }

  return {
    mapping,
    total: targetChars.length,
    unresolved: Array.from(pending),
    timedOut,
    examined
  };
}

/**
 * Decode every `.font-cxsecret` element contained in `root`.
 * Returns counts for logging and leaves the DOM untouched on failure.
 */
export async function decodeSecretFonts(root, { timeoutMs = 6000 } = {}) {
  const box = root && root.nodeType === 1 ? root : null;
  const doc = box && box.ownerDocument;
  if (!doc) return { mapped: 0, total: 0, decoded: false, timedOut: false };

  const elements = [];
  if (box.classList && box.classList.contains('font-cxsecret')) elements.push(box);
  for (const el of Array.from(box.querySelectorAll('.font-cxsecret'))) {
    if (!elements.includes(el)) elements.push(el);
  }
  if (!elements.length) return { mapped: 0, total: 0, decoded: false, timedOut: false };

  const faces = collectFontFaces(doc);
  const groups = new Map();
  for (const element of elements) {
    let computedFamily = '';
    try {
      computedFamily = doc.defaultView.getComputedStyle(element).fontFamily || '';
    } catch {
      computedFamily = '';
    }
    const face = selectFace(element, faces, computedFamily);
    const key = face ? `face\u0000${face.family}\u0000${face.src}` : `family\u0000${computedFamily}`;
    if (!groups.has(key)) groups.set(key, { face, computedFamily, elements: [] });
    groups.get(key).elements.push(element);
  }

  let mapped = 0;
  let total = 0;
  let timedOut = false;
  const candidates = candidateChars();

  for (const group of groups.values()) {
    const nodes = [];
    for (const element of group.elements) collectTextNodes(element, nodes);
    const targetText = nodes.map((node) => node.nodeValue || '').join('');
    if (!targetText) continue;

    let fontSpec = group.computedFamily || 'sans-serif';
    if (group.face) {
      const alias = await loadFaceAlias(doc, group.face);
      if (alias) fontSpec = `${quoteFamily(alias)}, ${fontSpec}`;
    }

    const render = makeRenderer(doc, fontSpec);
    if (!render) continue;

    let result;
    try {
      result = await matchGlyphs(
        Array.from(new Set(Array.from(targetText))),
        candidates,
        render,
        { timeoutMs }
      );
    } catch {
      continue;
    }
    total += result.total;
    mapped += result.mapping.size;
    if (result.timedOut) timedOut = true;

    for (const element of group.elements) {
      const elementNodes = collectTextNodes(element);
      if (replaceTextNodes(elementNodes, result.mapping)) {
        element.classList.remove('font-cxsecret');
      }
    }
  }

  return { mapped, total, decoded: mapped > 0, timedOut };
}
