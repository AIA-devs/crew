import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(ROOT, "design", "brand", "logo-v2", "6-letters");
const WEB = join(ROOT, "web", "src", "brand", "art");
const ASSETS = join(ROOT, "ios", "App", "Assets.xcassets");
const LAYERED = join(ROOT, "ios", "App", "AppIcon.icon");
const COAL = "#17171C";
const LIME = "#C9F24E";

type Art = { box: [number, number, number, number]; body: string };

function art(name: string): Art {
  const text = readFileSync(join(SOURCE, `${name}.svg`), "utf8");
  const match = /viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/.exec(text);
  if (!match) throw new Error(`${name}.svg has no viewBox`);
  return { box: match[1]!.split(" ").map(Number) as Art["box"], body: match[2]! };
}

function paint(source: Art, color: string): string {
  return source.body.replace(/fill="#[0-9A-Fa-f]{6}"/g, `fill="${color}"`);
}

function page(width: number, height: number, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>`;
}

function render(svg: string, width: number) {
  return new Resvg(svg, { fitTo: { mode: "width", value: width } }).render();
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(head.length + 8);
  out.writeUInt32BE(data.length, 0);
  head.copy(out, 4);
  out.writeUInt32BE(crc32(head), head.length + 4);
  return out;
}

function opaquePng(svg: string, size: number): Buffer {
  const { pixels, width, height } = render(svg, size);
  const raw = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * 4;
      pixels.copy(raw, y * (width * 3 + 1) + 1 + x * 3, from, from + 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

function onTile(mark: Art, height: number, color: string): string {
  const [x, y, width, tall] = mark.box;
  const scale = height / tall;
  return `<g transform="translate(${512 - (x + width / 2) * scale} ${512 - (y + tall / 2) * scale}) scale(${scale})">${paint(mark, color)}</g>`;
}

function macIcon(icon: Art): string {
  const tile = '<rect x="100" y="100" width="824" height="824" rx="185.4"/>';
  const shadow = '<filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter>';
  return page(1024, 1024, `<defs>${shadow}<clipPath id="c">${tile}</clipPath></defs><g filter="url(#s)" opacity=".3" transform="translate(0 10)">${tile}</g><g clip-path="url(#c)"><g transform="translate(100 100) scale(${824 / 1024})">${icon.body}</g></g>`);
}

function imageset(name: string, light: string, dark: string, width: number): void {
  const dir = join(ASSETS, "Brand", `${name}.imageset`);
  mkdirSync(dir, { recursive: true });
  const images: object[] = [];
  for (const [suffix, svg] of [["", light], ["-dark", dark]] as const) {
    for (const scale of [2, 3]) {
      const filename = `${name}${suffix}@${scale}x.png`;
      writeFileSync(join(dir, filename), render(svg, width * scale).asPng());
      images.push({ ...(suffix ? { appearances: [{ appearance: "luminosity", value: "dark" }] } : {}), filename, idiom: "universal", scale: `${scale}x` });
    }
  }
  writeFileSync(join(dir, "Contents.json"), `${JSON.stringify({ images, info: { author: "xcode", version: 1 } }, null, 2)}\n`);
}

function srgb(color: string): string {
  const parts = [1, 3, 5].map((at) => (parseInt(color.slice(at, at + 2), 16) / 255).toFixed(5));
  return `srgb:${parts.join(",")},1.00000`;
}

function layeredIcon(letters: string): void {
  mkdirSync(join(LAYERED, "Assets"), { recursive: true });
  writeFileSync(join(LAYERED, "Assets", "letters.svg"), `${page(1024, 1024, `<path fill="${COAL}" d="${letters}"/>`)}\n`);
  const icon = {
    "fill-specializations": [
      { value: { solid: srgb(LIME) } },
      { appearance: "dark", value: "system-dark" },
    ],
    groups: [
      {
        "blur-material": null,
        layers: [
          {
            "fill-specializations": [
              { value: { solid: srgb(COAL) } },
              { appearance: "dark", value: { solid: srgb(LIME) } },
              { appearance: "tinted", value: { solid: "gray:1.00000,1.00000" } },
            ],
            glass: false,
            "image-name": "letters.svg",
            name: "letters",
          },
        ],
        shadow: { kind: "none", opacity: 0.5 },
        specular: false,
        translucency: { enabled: false, value: 0.5 },
      },
    ],
    "supported-platforms": { squares: ["iOS"] },
  };
  writeFileSync(join(LAYERED, "icon.json"), `${JSON.stringify(icon, null, 2)}\n`);
}

function main(): void {
  const mark = art("mark");
  const logo = art("logo");
  const icon = art("app-icon");
  const small = art("app-icon-small");
  const whole = (source: Art, color: string) => page(source.box[2], source.box[3], `<g transform="translate(${-source.box[0]} ${-source.box[1]})">${paint(source, color)}</g>`);

  for (const name of ["logo", "logo-dark", "mark", "mark-dark"]) copyFileSync(join(SOURCE, `${name}.svg`), join(WEB, `${name}.svg`));
  writeFileSync(join(WEB, "app-icon.svg"), `${page(1024, 1024, small.body.replace(/<path fill="#C9F24E" d="[^"]*"\/>/, `<rect width="1024" height="1024" rx="230" fill="${LIME}"/>`))}\n`);
  writeFileSync(join(WEB, "app-icon.png"), opaquePng(page(1024, 1024, icon.body), 180));

  const icons = join(ASSETS, "AppIcon.appiconset");
  const height = 806;
  writeFileSync(join(icons, "app-icon-1024.png"), opaquePng(page(1024, 1024, icon.body), 1024));
  writeFileSync(join(icons, "app-icon-dark-1024.png"), render(page(1024, 1024, onTile(mark, height, LIME)), 1024).asPng());
  writeFileSync(join(icons, "app-icon-tinted-1024.png"), opaquePng(page(1024, 1024, `<rect width="1024" height="1024"/>${onTile(mark, height, "#FFFFFF")}`), 1024));
  const images: object[] = [
    { filename: "app-icon-1024.png", idiom: "universal", platform: "ios", size: "1024x1024" },
    { appearances: [{ appearance: "luminosity", value: "dark" }], filename: "app-icon-dark-1024.png", idiom: "universal", platform: "ios", size: "1024x1024" },
    { appearances: [{ appearance: "luminosity", value: "tinted" }], filename: "app-icon-tinted-1024.png", idiom: "universal", platform: "ios", size: "1024x1024" },
  ];
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const filename = `mac-icon-${size}@${scale}x.png`;
      writeFileSync(join(icons, filename), render(macIcon(size * scale <= 32 ? small : icon), size * scale).asPng());
      images.push({ filename, idiom: "mac", scale: `${scale}x`, size: `${size}x${size}` });
    }
  }
  writeFileSync(join(icons, "Contents.json"), `${JSON.stringify({ images, info: { author: "xcode", version: 1 } }, null, 2)}\n`);

  const letters = /<path fill="#17171C" d="([^"]*)"\/>/.exec(icon.body);
  if (!letters) throw new Error("app-icon.svg has no letters");
  layeredIcon(letters[1]!);

  imageset("crew-logo", whole(logo, COAL), whole(logo, LIME), 145);
  imageset("launch-mark", whole(mark, COAL), whole(mark, LIME), 148);
}

main();
