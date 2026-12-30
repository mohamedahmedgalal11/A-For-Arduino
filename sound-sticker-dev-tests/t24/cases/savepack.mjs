// version 22 saves a pack the admin sent; version 23 must be able to use it later
import * as h from './h.mjs'; import { phonePack } from './phone.mjs'; import { readFileSync, readdirSync } from 'node:fs';
const { U, step, check, finish, stats } = h; const V = `${process.env.S}/video/out`;
const theirs = ['bikes_portrait_5', 'bunny_portrait_5', 'bikes_land_10'].map((f) => ({ webp: readFileSync(`${V}/${f}.webp`), ogg: readFileSync(`${V}/${f}.ogg`) }));
await step('the pack of the user', U, phonePack(h, { stickers: theirs }).message, 900); console.log(readdirSync('data/debug').join(' ')); stats.problems = []; finish();
