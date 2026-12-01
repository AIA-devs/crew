export const AGENTS = {
  heartbit: { name: 'HeartBit', area: 'Couple stories into pixel-art games', crest: 'Pixel heart', base: '#FF5C7A', deep: '#C8304F', status: 'work' },
  recapp: { name: 'RECAPP', area: 'Coding sessions into narrated demos', crest: 'Antenna with a REC light', base: '#14B8A6', deep: '#0B7F8A', status: 'quiet' },
  rvn: { name: 'RVN', area: 'Boat marketplace and boat show', crest: 'Sail', base: '#3B82F6', deep: '#2235A8', status: 'wait' },
};
export const IDS = ['heartbit', 'recapp', 'rvn'];

export const STYLES = {
  geo: {
    n: 1, title: 'Geo', src: '06-geo.svg', faces: 'left',
    line: 'Bauhaus-simple: a circle body, two pill eyes, a triangle beak, a teardrop wing. The crest is the biggest shape on the bird.',
    av: { k: 0.92, foot: 0.08, cx: -0.1 },
  },
  'geo-rig': {
    n: '1 · redrawn', title: 'Geo, redrawn', rig: true, faces: 'left',
    line: 'Geo traced by hand on top of the Recraft drawing: clean shapes, separate parts (crest, body, wing, eyes, two-part beak). This one is animated.',
  },
  sticker: {
    n: 2, title: 'Sticker', src: '03-sticker.svg', faces: 'left',
    line: 'Cartoon sticker: navy ink outline, white die-cut edge, big side-glancing eyes. The white edge keeps it readable on any background.',
    av: { k: 0.92, foot: 0.08, cx: -0.04 },
  },
  vinyl: {
    n: 3, title: 'Vinyl', src: '07-vinyl.svg', faces: 'front',
    line: 'Glossy designer-toy look in soft vector gradients. Faces you straight on, like a companion on a call.',
    av: { k: 0.9, foot: 0.06, cx: 0 },
  },
  pixel: {
    n: 4, title: 'Pixel', src: '05-pixel.svg', faces: 'right',
    line: '16-bit sprites on a pixel grid with a dark outline. The whole flock speaks HeartBit’s language.',
    av: { k: 0.9, foot: 0.07, cx: 0.03 },
  },
  glow: {
    n: 5, title: 'Glow', src: '08-glow.svg', faces: 'front',
    line: 'Birds made of light: aurora gradients, a bright rim, a minimal face. Made for dark screens.',
    av: { k: 0.94, foot: 0.04, cx: 0 },
  },
  origami: {
    n: 6, title: 'Origami', src: '04-origami.svg', faces: 'front',
    line: 'Folded-paper facets in three tones; the crests are folded too (a paper boat for RVN).',
    av: { k: 0.9, foot: 0.12, cx: -0.04 },
  },
};

export const LIGHT = { canvas: '#F2F2EF', surface: '#FFFFFF', text: '#18181B', text2: '#6C6C74', text3: '#9E9EA6', border: '#E5E5E1', work: '#1E9E57', wait: '#D98200', quiet: '#A3A3AB' };
export const DARK = { canvas: '#0E0E10', surface: '#1A1A1E', text: '#EDEDEF', text2: '#A1A1AA', text3: '#6E6E77', border: '#2B2B30', work: '#3DD68C', wait: '#F5A524', quiet: '#63636B' };
export const INK = '#16162A';

export const WORD = `<g fill="none" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M32.3 9.7 A16 16 0 1 0 32.3 30.3"/><path d="M47 40 V4"/><path d="M47 23 C 47 11, 54 4.5, 65 5"/><path d="M73 20.5 H 103.5 A 15.5 15.5 0 1 0 98.8 31.6"/><path d="M114 4 L 122.5 37 L 132 11 L 141.5 37 L 150 4"/></g>`;
export const WORD_W = 155;
