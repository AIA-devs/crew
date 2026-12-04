import { Resvg } from "@resvg/resvg-js";
import { BIRD_VERSION, birdSvg, lookFromKey } from "../web/src/brand/bird.ts";

export const ART_SIZE = 288;
export const ART_CACHE_MAX = 256;
export const ART_PATH = /^\/art\/(\d+)\/([a-z]+-[a-z]+-[a-z]+)\.png$/;

export class ArtCache {
  private readonly cache = new Map<string, Buffer>();
  readonly max: number;
  renders = 0;

  constructor(max = ART_CACHE_MAX) {
    this.max = max;
  }

  get size(): number {
    return this.cache.size;
  }

  png(version: number, key: string): Buffer | null {
    if (version !== BIRD_VERSION) return null;
    const look = lookFromKey(key);
    if (!look) return null;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const svg = birdSvg(look, { figure: "avatar" });
    const png = Buffer.from(new Resvg(svg, { fitTo: { mode: "width", value: ART_SIZE }, font: { loadSystemFonts: false } }).render().asPng());
    this.renders += 1;
    this.cache.set(key, png);
    while (this.cache.size > this.max) this.cache.delete(this.cache.keys().next().value!);
    return png;
  }
}
