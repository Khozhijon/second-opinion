// Makes ready-made looks with the live Clothsy API (1 credit each) for a
// synthetic model and a shop piece, and adds them to public/samples/.
//   node tools/make-looks.mjs --credits                 (just show the balance)
//   node tools/make-looks.mjs model-b:denim-jacket ...
// The key is read from CLOTHSY_API_KEY or app/.env (git-ignored).

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import Clothsy from "clothsy-ai";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
if (existsSync(root(".env"))) process.loadEnvFile(root(".env"));
const clothsy = new Clothsy({ apiKey: process.env.CLOTHSY_API_KEY });

const wanted = process.argv.slice(2).filter((a) => a.includes(":"));
console.log(JSON.stringify({ credits: await clothsy.account.credits() }));

const catalog = JSON.parse(await readFile(root("public/shop/catalog.json"), "utf8"));
const upload = async (file) => clothsy.images.upload(await readFile(root(`public/${file}`)), { contentType: "image/jpeg" });

for (const pair of wanted) {
  const [model, shopId] = pair.split(":");
  const item = catalog.items.find((i) => i.id === shopId);
  const person = `assets/models/${model}.jpg`;
  try {
    const [p, g] = [await upload(person), await upload(item.image)];
    const t0 = Date.now();
    let t = await clothsy.tryons.create({ person: { imageId: p.id }, garment: { imageId: g.id }, title: item.title, consent: true, idempotencyKey: `so_look_${model}_${shopId}` });
    while (t.status === "pending") {
      await new Promise((r) => setTimeout(r, 2000));
      t = await clothsy.tryons.retrieve(t.id);
    }
    if (t.status !== "success") throw new Error(t.message || t.status);
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const result = `samples/${model}-${shopId}.jpg`;
    await writeFile(root(`public/${result}`), Buffer.from(await (await fetch(t.resultUrl)).arrayBuffer()));
    const data = JSON.parse(await readFile(root("public/samples/samples.json"), "utf8"));
    data.items = data.items.filter((s) => s.result !== result).concat({ title: item.title, garment: item.image, person, result, seconds });
    await writeFile(root("public/samples/samples.json"), JSON.stringify(data, null, 2) + "\n");
    console.log(JSON.stringify({ pair, ok: true, seconds }));
  } catch (e) {
    console.log(JSON.stringify({ pair, ok: false, error: e.code || e.message }));
  }
}
console.log(JSON.stringify({ credits: await clothsy.account.credits() }));
