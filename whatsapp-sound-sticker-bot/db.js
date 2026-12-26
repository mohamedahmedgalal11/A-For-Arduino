// A tiny JSON "database": data/db.json holds the packs and stickers,
// data/stickers/{id}.webp and {id}.ogg hold the sticker files.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_PACKS, MISC_PACK } from './texts.js';

export const MISC_ID = 0;

// "😂 ميمز مصرية" -> "ميمز مصرية", so names match with or without the emoji
export const plain = (s) => s.replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase();

export class DB {
  constructor(dir) {
    this.dir = dir;
    this.files = join(dir, 'stickers');
    this.path = join(dir, 'db.json');
    mkdirSync(this.files, { recursive: true });
    this.data = existsSync(this.path)
      ? JSON.parse(readFileSync(this.path, 'utf8'))
      : { nextPack: 1, nextSticker: 1, packs: [], stickers: [], seeded: false };
    this.data.settings ??= {};
    if (!this.data.seeded) {
      for (const name of DEFAULT_PACKS) this.addPack(name);
      this.data.seeded = true;
      this.save();
    }
  }

  save() {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    renameSync(tmp, this.path);
  }

  // ---------- settings (changed from WhatsApp by the admin)
  setting(key, fallback) { return this.data.settings[key] ?? fallback; }
  setSetting(key, value) { this.data.settings[key] = value; this.save(); }

  // ---------- packs
  packs() { return this.data.packs; }
  packName(id) {
    if (id === MISC_ID) return MISC_PACK;
    return this.data.packs.find((p) => p.id === id)?.name ?? MISC_PACK;
  }
  findPack(name) { return this.data.packs.find((p) => plain(p.name) === plain(name)); }
  addPack(name) {
    if (this.findPack(name)) return null;
    const p = { id: this.data.nextPack++, name: name.trim() };
    this.data.packs.push(p);
    this.save();
    return p;
  }
  renamePack(oldName, newName) {
    const p = this.findPack(oldName);
    if (!p) return null;
    p.name = newName.trim();
    this.save();
    return p;
  }
  deletePack(name) {
    const p = this.findPack(name);
    if (!p) return null;
    this.data.packs = this.data.packs.filter((x) => x.id !== p.id);
    let moved = 0;
    for (const s of this.data.stickers) if (s.pack === p.id) { s.pack = MISC_ID; moved++; }
    this.save();
    return { pack: p, moved };
  }
  /** packs shown in menus: real packs + "misc" if it has stickers */
  menuPacks() {
    const list = [...this.data.packs];
    if (this.count(MISC_ID)) list.push({ id: MISC_ID, name: MISC_PACK });
    return list;
  }

  // ---------- stickers
  count(packId) {
    return packId === undefined
      ? this.data.stickers.length
      : this.data.stickers.filter((s) => s.pack === packId).length;
  }
  /** newest first; packId undefined = all */
  stickers(packId) {
    const list = packId === undefined ? this.data.stickers : this.data.stickers.filter((s) => s.pack === packId);
    return [...list].reverse();
  }
  get(id) { return this.data.stickers.find((s) => s.id === id); }
  // الرقم اللي بيظهر للناس هو ترتيب الستيكر (1، 2، 3...)، مش رقمه الداخلي:
  // فلو اتمسح ستيكر، اللي بعده بياخد مكانه ومفيش أرقام بتفضل فاضية
  num(s) { return this.data.stickers.findIndex((x) => x.id === s.id) + 1; }
  byNum(n) { return this.data.stickers[n - 1]; }
  nextStickerId() { return this.data.nextSticker++; }
  addSticker(s) { this.data.stickers.push(s); this.save(); return s; }
  file(id, ext) { return join(this.files, `${id}.${ext}`); }
  deleteSticker(id) {
    const before = this.data.stickers.length;
    const gone = this.get(id);
    this.data.stickers = this.data.stickers.filter((s) => s.id !== id);
    if (this.data.stickers.length === before) return false;
    // الملفات بتتنقل لفولدر deleted بدل ما تتمسح خالص، علشان لو اتمسح بالغلط يرجع
    const bin = join(this.dir, 'deleted');
    mkdirSync(bin, { recursive: true });
    const name = `${id}-${Date.now()}`;
    writeFileSync(join(bin, `${name}.json`), JSON.stringify(gone));
    for (const ext of ['webp', 'ogg']) {
      if (existsSync(this.file(id, ext))) renameSync(this.file(id, ext), join(bin, `${name}.${ext}`));
    }
    this.save();
    return true;
  }
}
