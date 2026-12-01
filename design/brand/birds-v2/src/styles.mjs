export const AGENTS = {
  heartbit: { name: 'HeartBit', area: 'Couple stories into pixel-art games', crest: 'Pixel heart', base: '#FF5C7A', deep: '#C8304F', status: 'work' },
  recapp: { name: 'RECAPP', area: 'Coding sessions into narrated demos', crest: 'Antenna with a REC light', base: '#14B8A6', deep: '#0B7F8A', status: 'quiet' },
  rvn: { name: 'RVN', area: 'Boat marketplace and boat show', crest: 'Sail', base: '#3B82F6', deep: '#2235A8', status: 'wait' },
};
export const IDS = ['heartbit', 'recapp', 'rvn'];

export const STYLES = {
  'flock-orig': {
    n: 'A', title: 'Round', faces: 'right',
    line: 'The original Flock birds from the splash and the icon: round body, big eye, two-part beak, the crest shows the area.',
    av: { k: 0.9, foot: 0.08, cx: 0.06 },
  },
  'flock-tri': {
    n: 'B', title: 'Triangle', faces: 'right',
    line: 'The same bird with a soft rounded triangle body; the crest sits on the point. Same parts, so the Flock animation carries over.',
    av: { k: 0.9, foot: 0.08, cx: 0.06 },
  },
  'flock-mix': {
    n: 'C', title: 'Mixed flock', faces: 'right',
    line: 'Shape as a second cue: HeartBit stays round and soft, RECAPP and RVN are triangles like the REC antenna and the sail.',
    av: { k: 0.9, foot: 0.08, cx: 0.06 },
  },
};

export const LIGHT = { canvas: '#F2F2EF', surface: '#FFFFFF', text: '#18181B', text2: '#6C6C74', text3: '#9E9EA6', border: '#E5E5E1', work: '#1E9E57', wait: '#D98200', quiet: '#A3A3AB' };
export const DARK = { canvas: '#0E0E10', surface: '#1A1A1E', text: '#EDEDEF', text2: '#A1A1AA', text3: '#6E6E77', border: '#2B2B30', work: '#3DD68C', wait: '#F5A524', quiet: '#63636B' };
export const INK = '#16162A';

export const WORD = `<g fill="none" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M32.3 9.7 A16 16 0 1 0 32.3 30.3"/><path d="M47 40 V4"/><path d="M47 23 C 47 11, 54 4.5, 65 5"/><path d="M73 20.5 H 103.5 A 15.5 15.5 0 1 0 98.8 31.6"/><path d="M114 4 L 122.5 37 L 132 11 L 141.5 37 L 150 4"/></g>`;
export const WORD_W = 155;
