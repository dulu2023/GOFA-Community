import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const spaceDir = resolve(root, "public/assets/space");
const hudDir = resolve(root, "public/assets/hud");
const pwaDir = resolve(root, "public/assets/pwa");
await Promise.all([
  mkdir(spaceDir, { recursive: true }),
  mkdir(hudDir, { recursive: true }),
  mkdir(pwaDir, { recursive: true })
]);

function hashSeed(value) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value, min = 0, max = 255) {
  return Math.max(min, Math.min(max, value));
}

function wrap(value, size) {
  return (value + size) % size;
}

async function generateStarfield() {
  const width = 2048;
  const height = 2048;
  const pixels = Buffer.alloc(width * height * 3);
  const tau = Math.PI * 2;

  for (let y = 0; y < height; y += 1) {
    const v = (y / height) * tau;
    for (let x = 0; x < width; x += 1) {
      const u = (x / width) * tau;
      const broad = Math.sin(u * 2 + Math.sin(v)) + Math.cos(v * 3 - Math.cos(u * 2));
      const fine = Math.sin(u * 7 + v * 5) * Math.cos(v * 9 - u * 3);
      const dust = Math.max(0, (broad + fine * 0.6 - 1.05) / 2.55);
      const index = (y * width + x) * 3;
      pixels[index] = Math.round(2 + dust * 10);
      pixels[index + 1] = Math.round(7 + dust * 22);
      pixels[index + 2] = Math.round(13 + dust * 34);
    }
  }

  const random = mulberry32(hashSeed("gofa-original-starfield-v1"));
  for (let star = 0; star < 3100; star += 1) {
    const centerX = Math.floor(random() * width);
    const centerY = Math.floor(random() * height);
    const radius = random() > 0.982 ? 3 : random() > 0.88 ? 2 : 1;
    const warmth = random();
    const color = warmth > 0.9 ? [245, 211, 174] : warmth < 0.14 ? [155, 210, 255] : [220, 236, 247];
    const brightness = 105 + Math.floor(random() * 150);

    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const distance = Math.hypot(dx, dy);
        if (distance > radius) continue;
        const falloff = 1 - distance / (radius + 0.5);
        const x = wrap(centerX + dx, width);
        const y = wrap(centerY + dy, height);
        const index = (y * width + x) * 3;
        for (let channel = 0; channel < 3; channel += 1) {
          pixels[index + channel] = clamp(
            pixels[index + channel] + color[channel] * (brightness / 255) * falloff
          );
        }
      }
    }
  }

  const output = resolve(spaceDir, "starfield.webp");
  await sharp(pixels, { raw: { width, height, channels: 3 } })
    .webp({ quality: 91, effort: 6 })
    .toFile(output);
  return output;
}

const planetStyles = [
  [[17, 77, 124], [55, 166, 190], [210, 231, 224]],
  [[42, 48, 60], [86, 108, 126], [175, 198, 207]],
  [[98, 132, 157], [194, 222, 233], [244, 250, 251]],
  [[14, 70, 48], [35, 132, 87], [151, 199, 129]],
  [[55, 30, 28], [151, 48, 32], [247, 132, 57]],
  [[91, 64, 35], [180, 130, 70], [231, 196, 128]],
  [[18, 54, 99], [50, 120, 168], [173, 205, 220]],
  [[50, 38, 72], [103, 79, 130], [190, 167, 210]],
  [[73, 107, 133], [163, 202, 221], [234, 247, 251]],
  [[21, 68, 39], [69, 131, 74], [184, 206, 158]],
  [[53, 37, 37], [114, 65, 56], [208, 112, 71]],
  [[104, 71, 39], [193, 151, 92], [240, 213, 158]],
  [[76, 22, 27], [178, 45, 49], [245, 128, 112]],
  [[15, 52, 78], [25, 132, 182], [139, 225, 249]],
  [[83, 65, 16], [196, 153, 35], [255, 225, 124]],
  [[38, 45, 52], [99, 113, 122], [190, 200, 202]]
];

function coordinateNoise(x, y, seed) {
  const value = Math.sin(x * 0.061 + seed * 1.71) + Math.cos(y * 0.047 - seed * 2.13);
  const fine = Math.sin((x + y) * 0.139 + seed) * Math.cos((x - y) * 0.083 - seed * 0.4);
  return (value + fine * 0.8 + 2.8) / 5.6;
}

async function generatePlanetAtlas() {
  const size = 2048;
  const cellSize = 512;
  const pixels = Buffer.alloc(size * size * 4);

  for (let cell = 0; cell < 16; cell += 1) {
    const cellX = (cell % 4) * cellSize;
    const cellY = Math.floor(cell / 4) * cellSize;
    const centerX = cellX + 256;
    const centerY = cellY + 256;
    const radius = 148 + ((cell * 17) % 35);
    const [shadow, base, highlight] = planetStyles[cell];
    const isCitadel = cell >= 12 && cell <= 14;

    for (let y = cellY; y < cellY + cellSize; y += 1) {
      for (let x = cellX; x < cellX + cellSize; x += 1) {
        const dx = x - centerX;
        const dy = y - centerY;
        const distance = Math.hypot(dx, dy);
        const index = (y * size + x) * 4;

        if (distance > radius) {
          const glow = isCitadel && distance < radius + 30 ? (1 - (distance - radius) / 30) * 72 : 0;
          if (glow > 0) {
            pixels[index] = base[0];
            pixels[index + 1] = base[1];
            pixels[index + 2] = base[2];
            pixels[index + 3] = Math.round(glow);
          }
          continue;
        }

        const nx = dx / radius;
        const ny = dy / radius;
        const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const light = clamp(nx * -0.42 + ny * -0.24 + nz * 0.88, 0, 1);
        const edge = Math.pow(nz, 0.42);
        const noise = coordinateNoise(dx, dy, cell + 1);
        const bands = (Math.sin(ny * 22 + noise * 5 + cell) + 1) / 2;
        let texture = clamp(noise * 0.62 + bands * 0.38, 0, 1);

        if ([0, 3, 6, 9].includes(cell)) texture = texture > 0.56 ? 0.82 : 0.28;
        if ([2, 8].includes(cell)) texture = noise > 0.45 ? 0.82 : 0.5;
        if ([4, 10].includes(cell)) texture = Math.pow(noise, 1.7);
        if (isCitadel) {
          const longitude = Math.atan2(ny, nx);
          const latitudeBand = Math.abs(Math.sin(ny * 32));
          const longitudeBand = Math.abs(Math.sin(longitude * 10));
          texture = latitudeBand > 0.83 || longitudeBand > 0.94 ? 1 : 0.28 + noise * 0.2;
        }

        const litTexture = clamp(texture * 0.64 + light * 0.64, 0, 1);
        for (let channel = 0; channel < 3; channel += 1) {
          const darkToBase = shadow[channel] + (base[channel] - shadow[channel]) * litTexture;
          const specular = Math.pow(light, 8) * (isCitadel ? 0.72 : 0.28);
          pixels[index + channel] = Math.round(
            clamp((darkToBase + (highlight[channel] - darkToBase) * specular) * edge)
          );
        }
        pixels[index + 3] = Math.round(clamp(edge * 300));
      }
    }
  }

  const output = resolve(spaceDir, "planet-atlas.webp");
  await sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
    .webp({ quality: 94, alphaQuality: 100, effort: 6 })
    .toFile(output);
  return output;
}

async function generateHudPanel() {
  const size = 384;
  const pixels = Buffer.alloc(size * size * 4);
  const cut = 34;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const cornerDistance =
        x + y < cut ||
        size - 1 - x + y < cut ||
        x + size - 1 - y < cut ||
        size - 1 - x + size - 1 - y < cut;
      if (cornerDistance) continue;

      const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
      const diagonal = Math.min(
        Math.abs(x + y - cut),
        Math.abs(size - 1 - x + y - cut),
        Math.abs(x + size - 1 - y - cut),
        Math.abs(size - 1 - x + size - 1 - y - cut)
      );
      const index = (y * size + x) * 4;
      const structuralLine = edge <= 2 || (diagonal <= 1.2 && edge < cut);
      const innerLine = edge >= 23 && edge <= 25;
      const cornerRail =
        ((x < 82 || x > size - 83) && (y >= 11 && y <= 14 || y >= size - 15 && y <= size - 12)) ||
        ((y < 82 || y > size - 83) && (x >= 11 && x <= 14 || x >= size - 15 && x <= size - 12));

      if (structuralLine || cornerRail) {
        pixels[index] = 65;
        pixels[index + 1] = 188;
        pixels[index + 2] = 225;
        pixels[index + 3] = 235;
      } else if (innerLine) {
        pixels[index] = 35;
        pixels[index + 1] = 133;
        pixels[index + 2] = 170;
        pixels[index + 3] = 150;
      } else {
        const alpha = edge < 26 ? 224 - edge * 3 : 122;
        pixels[index] = 4;
        pixels[index + 1] = 20;
        pixels[index + 2] = 31;
        pixels[index + 3] = alpha;
      }
    }
  }

  const output = resolve(hudDir, "panel-9slice.webp");
  await sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
    .webp({ lossless: true, effort: 6 })
    .toFile(output);
  return output;
}

async function generatePwaIcons(atlas) {
  const planet = await sharp(atlas)
    .extract({ left: 0, top: 0, width: 512, height: 512 })
    .png()
    .toBuffer();
  const icon512 = resolve(pwaDir, "icon-512.png");
  const icon192 = resolve(pwaDir, "icon-192.png");
  const source = await sharp({
    create: {
      width: 512,
      height: 512,
      channels: 4,
      background: { r: 2, g: 8, b: 13, alpha: 1 }
    }
  }).composite([{ input: planet }]).png({ compressionLevel: 9 }).toBuffer();
  await sharp(source).toFile(icon512);
  await sharp(source).resize(192, 192).png({ compressionLevel: 9 }).toFile(icon192);
  return [icon192, icon512];
}

const [starfield, atlas, hudPanel] = await Promise.all([
  generateStarfield(),
  generatePlanetAtlas(),
  generateHudPanel()
]);
const outputs = [starfield, atlas, hudPanel, ...await generatePwaIcons(atlas)];
for (const output of outputs) {
  const digest = createHash("sha256").update(await readFile(output)).digest("hex");
  console.log(`${output}\t${digest}`);
}

// Standalone community art. Only path names are used as semantic labels.
import { writeFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { icons } from 'lucide-react';
const planets = {ocean:0,rocky:1,ice:2,forest:3,volcanic:4,desert:5,barren:15,'citadel-red':12,'citadel-blue':13,'citadel-yellow':14};
const typeRules=[
 [/cancel|close|reject/,'X'],[/minus|remove/,'Minus'],[/plus|add/,'Plus'],[/delete/,'Trash2'],
 [/check|confirm/,'Check'],[/back|previous/,'ChevronLeft'],[/next/,'ChevronRight'],
 [/avoid/,'Route'],[/fleet|group/,'Group'],[/settings|wrench/,'Settings'],[/chat.*send/,'Send'],[/pencil/,'Pencil'],
 [/ring|thumb|slider/,'Circle'],[/chat/,'MessagesSquare'],[/block/,'Ban'],[/mail/,'Mail'],[/report/,'Flag'],
 [/achievement|medal|rank|xp/,'Award'],[/blueprint/,'ScrollText'],[/flag|alliance/,'Flag'],
 [/portrait|terran|nivelian|vossk/,'UserRound'],[/spy|scan|radar/,'Radar'],[/defen|shield|armor/,'Shield'],
 [/troops|barracks/,'Users'],[/metal/,'Pickaxe'],[/gas/,'Flame'],[/crystal/,'Gem'],[/credit|trade/,'Coins'],
 [/efficien|speed|accelerate/,'Gauge'],[/laboratory|tech/,'FlaskConical'],[/slots/,'Grid2x2'],
 [/shipyard/,'Factory'],[/headquarters/,'Landmark'],[/battle-clock|time/,'Clock'],[/battle|attack|pirate/,'Swords'],
 [/upgrade/,'ChevronsUp'],[/mark/,'Bookmark'],[/system|planet/,'Orbit'],[/ship|carrier|freighter/,'Rocket'],
 [/cargo|storage/,'Package'],[/building/,'Building2'],[/task/,'ClipboardCheck'],[/commander/,'Badge'],[/void/,'Eclipse']
];
const assetDir=resolve(root,'public/assets/preview-ui');
const assetNames=JSON.parse(await readFile(resolve(root,'scripts/community-assets.json'),'utf8'));
for (const name of assetNames) {
 if(!/^[\w/-]+\.(?:webp|svg|png)$/.test(name))throw new Error('invalid art key');
 const out=resolve(assetDir,name);
 await mkdir(dirname(out),{recursive:true});
 const kind=/^planet-(?:focus-)?(.+?)(?:-sunburst|-front)?\.png$/.exec(name)?.[1];
 if(kind && Object.hasOwn(planets,kind)) {
   const index=planets[kind];
   await sharp(atlas).extract({left:(index%4)*512,top:Math.floor(index/4)*512,width:512,height:512}).png().toFile(out);
   continue;
 }
 const id=typeRules.find(([rule])=>rule.test(name.toLowerCase()))?.[1]??'Sparkles';
 const palette=['#68eeff','#f1c374','#92baff','#96ffdc','#eb99fd'];
 const tint=palette[hashSeed(name)%palette.length];
 const simple=/controls|glyphs|topbar|\.svg$/.test(name);
 const color=simple?'#e3faff':tint;
 const icon=icons[id];
 if(!icon)throw new Error('Invalid icon '+id);
 const graphic=renderToStaticMarkup(createElement(icon,{width:88,height:88,x:20,y:20,color,strokeWidth:1.6}));
 const frame=simple?'':'<path d="M64 4L116 34V94L64 124L12 94V34Z" fill="#0b2337" stroke="'+tint+'" stroke-opacity=".5" stroke-width="2"/>';
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">'+frame+graphic+'</svg>';
 if(name.endsWith('.svg'))await writeFile(out,svg);
 else await sharp(Buffer.from(svg)).toFile(out);
}
console.log('Community icons:',assetNames.length);
